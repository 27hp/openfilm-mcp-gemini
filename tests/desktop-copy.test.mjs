import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assertInsideWorkbench, OPENFILM_DIR, WORKBENCH_ROOT } from '../src/config.mjs';
import { saveCopyAsProject, saveReviewCopy } from '../src/desktop-copy.mjs';
import { MEDIA_LINKS } from '../src/media-links.mjs';
import { isAssistantOwnerLive, prepareProjectCopyAsync, sessionRoot } from '../src/project-copy.mjs';

const root = join(WORKBENCH_ROOT, 'tests', '.tmp');
const revision = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const load = (root, path) => readFileSync(join(root, path), 'utf8');
const initial = '<!doctype html><video src="assets/clip.webm"></video>\n';
const otherInputs = {
  'assets/clip.webm': 'example media bytes',
  'captions/字幕.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nCaption\n',
  'timelines/SubClip/film.html': '<!doctype html><audio src="assets/music.wav"></audio>\n',
  'timelines/SubClip/assets/music.wav': 'nested music bytes',
  '.openfilm/settings.json': '{"fps":30}\n',
  'timelines/SubClip/.openfilm/settings.json': '{"fps":24}\n',
};

function put(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function fixture(t, name = 'TrailerVerify') {
  mkdirSync(root, { recursive: true });
  const run = mkdtempSync(join(root, 'gemini-live-'));
  const workspace = mkdtempSync(join(root, 'desktop-copy-test-'));
  t.after(() => {
    for (const dir of [run, workspace]) {
      rmSync(assertInsideWorkbench({ data: root }, dir), { recursive: true, force: true });
    }
  });
  const folder = join(run, 'Projects', name);
  const library = join(workspace, 'data', 'Projects');
  put(folder, 'film.html', initial);
  return { folder, library, rev: revision(initial), workspace };
}

test('saves independent media, nested timelines, subtitles and project settings', (t) => {
  const args = fixture(t);
  for (const [name, contents] of Object.entries(otherInputs)) put(args.folder, name, contents);
  const excluded = ['.openfilm/id', '.openfilm/cache/data', '.openfilm/history/old.html',
    'timelines/SubClip/.openfilm/id', 'timelines/SubClip/.openfilm/history/old.html'];
  for (const name of excluded) put(args.folder, name, 'old temporary state');

  assert.equal(existsSync(args.library), false);
  const saved = saveReviewCopy(args);
  assert.equal(dirname(saved), args.library);
  assert.equal(load(saved, 'film.html'), initial);
  assert.equal(load(args.folder, 'film.html'), initial);
  for (const [name, contents] of Object.entries(otherInputs)) assert.equal(load(saved, name), contents, name);
  for (const name of excluded) {
    assert.equal(existsSync(join(saved, name)), false, name);
    assert.equal(load(args.folder, name), 'old temporary state');
  }
  put(saved, 'film.html', 'user edited in desktop');
  put(saved, '.openfilm/id', 'new-desktop-project');
  put(saved, 'assets/clip.webm', 'user replaced the asset');
  assert.equal(saveReviewCopy(args), saved);
  assert.equal(load(saved, 'film.html'), 'user edited in desktop');
  assert.equal(load(saved, 'assets/clip.webm'), 'user replaced the asset');
  assert.equal(load(saved, '.openfilm/id'), 'new-desktop-project');
  assert.equal(load(args.folder, 'assets/clip.webm'), otherInputs['assets/clip.webm']);
  assert.equal(readdirSync(args.library).length, 1);

  put(args.folder, 'film.html', 'next approved revision');
  const next = saveReviewCopy({ ...args, rev: revision('next approved revision') });
  assert.notEqual(next, saved);
  assert.equal(load(next, 'film.html'), 'next approved revision');
  assert.equal(load(saved, 'film.html'), 'user edited in desktop');
  assert.equal(readdirSync(args.library).length, 2);
});

test('refuses stale revisions and same-name collisions before overwriting a project', (t) => {
  const args = fixture(t, 'Synthetic Gemini');
  assert.throws(() => saveReviewCopy({ ...args, rev: 'f'.repeat(16) }), /版本已变化/);
  assert.equal(existsSync(args.library), false);
  assert.throws(() => saveReviewCopy({ ...args, folder: args.workspace }), /临时联调工程/);
  const saved = saveReviewCopy(args);
  rmSync(join(saved, '.openfilm', 'review-copy.json'));
  put(saved, 'film.html', 'unrelated file');
  assert.throws(() => saveReviewCopy(args), /已有同名工程/);
  assert.equal(load(saved, 'film.html'), 'unrelated file');
});

test('rejects hard links without leaving a partial project', (t) => {
  const args = fixture(t);
  const duplicate = join(args.folder, 'hard-link.webm');
  put(args.workspace, 'linked.webm', 'external media');
  linkSync(join(args.workspace, 'linked.webm'), duplicate);
  assert.throws(() => saveReviewCopy(args), /不能使用链接/);
  assert.deepEqual(readdirSync(args.library), []);
});

test('both save paths keep native media references without copying external media', async (t) => {
  const args = fixture(t);
  const media = join(args.workspace, 'external', 'clip.webm');
  const nativeHome = join(args.workspace, 'openfilm-home');
  const savedHome = process.env.OPENFILM_HOME;
  process.env.OPENFILM_HOME = nativeHome;
  t.after(() => {
    if (savedHome === undefined) delete process.env.OPENFILM_HOME;
    else process.env.OPENFILM_HOME = savedHome;
  });
  put(dirname(media), 'clip.webm', 'external media');
  const { referenceSource } = await import(pathToFileURL(join(OPENFILM_DIR, 'src/media-links.mjs')).href);
  put(nativeHome, 'links.json', JSON.stringify({ places: [media] }));
  const linked = { name: 'assets/reel/clip.webm', to: media, directory: false, added: 123 };
  const shadowed = { ...linked, name: 'assets/clip.webm' };
  const stale = { ...linked, name: 'assets/old.webm', to: join(dirname(media), 'missing.webm') };
  const film = initial.replace('assets/clip.webm', linked.name);
  put(args.folder, 'film.html', film);
  put(args.folder, shadowed.name, 'local media');
  put(args.folder, MEDIA_LINKS, JSON.stringify([linked, shadowed, stale]));
  put(args.folder, join('timelines/SubClip', MEDIA_LINKS), '[]');

  const savedReview = saveReviewCopy({ ...args, rev: revision(film) });
  assert.deepEqual(JSON.parse(load(savedReview, join('timelines/SubClip', MEDIA_LINKS))), []);
  const copy = await prepareProjectCopyAsync(args.folder);
  t.after(() => rmSync(assertInsideWorkbench({ data: sessionRoot }, copy.paths.data), { recursive: true, force: true }));
  const savedProject = await saveCopyAsProject({ copy, library: args.library });
  assert.ok(savedProject.files.includes(MEDIA_LINKS));
  assert.ok(!savedProject.files.includes(linked.name));
  for (const saved of [savedReview, savedProject.folder]) {
    assert.deepEqual(JSON.parse(load(saved, MEDIA_LINKS)), [linked]);
    assert.equal(existsSync(join(saved, linked.name)), false);
    assert.equal(referenceSource(saved, join(saved, linked.name)), media);
    assert.equal(load(saved, shadowed.name), 'local media');
    assert.deepEqual(readdirSync(join(saved, 'assets', 'reel')), []);
  }
  assert.equal(load(dirname(media), 'clip.webm'), 'external media');
  assert.deepEqual(JSON.parse(load(args.folder, MEDIA_LINKS)), [linked, shadowed, stale]);
});

test('refuses source and destination junctions', (t) => {
  const args = fixture(t);
  const referent = join(args.workspace, 'existing-directory');
  mkdirSync(referent);
  const link = join(args.folder, 'linked-dir');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(referent, link, type);
  assert.throws(() => saveReviewCopy(args), /符号链接或目录联接/);
  assert.deepEqual(readdirSync(args.library), []);
  rmSync(link);

  const libraryLink = join(args.workspace, 'library-link');
  symlinkSync(referent, libraryLink, type);
  assert.throws(() => saveReviewCopy({ ...args, library: libraryLink }), /符号链接或目录联接/);
  assert.deepEqual(readdirSync(referent), []);
});

test('streams large copy bytes once and rejects a reused owner pid', async (t) => {
  const source = mkdtempSync(join(root, 'stream-copy-'));
  t.after(() => rmSync(assertInsideWorkbench({ data: root }, source), { recursive: true, force: true }));
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
  writeFileSync(join(source, 'film.html'), bytes);
  const progress = [];
  const copy = await prepareProjectCopyAsync(source, { onProgress: event => progress.push(event) });
  t.after(() => rmSync(assertInsideWorkbench({ data: sessionRoot }, copy.paths.data), { recursive: true, force: true }));
  const total = bytes.length;
  assert.ok(progress.some(event => event.copiedBytes > 0 && event.copiedBytes < total));
  assert.equal(progress.at(-1).copiedBytes, total);
  assert.equal(progress.at(-1).done, progress.at(-1).total);
  assert.equal(isAssistantOwnerLive({ pid: 7 }, {
    alive: () => true,
    modifiedAt: 1000,
    processStartedAtFn: () => 5000,
  }), false);
  assert.equal(isAssistantOwnerLive({ pid: 7 }, {
    alive: () => true,
    modifiedAt: 5000,
    processStartedAtFn: () => 5000,
  }), true);
  assert.equal(isAssistantOwnerLive({ pid: 7, startedAt: 1000 }, {
    alive: () => true,
    modifiedAt: 5000,
    processStartedAtFn: () => 5000,
  }), false);
});
