import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { makeMedia } from './helpers.mjs';

test('stdio bridge exposes workbench tools and keeps source project untouched', { timeout: 60000 }, async (t) => {
  const root = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(root, { recursive: true });
  const project = mkdtempSync(join(root, 'ofc-stdio-source-'));
  makeMedia(project);
  const filmPath = join(project, 'film.html');
  writeFileSync(filmPath, '<!doctype html><html><body><video src="assets/clip-a.mp4"></video></body></html>\n');
  const before = createHash('sha256').update(readFileSync(filmPath)).digest('hex');
  const child = spawn(process.execPath, ['scripts/ofc.mjs', 'mcp', '--project', project], {
    cwd: WORKBENCH_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
    rmSync(project, { recursive: true, force: true });
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
  const lines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => lines.push(...chunk.split(/\r?\n/).filter(Boolean)));
  const request = async (message) => {
    child.stdin.write(JSON.stringify(message) + '\n');
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const index = lines.findIndex(line => {
        try { return JSON.parse(line).id === message.id; } catch { return false; }
      });
      if (index >= 0) return JSON.parse(lines.splice(index, 1)[0]);
      if (child.exitCode !== null) throw new Error(`stdio bridge exited ${child.exitCode}: ${stderr}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`stdio bridge timed out: ${stderr}`);
  };
  const initialized = await request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  assert.equal(initialized.result.protocolVersion, '2025-11-25');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const listed = await request({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['get_project_summary', 'get_timeline', 'validate_plan', 'submit_plan']);
  assert.ok(lines.every(line => JSON.parse(line).jsonrpc === '2.0'), 'stdout contains only JSON-RPC lines');
  assert.equal(createHash('sha256').update(readFileSync(filmPath)).digest('hex'), before);
});
