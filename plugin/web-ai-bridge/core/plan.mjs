// @ts-check
/**
 * A plan read from what the person pasted: the JSON code block an AI wrote, its Markdown fences and chat around it
 * taken off, and the slips chat models make (trailing commas, comments, curly quotes) forgiven. Only JSON is read:
 * nothing pasted is ever run.
 */
import { PLAN_MARK } from './spec.mjs';

export const MAX_TEXT = 2_000_000;

export class PlanError extends Error {}

/** The JSON candidates in a text: fenced code blocks first (```json … ```), then the outermost {…}. @param {string} text */
function candidates(text) {
  /** @type {string[]} */
  const out = [];
  const fence = /(`{3,}|~{3,})[ \t]*([\w-]*)[^\n]*\n([\s\S]*?)\n?\1/g;
  for (const m of text.matchAll(fence)) out.push(m[3]);
  const first = text.indexOf('{'), last = text.lastIndexOf('}');
  if (first >= 0 && last > first) out.push(text.slice(first, last + 1));
  const open = text.indexOf('['), close = text.lastIndexOf(']');
  if (open >= 0 && close > open && (first < 0 || open < first)) out.push(text.slice(open, close + 1));
  return out;
}

const CURLY = /[\u201c\u201d\u201e\u2033\uff02]/;

/**
 * Comments and trailing commas out, curly quotes as delimiters straightened, keeping what is inside strings: a
 * Chinese quote inside a "…" value is content and stays as it is; only curly quotes outside a string are taken as
 * quotes (models sometimes wrap a key or a value in “…”), and raw line breaks inside a string are escaped.
 * @param {string} s
 */
export function relaxJson(s) {
  let out = '';
  /** @type {null | '"' | 'curly'} */
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') { out += c; if (i + 1 < s.length) out += s[++i]; continue; }
      if (quote === '"') {
        if (c === '"') { quote = null; out += c; continue; }
      } else {
        if (CURLY.test(c)) { quote = null; out += '"'; continue; }
        if (c === '"') { out += '\\"'; continue; }
      }
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') continue;
      if (c === '\t') { out += '\\t'; continue; }
      out += c;
      continue;
    }
    if (c === '"') { quote = '"'; out += c; continue; }
    if (CURLY.test(c)) { quote = 'curly'; out += '"'; continue; }
    if (c === '\u00a0' || c === '\u3000') { out += ' '; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); if (end < 0) break; i = end + 1; continue; }
    if (c === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

/**
 * The plan in a pasted text, or a PlanError saying why there is none, in the person's words.
 * @param {string} text @returns {{ plan: any, cleaned: string }}
 */
export function readPlan(text) {
  if (typeof text !== 'string' || !text.trim()) throw new PlanError('剪贴板里没有内容。请先在 Gemini 中复制 AI 输出的代码块。');
  if (text.length > MAX_TEXT) throw new PlanError('粘贴的内容过大（超过 2 MB），不像是剪辑方案。');
  text = text.replace(/^\uFEFF/, '');
  let lastError = '';
  let sawContext = false;
  for (const raw of candidates(text)) {
    for (const attempt of [raw, relaxJson(raw)]) {
      let value;
      try { value = JSON.parse(attempt); } catch (e) { lastError = e instanceof Error ? e.message : String(e); continue; }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if ('openfilm_context' in value && !('ops' in value)) { sawContext = true; break; }
        if (Array.isArray(value.ops) || PLAN_MARK in value) return { plan: value, cleaned: attempt };
      }
      /* a bare list of operations: taken as a plan without its project and revision (checked as such later) */
      if (Array.isArray(value) && value.every((o) => o && typeof o === 'object' && typeof o.op === 'string')) return { plan: { ops: value }, cleaned: attempt };
      break;
    }
  }
  if (sawContext) throw new PlanError('剪贴板里是"工程快照"而不是 AI 的剪辑方案。请把快照粘贴给 Gemini，再复制它输出的代码块。');
  if (lastError) throw new PlanError(`AI 输出的 JSON 有语法错误，无法解析：${lastError}。可以让 Gemini "重新输出完整、合法的 JSON 代码块"。`);
  throw new PlanError('没有在剪贴板中找到剪辑方案（需要包含 "ops" 的 JSON 代码块）。');
}
