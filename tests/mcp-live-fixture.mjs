import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertInsideWorkbench, dataPaths, WORKBENCH_ROOT } from '../src/config.mjs';
import { inspectStudio, openInStudio, studioApi } from '../src/studio.mjs';
import { makeMedia, runLauncher } from './helpers.mjs';

export async function startLiveFixture(temp) {
  return startFixture(temp, 'Synthetic Gemini', makeMedia, true);
}

const trailerFixtures = new WeakSet();
export const isTrailerFixture = (fixture) => trailerFixtures.has(fixture);

// Only the verified editing inputs. Exclude identities, generated output, history and caches.
const trailerFiles = {
  'film.html': '60d5783c7bf72a2b1875c93516b35f8bb7f7504e1b7c1fc3f6eb0337f3d6f71f',
  'anim.html': 'e4ffe3b49ec59cecb2795c7ba242896219a5d43909079b8cd7cf1d3f9bafe9a1',
  'title.html': '909f53970bae0aa7020724491c1de7350d86c96d5c6febcaa3ed4fb0b0dcd0d3',
  'assets/badge.png': 'e3332e9a208aa488fb62628d50f98418d819a5a286a5464024d78e3c48e7bef5',
  'assets/bgm.wav': '7d534f2abaca3734cc9ae44ad5febe5b5ed3280cafa30060d1374d3bd5bd6e24',
  'assets/bulletTime.webm': 'a2cafe1b876872c895ad969cfb60804c3a2700c4a9599ecafe7940520397e24b',
  'assets/craneUp.webm': 'e76f7f5d00b4012b3b7987e5d7de50d2126d9e800d9e587889d666a8dd01df5e',
  'assets/pullOut.webm': '2cb65240f7e7858ac686e78920315bab089aa38f8a629586c8211000d6cbfba8',
  'assets/sfx.wav': 'f52756b5eb6647e39db36e7944a66ad71e3430199fbe5dcaaf7dc95454a3d6c5',
  'assets/slowMo.webm': '62526aa0bd4f9ded8a5b13f6302d39f4138e58ee79410bd569db0b4cc16a5779',
  'assets/track.webm': 'c90b5f1d625ad7f4d439a2f6f597ba28facbe804f8050a127fa4a9f2b59529e1',
  'assets/vo-demo.vtt': '3a7717ecd35a3864d1505d316856d5c29d85125ae205f40fadba6086ae8b1c8e',
  'assets/vo-demo.wav': '78492b4ea9d3e4480e26862af9c68b2bade948bb7402215c0d12c4be46b002e1',
  'captions/字幕.vtt': '12f64a865e36410bf16a57220b19265faf3bc4d06734efbb71e78064e5a733c7',
  'timelines/SubClip/film.html': '5270838444bb2a0cfb399ec21ddcc1749b205c3a2d8b812d340bd7c9b71f5fb9',
};

export async function startTrailerFixture(temp) {
  const root = join(WORKBENCH_ROOT, 'tests', '.tmp');
  if (resolve(temp) !== root) throw new Error('TrailerVerify 需要专用联调数据目录。');
  assertInsideWorkbench({ data: WORKBENCH_ROOT }, root);
  const source = join(WORKBENCH_ROOT, 'data', 'Projects', 'TrailerVerify');
  const scoped = { data: source };
  for (const project of [source, join(source, 'timelines', 'SubClip')]) {
    const links = assertInsideWorkbench(scoped, join(project, '.openfilm', 'media-links.json'));
    if (lstatSync(links, { throwIfNoEntry: false })) throw new Error('TrailerVerify 不允许外部素材声明。');
  }
  const verified = Object.entries(trailerFiles).map(([path, hash]) => {
    const file = assertInsideWorkbench(scoped, join(source, path));
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('TrailerVerify 只接受工程内独立文件。');
    const bytes = readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error(`TrailerVerify 基准内容已变化：${path}`);
    return [path, bytes];
  });
  const fixture = await startFixture(root, 'TrailerVerify', (folder) => {
    for (const [path, bytes] of verified) {
      const target = join(folder, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
    }
  });
  Object.freeze(fixture.paths);
  Object.freeze(fixture);
  trailerFixtures.add(fixture);
  return fixture;
}

async function startFixture(temp, name, prepare, seed = false) {
  mkdirSync(temp, { recursive: true });
  const data = mkdtempSync(join(temp, 'gemini-live-'));
  const paths = dataPaths(data);
  const folder = join(paths.library, name);
  const close = () => runLauncher(['stop'], { data });
  try {
    prepare(folder);
    runLauncher(['start', '--no-open'], { data });
    const { run } = await inspectStudio(paths);
    const { project } = await openInStudio(run, { path: folder, now: false });
    if (seed) await studioApi(run, '/api/plugins/film/projects/' + project.id + '/edit', {
      body: { ops: [{ op: 'insert', newTrack: 0, clip: { id: 'test-shot', src: 'assets/clip-a.mp4', time: [0, 1] } }] },
    });
    const editorUrl = run.origin + '/open?key=' + encodeURIComponent(run.key)
      + '&to=' + encodeURIComponent('/projects/' + project.id);
    return { folder, close, editorUrl, projectId: project.id, paths };
  } catch (error) {
    close();
    throw error;
  }
}
