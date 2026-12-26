import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collect, SKIP_REL_DIRS } from '../scripts/package.mjs';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { serve } from '../src/gemini-assistant.mjs';

function rawRequest(baseUrl, rawPath, method = 'GET') {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path: rawPath, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('/guide/<filename> serves binary webp/png assets with strict security headers and rejects invalid paths', async (t) => {
  const guideDir = join(WORKBENCH_ROOT, 'src', 'guide-assets');
  mkdirSync(guideDir, { recursive: true });
  const token = randomBytes(6).toString('hex');
  const webpName = `tmp-route-test-${token}.webp`;
  const pngName = `tmp-route-test-${token}.png`;
  const dirName = `tmp-route-dir-${token}.webp`;
  const webpPath = join(guideDir, webpName);
  const pngPath = join(guideDir, pngName);
  const dirPath = join(guideDir, dirName);

  // Synthetic binary payloads including non-UTF8 bytes (0x80..0xff) to catch accidental UTF-8 encoding corruption
  const webpBytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x0c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x89, 0xfe, 0x00, 0xff]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x9f, 0xe2, 0xff]);
  writeFileSync(webpPath, webpBytes);
  writeFileSync(pngPath, pngBytes);
  mkdirSync(dirPath);
  t.after(() => {
    rmSync(webpPath, { force: true });
    rmSync(pngPath, { force: true });
    rmSync(dirPath, { recursive: true, force: true });
  });

  const settingsHome = mkdtempSync(join(tmpdir(), 'openfilm-guide-test-'));
  t.after(() => rmSync(settingsHome, { recursive: true, force: true }));

  const app = await serve({ snapshot: () => ({}), close() {} }, 0, 'picker', { settingsDir: join(settingsHome, 'workbench') });
  t.after(() => app.close());

  const webpRes = await fetch(`${app.url}/guide/${webpName}`);
  assert.equal(webpRes.status, 200);
  assert.equal(webpRes.headers.get('content-type'), 'image/webp');
  assert.equal(webpRes.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(webpRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(webpRes.headers.get('content-security-policy'), /^default-src 'self'/);
  assert.deepEqual(Buffer.from(await webpRes.arrayBuffer()), webpBytes);

  const pngRes = await fetch(`${app.url}/guide/${pngName}`);
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get('content-type'), 'image/png');
  assert.equal(pngRes.headers.get('cache-control'), 'public, max-age=3600');
  assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), pngBytes);

  // Non-GET must remain read-only (404)
  assert.equal((await fetch(`${app.url}/guide/${webpName}`, { method: 'POST' })).status, 404);

  // Traversal, uppercase, nested paths, invalid extensions, directory disguised as .webp, and missing files -> 404
  const rejectedPaths = [
    '/guide/../package.json',
    '/guide/%2e%2e/package.json',
    '/guide/..%2fpackage.json',
    '/guide/sub/nested.webp',
    '/guide/UpperCase.webp',
    '/guide/test.js',
    '/guide/test.svg',
    `/guide/${webpName}?v=1`,
    `/guide/${dirName}`,
    `/guide/missing-${token}.webp`,
  ];
  for (const badPath of rejectedPaths) {
    const viaFetch = await fetch(app.url + badPath);
    assert.equal(viaFetch.status, 404, `fetch(${badPath}) should return 404`);
    const viaRaw = await rawRequest(app.url, badPath);
    assert.equal(viaRaw.status, 404, `raw GET ${badPath} should return 404`);
  }
});

test('scripts/package.mjs excludes docs/tutorial-assets while retaining src/guide-assets', (t) => {
  assert.ok(SKIP_REL_DIRS.has('docs/tutorial-assets'));

  const fakeRoot = mkdtempSync(join(tmpdir(), 'openfilm-pkg-test-'));
  t.after(() => rmSync(fakeRoot, { recursive: true, force: true }));

  mkdirSync(join(fakeRoot, 'docs', 'tutorial-assets', 'nested'), { recursive: true });
  mkdirSync(join(fakeRoot, 'src', 'guide-assets'), { recursive: true });
  writeFileSync(join(fakeRoot, 'docs', 'tutorial-assets', 'raw-unredacted.png'), 'secret');
  writeFileSync(join(fakeRoot, 'docs', 'tutorial-assets', 'nested', 'shot.png'), 'secret');
  writeFileSync(join(fakeRoot, 'docs', 'QUICKSTART.md'), '# Quickstart');
  writeFileSync(join(fakeRoot, 'src', 'guide-assets', 'step-01.webp'), 'public');

  const packaged = collect(fakeRoot);
  assert.deepEqual(packaged, ['docs/QUICKSTART.md', 'src/guide-assets/step-01.webp']);

  const repoPackaged = collect(WORKBENCH_ROOT);
  assert.equal(
    repoPackaged.some((relPath) => relPath === 'docs/tutorial-assets' || relPath.startsWith('docs/tutorial-assets/')),
    false,
    'real repository packaging list must exclude docs/tutorial-assets',
  );
});
