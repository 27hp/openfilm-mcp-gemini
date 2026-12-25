#!/usr/bin/env node
/** Local stdio MCP bridge. Binds directly to the OpenFilm project in place. */
import { createInterface } from 'node:readline';
import { bindInPlaceSession } from '../src/in-place-session.mjs';
import { callProjectTool } from '../src/mcp-project.mjs';
import { createAutoApplier } from '../src/auto-apply.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
if (process.argv[2] !== 'mcp') throw Error('Usage: node scripts/ofc.mjs mcp --project <OpenFilm project directory>.');
const planSchema = {
  type: 'object',
  properties: { plan: { type: 'string', description: 'The openfilm_plan:1 JSON string returned by get_project_summary or get_timeline.' } },
  required: ['plan'], additionalProperties: false,
};
const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
const visualSchema = {
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['timeline', 'assets'], description: 'timeline renders the current composited timeline sheet (default); assets renders 3x2 video asset contact sheets.' },
    asset: { type: 'string', description: 'Optional video asset id when mode is assets.' },
    frames: { type: 'integer', minimum: 1, maximum: 24, description: 'Optional frame count (1-24, default 12) when mode is timeline.' },
  },
  additionalProperties: false,
};
const readTools = [
  { name: 'get_project_summary', description: 'Read the bound OpenFilm project, assets, inline tracks, editing operations, and preview availability.' },
  { name: 'get_timeline', description: 'Read the bound project timeline and current revision.' },
  { name: 'validate_plan', description: 'Validate an openfilm_plan:1 string against the current project revision.' },
  { name: 'get_visual_preview', description: 'Render a read-only visual preview of the current timeline or video assets.' },
].map(({ name, description }) => ({
  name,
  description,
  inputSchema: name === 'validate_plan' ? planSchema : name === 'get_visual_preview' ? visualSchema : emptySchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));
const submitTool = {
  name: 'submit_plan',
  description: 'Submit the same plan string that passed validation. Apply it directly in place, push to OpenFilm Desktop when available, and return the updated rev.',
  inputSchema: planSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });
const source = (() => { const args = process.argv.slice(2); const i = args.indexOf('--project'); return i >= 0 ? args[i + 1] : process.env.OPENFILM_PROJECT_DIR; })();
if (!source) throw Error('Provide --project <OpenFilm project directory>.');

const prepared = await bindInPlaceSession(source);
const applier = createAutoApplier({ fixture: prepared.fixture, readProject: prepared.readProject });
let validatedPlan;
const tools = [...readTools, submitTool];
const close = async () => applier.close();
process.once('SIGINT', () => void close().finally(() => process.exit(0)));
process.once('SIGTERM', () => void close().finally(() => process.exit(0)));

function validArgs(tool, args) {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return false;
  const keys = Object.keys(args);
  if (tool.inputSchema === planSchema) {
    return keys.length === 1 && typeof args.plan === 'string';
  }
  if (tool.inputSchema === visualSchema) {
    const allowed = new Set(['mode', 'asset', 'frames']);
    if (keys.some((k) => !allowed.has(k))) return false;
    if (args.mode !== undefined && !['timeline', 'assets'].includes(args.mode)) return false;
    if (args.asset !== undefined && typeof args.asset !== 'string') return false;
    if (args.frames !== undefined && (!Number.isInteger(args.frames) || args.frames < 1 || args.frames > 24)) return false;
    return true;
  }
  return keys.length === 0;
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let message;
  try { message = JSON.parse(line); } catch { fail(null, -32700, 'Invalid JSON'); continue; }
  if (message.method === 'notifications/initialized') continue;
  if (message.method === 'initialize') {
    reply(message.id, {
      protocolVersion: versions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'openfilm-workbench-stdio', version: '0.3.4' },
      instructions: 'Read get_project_summary first (it includes tracks and capabilities; call get_timeline when refreshing). Call get_visual_preview on demand for rendered timeline or asset previews. Pass validate_plan a JSON string containing openfilm_plan:1, the current project, rev, summary and ops. Fix validation errors before submitting the same plan once with submit_plan (which returns the new rev directly).',
    });
    continue;
  }
  if (message.method === 'ping') { reply(message.id, {}); continue; }
  if (message.method === 'tools/list') { reply(message.id, { tools }); continue; }
  if (message.method !== 'tools/call') { fail(message.id, -32601, 'Method not found'); continue; }
  const tool = tools.find(item => item.name === message.params?.name);
  if (!tool) { fail(message.id, -32602, 'Unknown tool'); continue; }
  const args = message.params?.arguments ?? {};
  if (!validArgs(tool, args)) { fail(message.id, -32602, 'Invalid tool arguments'); continue; }
  try {
    let raw;
    if (tool === submitTool) {
      raw = validatedPlan === args.plan
        ? await applier.submit(args.plan)
        : { ok: false, errors: ['请先调用 validate_plan 预检当前方案，通过后原样提交。'] };
    } else {
      raw = await callProjectTool(prepared.readProject, tool.name, args);
      if (tool.name === 'validate_plan') validatedPlan = raw.ok ? args.plan : undefined;
    }
    const payload = { ...raw };
    const images = Array.isArray(payload._images) ? payload._images : [];
    delete payload._images;
    const content = [{ type: 'text', text: JSON.stringify(payload) }];
    for (const img of images) {
      content.push({ type: 'image', mimeType: img.mimeType || 'image/jpeg', data: img.data });
    }
    reply(message.id, { content, ...(payload?.ok === false ? { isError: true } : {}) });
  } catch {
    // Native filesystem and probe exceptions may include private source paths.
    reply(message.id, { isError: true, content: [{ type: 'text', text: '无法读取或更新绑定工程，请在本机核对素材和工程状态。' }] });
  }
}
await close();
