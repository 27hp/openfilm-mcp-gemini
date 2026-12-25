import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { workbenchSettingsDir } from '../config.mjs';
import { FALLBACK_LOCALE, normalizeLocale } from './index.mjs';

const requestLocale = new AsyncLocalStorage();

function settingsFor(env, home) {
  try { return workbenchSettingsDir({ env, home }); } catch { return undefined; }
}

function readSettings(path) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); } catch { return undefined; }
}

function fromAcceptLanguage(header) {
  if (typeof header !== 'string') return undefined;
  return header.split(',').map((entry) => {
    const [tag, ...params] = entry.trim().split(';');
    const q = params.map((param) => param.trim()).find((param) => /^q\s*=/i.test(param));
    return { locale: normalizeLocale(tag), weight: q === undefined ? 1 : Number(q.split('=')[1]) };
  }).filter(({ locale, weight }) => locale && weight > 0 && weight <= 1)
    .sort((a, b) => b.weight - a.weight)[0]?.locale;
}

export function resolveLocale({
  acceptLanguage,
  env = process.env,
  home = homedir(),
  settingsDir = settingsFor(env, home),
  systemLocale = Intl.DateTimeFormat().resolvedOptions().locale,
  test = env.NODE_ENV === 'test' || process.execArgv.includes('--test') || env.NODE_TEST_CONTEXT !== undefined,
} = {}) {
  const saved = settingsDir && normalizeLocale(readSettings(join(settingsDir, 'locale.json'))?.locale);
  if (saved) return saved;
  const explicit = normalizeLocale(env.OPENFILM_LOCALE);
  if (explicit) return explicit;
  // Node's test runner must be independent of the machine's desktop language.
  if (test) return 'zh-CN';
  const desktop = readSettings(join(env.OPENFILM_HOME || join(home, '.openfilm'), 'settings.json'));
  return normalizeLocale(desktop?.locale) ?? normalizeLocale(desktop?.language) ?? normalizeLocale(desktop?.lang)
    ?? fromAcceptLanguage(acceptLanguage)
    ?? normalizeLocale(env.LC_ALL?.split(/[.@]/)[0])
    ?? normalizeLocale(env.LANG?.split(/[.@]/)[0])
    ?? normalizeLocale(systemLocale)
    ?? FALLBACK_LOCALE;
}

export function currentLocale() {
  return requestLocale.getStore() ?? resolveLocale();
}

export function withLocale(locale, fn) {
  return requestLocale.run(locale, fn);
}

export function setLocale(input, { settingsDir = workbenchSettingsDir() } = {}) {
  const locale = normalizeLocale(input);
  if (!locale) throw new RangeError('Unsupported locale');
  mkdirSync(settingsDir, { recursive: true });
  const target = join(settingsDir, 'locale.json');
  const temp = join(settingsDir, `locale.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify({ locale }) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  return locale;
}
