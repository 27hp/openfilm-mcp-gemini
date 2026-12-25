import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { makeMedia, runLauncher } from './helpers.mjs';

test('stdio bridge binds in-place project, inlines tracks, serves visual preview, and applies edits directly', { timeout: 90000 }, async (t) => {
  const root = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(root, { recursive: true });
  const project = mkdtempSync(join(root, 'ofc-stdio-source-'));
  const wbData = mkdtempSync(join(root, 'ofc-stdio-wb-'));
  makeMedia(project);
  const code = 'export const optics = 42;\n';
  const auxFiles = {
    'tools/ink-blender.py': 'def ink_density():\n    return 42\n',
    'tools/make-sound.mjs': 'export const sampleRate = 48000;\n',
    'data/scene.csv': 'name,layer\nink,1\n',
    'notes.md': '# Animation notes\n',
  };
  mkdirSync(join(project, 'scenes'));
  mkdirSync(join(project, 'lib'));
  for (const [rel, content] of Object.entries(auxFiles)) {
    const path = join(project, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  writeFileSync(join(project, 'scenes/cross-examination.html'), '<script type="module" src="../lib/ink-volume-feature.js"></script>');
  writeFileSync(join(project, 'optics-source.js'), code);
  linkSync(join(project, 'optics-source.js'), join(project, 'lib/ink-volume-feature.js'));
  writeFileSync(join(project, project.split(/[\\/]/).at(-1) + '.mp4'), 'ignored export');
  const filmPath = join(project, 'film.html');
  writeFileSync(filmPath, '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="base-shot" src="assets/clip-a.mp4#t=0,2"></video></section></body></html>\n');
  const before = createHash('sha256').update(readFileSync(filmPath)).digest('hex');
  const child = spawn(process.execPath, ['scripts/ofc.mjs', 'mcp', '--project', project], {
    cwd: WORKBENCH_ROOT,
    env: { ...process.env, OPENFILM_DESKTOP_HOME: 'none', OPENFILM_WORKBENCH_DATA: wbData },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
    try { runLauncher(['stop'], { data: wbData }); } catch { /* ignore */ }
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(wbData, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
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
  assert.deepEqual(
    listed.result.tools.map(tool => tool.name),
    ['get_project_summary', 'get_timeline', 'validate_plan', 'get_visual_preview', 'submit_plan'],
  );
  const call = async (id, name, args = {}) => request({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args },
  });
  const summaryReply = await call(3, 'get_project_summary');
  const summary = JSON.parse(summaryReply.result.content[0].text);
  assert.equal(summary.tracks[0].clips[0].id, 'base-shot');
  assert.equal(summary.codeFiles.find(file => file.path === 'lib/ink-volume-feature.js')?.content, code);
  assert.equal(summary.codeFiles.find(file => file.path === 'tools/ink-blender.py')?.content, auxFiles['tools/ink-blender.py']);
  assert.equal(summary.codeFiles.find(file => file.path === 'tools/make-sound.mjs')?.content, auxFiles['tools/make-sound.mjs']);
  const clip = summary.assets.find(asset => asset.path === 'assets/clip-b.mp4');
  assert.ok(clip, 'project summary includes clip-b');

  // Visual preview over stdio (assets mode) returns text + image with zero local paths
  const previewReply = await call(30, 'get_visual_preview', { mode: 'assets', asset: clip.id });
  assert.equal(previewReply.result.structuredContent, undefined);
  assert.equal(previewReply.result.content.length, 2);
  assert.equal(previewReply.result.content[1].type, 'image');
  assert.equal(previewReply.result.content[1].mimeType, 'image/jpeg');
  const previewMeta = JSON.parse(previewReply.result.content[0].text);
  assert.equal(previewMeta.ok, true);
  assert.equal(previewMeta.mode, 'assets');
  assert.equal(previewMeta.count, 1);
  assert.doesNotMatch(previewReply.result.content[0].text, /[a-z]:[\\/]|ofc-stdio-source/i);

  const plan = JSON.stringify({
    openfilm_plan: 1,
    project: summary.project,
    rev: summary.rev,
    summary: '原地工程末尾添加一个镜头',
    ops: [{ op: 'insert', track: 0, at: summary.duration, clip: { id: 'stdio-shot', src: clip.id, time: [0, 1] } }],
  });
  const earlySubmitReply = await call(4, 'submit_plan', { plan });
  const earlySubmit = JSON.parse(earlySubmitReply.result.content[0].text);
  assert.equal(earlySubmit.ok, false, 'submit_plan requires a successful validation first');

  const validateReply = await call(5, 'validate_plan', { plan });
  const validation = JSON.parse(validateReply.result.content[0].text);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));

  const changedPlan = JSON.stringify({ ...JSON.parse(plan), summary: '同一操作但计划文字不同' });
  const mismatchReply = await call(6, 'submit_plan', { plan: changedPlan });
  const mismatch = JSON.parse(mismatchReply.result.content[0].text);
  assert.equal(mismatch.ok, false, 'submit_plan rejects a plan that differs from the validated plan');
  assert.match(mismatch.errors.join(' '), /validate_plan/);

  const submitReply = await call(7, 'submit_plan', { plan });
  const submitted = JSON.parse(submitReply.result.content[0].text);
  assert.equal(submitted.ok, true, JSON.stringify(submitted.errors));
  assert.equal(submitted.status, 'applied');
  assert.equal(submitted.rev, submitted.appliedRev);
  assert.notEqual(submitted.rev, summary.rev);
  assert.equal(submitted.trackCount, 1);
  assert.equal(submitted.clipCount, 2);
  assert.equal(submitted.duration, 3);

  assert.notEqual(createHash('sha256').update(readFileSync(filmPath)).digest('hex'), before, 'submitted plan updates project film.html in place');
  assert.match(readFileSync(filmPath, 'utf8'), /stdio-shot/);
  assert.equal(readFileSync(join(project, 'lib/ink-volume-feature.js'), 'utf8'), code);
  assert.ok(lines.every(line => JSON.parse(line).jsonrpc === '2.0'), 'stdout contains only JSON-RPC lines');
});
