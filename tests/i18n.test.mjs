import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serve } from '../src/gemini-assistant.mjs';
import { WorkbenchError } from '../src/i18n/errors.mjs';
import { applyDomI18n, formatBytes, normalizeLocale, SUPPORTED_LOCALES, t } from '../src/i18n/index.mjs';
import { currentLocale, resolveLocale, setLocale } from '../src/i18n/node.mjs';
import en from '../src/i18n/locales/en.mjs';
import zh from '../src/i18n/locales/zh-CN.mjs';

function fixture(context) {
  const home = mkdtempSync(join(tmpdir(), 'openfilm-i18n-'));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, settingsDir: join(home, 'workbench') };
}

test('English and Chinese dictionaries cover the same keys and placeholders', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  const placeholders = (value) => {
    const forms = typeof value === 'string' ? [value] : Object.values(value);
    assert.ok(forms.length);
    assert.ok(typeof value === 'string' || value.other);
    return [...new Set(forms.flatMap((form) => {
      assert.ok(form.trim());
      return [...form.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)].map((match) => match[1]);
    }))].sort();
  };
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), key);

  const src = new URL('../src/', import.meta.url);
  let found = 0;
  for (const file of readdirSync(src).filter((name) => name.endsWith('.html'))) {
    const html = readFileSync(new URL(file, src), 'utf8');
    for (const match of html.matchAll(/\bdata-i18n(?:-placeholder|-aria-label|-title)?\s*=\s*["']([^"']*)["']/g)) {
      assert.ok(Object.hasOwn(en, match[1]), `${file}: ${match[1]}`);
      found++;
    }
  }
  assert.ok(found > 0);
});

test('locale slots, plural rules, number formatting and DOM translation', () => {
  assert.deepEqual(SUPPORTED_LOCALES, ['en', 'zh-CN', 'ja', 'ko', 'es']);
  assert.deepEqual(['en-GB', 'zh_Hant_TW', 'ja-JP', 'ko-KR', 'es-MX'].map(normalizeLocale), SUPPORTED_LOCALES);
  assert.equal(normalizeLocale('unsupported'), undefined);
  for (const locale of SUPPORTED_LOCALES) {
    assert.equal(t('monitor.calls', { count: 1 }, locale), locale === 'zh-CN' ? '1 次调用' : '1 call');
    assert.ok(formatBytes(1536, locale).endsWith(' KiB'));
  }
  assert.equal(t('monitor.calls', { count: 2 }, 'en'), '2 calls');
  assert.equal(formatBytes(1536, 'es'), '1,5 KiB');
  const attributes = new Map([['data-i18n', 'picker.heading'], ['data-i18n-placeholder', 'picker.pathPlaceholder'],
    ['data-i18n-aria-label', 'picker.path'], ['data-i18n-title', 'ui.language']]);
  const element = {
    textContent: '',
    matches: () => true,
    querySelectorAll: () => [],
    getAttribute: (name) => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
  };
  applyDomI18n(element, 'en');
  assert.equal(element.textContent, en['picker.heading']);
  assert.equal(attributes.get('placeholder'), en['picker.pathPlaceholder']);
  assert.equal(attributes.get('aria-label'), en['picker.path']);
  assert.equal(attributes.get('title'), en['ui.language']);
});

test('locale precedence and atomic workbench settings', (context) => {
  const { home, settingsDir } = fixture(context);
  const options = { home, settingsDir, env: {}, systemLocale: 'fr-FR', test: false };
  assert.equal(resolveLocale(options), 'en');
  assert.equal(resolveLocale({ ...options, systemLocale: 'ko-KR' }), 'ko');
  assert.equal(resolveLocale({ ...options, env: { LC_ALL: 'ja_JP.UTF-8', LANG: 'es_ES.UTF-8' } }), 'ja');
  assert.equal(resolveLocale({ ...options, env: { LANG: 'es_ES.UTF-8' } }), 'es');
  const acceptLanguage = 'ja;q=0, fr-FR, es-MX;q=0.7, ko-KR;q=0.9';
  assert.equal(resolveLocale({ ...options, acceptLanguage }), 'ko');
  const desktopDir = join(home, '.openfilm');
  mkdirSync(desktopDir);
  const desktopSettings = join(desktopDir, 'settings.json');
  const desktopContent = JSON.stringify({ locale: 'fr-FR', language: 'ja-JP' });
  writeFileSync(desktopSettings, desktopContent);
  assert.equal(resolveLocale({ ...options, acceptLanguage }), 'ja');
  assert.equal(resolveLocale({ ...options, env: { OPENFILM_HOME: join(home, 'other') }, acceptLanguage }), 'ko');
  const testOptions = { home, settingsDir, acceptLanguage, env: { NODE_ENV: 'test', LANG: 'en_US.UTF-8' } };
  assert.equal(resolveLocale(testOptions), 'zh-CN');
  assert.equal(resolveLocale({ ...testOptions, env: { NODE_TEST_CONTEXT: 'child' } }), 'zh-CN');
  assert.equal(resolveLocale({ ...testOptions, env: { ...testOptions.env, OPENFILM_LOCALE: 'es-ES' } }), 'es');
  assert.equal(setLocale('ja-JP', { settingsDir }), 'ja');
  assert.equal(setLocale('en-GB', { settingsDir }), 'en');
  assert.throws(() => setLocale('fr-FR', { settingsDir }), RangeError);
  assert.equal(resolveLocale({ ...testOptions, env: { ...testOptions.env, OPENFILM_LOCALE: 'es-ES' } }), 'en');
  assert.deepEqual(JSON.parse(readFileSync(join(settingsDir, 'locale.json'), 'utf8')), { locale: 'en' });
  assert.deepEqual(readdirSync(settingsDir), ['locale.json']);
  assert.equal(readFileSync(desktopSettings, 'utf8'), desktopContent);
});

test('serve exposes browser modules and translates structured status and command errors', async (context) => {
  const { settingsDir } = fixture(context);
  setLocale('zh-CN', { settingsDir });
  const details = { details: 'JSON' };
  const failure = new WorkbenchError('PLAN_PREFLIGHT_FAILED', details, 'zh-CN');
  assert.equal(failure.message, '未通过预检。JSON');
  assert.equal(new WorkbenchError(failure.code, details, 'en').message, 'The plan failed validation. JSON');
  const control = {
    snapshot: () => ({ error: failure }),
    async command({ action }) {
      if (action === 'legacy') throw Error('请刷新页面。');
      await Promise.resolve();
      assert.equal(currentLocale(), 'en');
      throw failure;
    },
    close() {},
  };
  const app = await serve(control, 0, 'picker', { settingsDir });
  context.after(() => app.close());
  const page = await fetch(app.url);
  assert.match(page.headers.get('content-security-policy'), /^default-src 'self'/);
  const html = await page.text();
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /<script type="module" src="\/app\.js"/);
  const key = html.match(/name="local-key" content="([a-f0-9]{48})"/)[1];
  const headers = { 'x-local-key': key, 'content-type': 'application/json', origin: app.url };
  const send = async (body, status) => {
    const response = await fetch(app.url + '/control', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, status);
    return response.json();
  };
  assert.deepEqual(await send({ action: 'legacy' }, 409), { error: '请刷新页面。' });
  assert.equal((await send({ action: 'setLocale', value: 'invalid' }, 409)).errorCode, 'LOCALE_UNSUPPORTED');
  const translated = { error: 'The plan failed validation. JSON', errorCode: failure.code, errorParams: details };
  assert.deepEqual(await send({ action: 'setLocale', value: 'en-US' }, 200), { ...translated, locale: 'en' });
  assert.deepEqual(await send({ action: 'test' }, 409), translated);
  const status = await fetch(app.url + '/status', { headers });
  assert.deepEqual(await status.json(), { ...translated, locale: 'en' });
  const updated = await fetch(app.url, { headers: { 'accept-language': 'zh-CN' } });
  assert.match(await updated.text(), /<html lang="en">/);
  for (const path of ['/i18n.js', '/locales/en.mjs', '/locales/zh-CN.mjs']) {
    const response = await fetch(app.url + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(await response.text(), /export /);
  }
  const legacyScript = await fetch(app.url + '/i18n.js', { mode: 'no-cors' });
  assert.match(await legacyScript.text(), /globalThis\.openfilmI18n = import\('\/i18n\.js'\)/);
});
