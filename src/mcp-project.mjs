import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataPaths, assertInsideWorkbench, isInside, runtimes, WORKBENCH_ROOT, OPENFILM_DIR, SUPPORTED_OPENFILM_VERSIONS, readOpenfilmVersion } from './config.mjs';
import { sampleVideos } from './city-draft.mjs';
import { listProjectFiles } from './media-links.mjs';
import { generatePreviewSheet } from './preview-sheet.mjs';
import { inspectStudio } from './studio.mjs';
import { assetsOf, snapshotOf } from '../plugin/web-ai-bridge/core/context.mjs';
import { readPlan, PlanError } from '../plugin/web-ai-bridge/core/plan.mjs';
import { compilePlan } from '../plugin/web-ai-bridge/core/compile.mjs';
import { isClipId } from '../plugin/web-ai-bridge/core/media.mjs';
import {
  BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC, CODE_FILE_MAX_BYTES,
  capabilitiesOf, isEditableCodePath,
} from '../plugin/web-ai-bridge/core/capabilities.mjs';
import {
  getOpenfilmAudioAdapter,
  preprocessLibraryOps,
  warmOpenfilmAudioLibrary,
} from './library-audio.mjs';

const CODE_SUMMARY_TOTAL_BUDGET = 64 * 1024;

/** Read authored HTML/JS/CSS/SVG code files in `scenes/`, `mg/`, `titles/`, `shared/` so Gemini can inspect and iterate on them across turns. */
export function collectProjectCodeFiles(project, listing) {
  const candidates = [
    ...(listing?.pages ?? []).filter((p) => !p.part),
    ...(listing?.others ?? []),
  ].filter((entry) => entry && typeof entry.path === 'string' && isEditableCodePath(entry.path));
  candidates.sort((a, b) => a.path.localeCompare(b.path));
  let budget = CODE_SUMMARY_TOTAL_BUDGET;
  const out = [];
  for (const item of candidates) {
    const full = assertInsideWorkbench({ data: project }, join(project, item.path), '代码页面');
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink()) continue;
    const bytes = st.size;
    const kind = /\.html?$/i.test(item.path) ? 'page' : 'code';
    /** @type {{ path: string, kind: 'page' | 'code', bytes: number, content?: string, truncated?: boolean }} */
    const record = { path: item.path, kind, bytes };
    if (bytes <= CODE_FILE_MAX_BYTES && bytes <= budget) {
      try {
        record.content = readFileSync(full, 'utf8');
        budget -= bytes;
      } catch {
        record.truncated = true;
      }
    } else {
      record.truncated = true;
    }
    out.push(record);
  }
  return out;
}

const native = (path) => import(pathToFileURL(join(OPENFILM_DIR, path)).href);
const runFile = promisify(execFile);

/** Lightweight pure-JS image dimension reader (PNG, JPEG, WebP, GIF) so `fit` works on still images without ffprobe overhead. */
export function probeImageSize(filePath) {
  try {
    const buf = readFileSync(filePath);
    if (buf.length < 10) return null;
    // PNG
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    // GIF
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf.length >= 10) {
      return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    }
    // WebP (VP8 / VP8L / VP8X)
    if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8 ' && buf.length >= 30) return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L' && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
      }
    }
    // JPEG
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2 || i + 2 + len > buf.length) break;
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
          return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch { /* ignore unreadable image headers */ }
  return null;
}

// Studio listFiles does not probe media. Read durations without populating
// the project's disk cache. Limit probing to self-contained local formats.
function durationReader() {
  const { ffmpegDir } = runtimes();
  const cache = new Map();
  const binary = ffmpegDir && join(ffmpegDir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  async function probe(path) {
    try {
      const { stdout } = await runFile(binary, [
        '-v', 'error', '-protocol_whitelist', 'file',
        '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,flac,ogg,aac,mpeg,mpegts,asf,flv,aiff',
        '-show_entries', 'format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic:stream_side_data=rotation', '-of', 'json', path,
      ], { timeout: 2500, windowsHide: true, maxBuffer: 8192, encoding: 'utf8' });
      const {streams = [], format} = JSON.parse(stdout);
      const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
      const audio = streams.find(s => s.codec_type === 'audio');
      const duration = stream => {
        const seconds = Number(stream?.duration) || Number(format?.duration);
        return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
      };
      const metadata = {durationMs: duration(video ?? audio)};
      if (video) {
        const rotation = video.side_data_list?.find(item => item.rotation != null)?.rotation ?? 0;
        const swap = Math.abs(rotation) % 180 === 90;
        metadata.w = swap ? video.height : video.width;
        metadata.h = swap ? video.width : video.height;
        metadata.audioMs = audio ? duration(audio) : 0;
      }
      return metadata;
    } catch { /* Missing or unreadable metadata stays unknown. Never expose stderr or local paths. */ }
  }
  return async (files, resolveFile, preflight) => {
    for (const file of files) {
      if (file.kind === 'image' && !(file.w > 0 && file.h > 0)) {
        const dims = probeImageSize(resolveFile(file.path));
        if (dims && dims.w > 0 && dims.h > 0) Object.assign(file, dims);
      }
    }
    if (!binary) return;
    const pending = files.filter(f => ['video', 'audio'].includes(f.kind) && !f.endless && (f.kind === 'video' || !(f.durationMs > 0)));
    // Warm the cache locally before the public gateway opens. Keep the shorter
    // budget for subsequent requests, which have an 8 s gateway deadline.
    const startUntil = Date.now() + (preflight ? 20000 : 4000);
    let next = 0;
    const worker = async () => {
      while (next < pending.length) {
        const file = pending[next++];
        const path = resolveFile(file.path);
        if (!path) continue;
        let stat;
        try { stat = lstatSync(path, { throwIfNoEntry: false }); } catch { continue; }
        if (!stat?.isFile()) continue;
        const key = JSON.stringify([path, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
        if (!cache.has(key)) {
          if (Date.now() >= startUntil) continue;
          if (cache.size >= 512) cache.delete(cache.keys().next().value);
          cache.set(key, probe(path));
        }
        Object.assign(file, await cache.get(key));
      }
    };
    await Promise.all([worker(), worker()]);
  };
}

// Studio lists literal file names. OpenFilm writes film sources as URL paths, so normalize Windows separators before
// checking them. A page may carry a query string, which is part of its iframe URL and must survive the snapshot.
const safeRelative = (path, listedFile = false) => typeof path === 'string' && (listedFile || !path.includes('#'))
  && /^[^\\/:?%\x00-\x1f]+(?:\/[^\\/:?%\x00-\x1f]+)*$/.test(path.replace(/\\/g, '/'))
  && path.replace(/\\/g, '/').split('/').every((part) => part === part.trim() && !part.endsWith('.'));

export function safeFilmSrc(path) {
  if (typeof path !== 'string') return false;
  const normalized = path.replace(/\\/g, '/');
  const beforeQuery = normalized.split('?', 1)[0];
  if (beforeQuery.startsWith('/')) return false;
  if (/\.html?$/i.test(beforeQuery)) return safeRelative(beforeQuery, true);
  const hash = beforeQuery.lastIndexOf('#');
  const file = hash < 0 ? beforeQuery : beforeQuery.slice(0, hash);
  if (/\.html?$/i.test(file)) return safeRelative(file, true);
  return beforeQuery === normalized && safeRelative(file);
}

function refuseLinkedFiles(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('原型仅支持没有链接文件的工程。');
    if (entry.isDirectory()) refuseLinkedFiles(join(folder, entry.name));
  }
}

function mediaPathRedactor(entries) {
  const replacements = new Map();
  const foldCase = process.platform === 'win32';
  const key = (text) => foldCase ? text.toLowerCase() : text;
  for (const { name, to } of entries) {
    const url = pathToFileURL(to);
    const forms = [to, to.replace(/\\/g, '/'), JSON.stringify(to).slice(1, -1), url.href];
    for (const form of forms) if (!replacements.has(key(form))) replacements.set(key(form), name);
  }
  if (!replacements.size) return (text) => text;
  const paths = [...replacements.keys()].sort((a, b) => b.length - a.length)
    .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // A large directory of linked media can exceed the engine's single-regexp limit.
  const patterns = [];
  for (let i = 0; i < paths.length; i += 64) {
    patterns.push(new RegExp(paths.slice(i, i + 64).join('|'), foldCase ? 'gi' : 'g'));
  }
  return (text) => {
    for (const pattern of patterns) text = text.replace(pattern, match => replacements.get(key(match)) ?? '[本机素材]');
    return text;
  };
}

export async function createBoundProjectReader(project, id) {
  const [filmModule, operations, fileModule, settingsModule] = await Promise.all([
    native('plugins/film/server/film.mjs'), native('plugins/film/server/ops.mjs'),
    native('studio/server/files.mjs'), native('plugins/film/server/project-settings.mjs'),
  ]);
  const addDurations = durationReader();
  return async function readProject({ preflight = false } = {}) {
    refuseLinkedFiles(project);
    const [film, { listing, media }, settings] = await Promise.all([
      filmModule.readProjectFilm(project), listProjectFiles(project, fileModule.listFiles), settingsModule.readProjectSettings(project),
    ]);
    if (!film.value && film.text.trim()) throw new Error('当前工程的 film.html 无法解析。');
    const files = [];
    const pages = listing.pages.filter((page) => !page.part).map((page) => ({ ...page, kind: 'mg' }));
    for (const { path, kind, durationMs, audioMs, endless, w, h, fps } of [...listing.files, ...pages]) {
      // Validated aliases may contain literal characters which the native film parser URL-decodes.
      if (!media.has(path) && !(safeRelative(path, true) && media.resolve(path))) continue;
      files.push({ path, kind, durationMs, audioMs, endless, w, h, fps });
    }
    await addDurations(files, media.resolve, preflight);
    if (preflight) await warmOpenfilmAudioLibrary();
    const audioAdapter = await getOpenfilmAudioAdapter();
    const hasTextAsset = existsSync(join(project, BUILTIN_TEXT_SRC));
    const hasWhiteTransition = existsSync(join(project, BUILTIN_WHITE_SRC));
    const publicText = mediaPathRedactor(media.entries);
    const codeFiles = collectProjectCodeFiles(project, listing);
    for (const file of codeFiles) {
      if (file.content !== undefined) file.content = publicText(file.content);
    }
    const input = {
      projectId: id, projectFolder: project, name: basename(project), rev: film.rev, film: film.value,
      files, codeFiles, fps: settings.fps, hasTextAsset, hasWhiteTransition,
      hasAudioLibrary: Boolean(audioAdapter?.supported),
      audioCatalogCounts: audioAdapter?.counts ?? null,
      audioAdapter,
    };
    return { input, applyOps: operations.applyOps, publicText };
  };
}

export async function bindProject(folder, paths = dataPaths()) {
  const project = assertInsideWorkbench({ data: resolve(folder) }, resolve(folder), 'MCP project');
  const identityFile = join(project, '.openfilm', 'id');
  const identify = () => {
    assertInsideWorkbench({ data: project }, identityFile, 'MCP 工程 ID');
    return readFileSync(identityFile, 'utf8').trim();
  };
  const id = identify();
  if (!/^[\w-]{6,80}$/.test(id)) throw new Error('工程尚未登记或工程 ID 无效。');
  const bound = await inspectStudio(paths);
  if (!bound.running || !SUPPORTED_OPENFILM_VERSIONS.includes(bound.said.version) || bound.said.version !== readOpenfilmVersion()) throw new Error('请重启隔离工作台，确保它和本机 OpenFilm 使用相同的受支持版本。');
  const readProject = await createBoundProjectReader(project, id);
  return async function readBoundProject(options) {
    const current = await inspectStudio(paths);
    if (!current.running || current.run.origin !== bound.run.origin || current.run.pid !== bound.run.pid || current.run.key !== bound.run.key
        || identify() !== id) throw new Error('隔离 Studio 或工程身份已变化，请重新绑定。');
    return readProject(options);
  };
}

export function bindSyntheticProject(folder) {
  const testRoot = join(WORKBENCH_ROOT, 'tests', '.tmp');
  const data = dirname(dirname(resolve(folder)));
  assertInsideWorkbench({ data: testRoot }, data, 'MCP 测试数据');
  return bindProject(folder, dataPaths(data));
}

const SAFE_PATH_RE = /^[a-zA-Z0-9_.\[\]]{1,80}$/;
const SAFE_LIST = (items) => (Array.isArray(items) && items.length ? items.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_ -]{1,40}$/.test(x)).join(', ') : '');

// Only reconstruct recognised diagnostics from sanitized details or matched patterns.
// Never forward native error text, arbitrary clip labels, free user text, or local file paths to the remote client.
export function publicPlanError(message, detail = null) {
  const range = /^片段 "([^"]+)" 的([入出])点 (\d+(?:\.\d+)?)s 超出素材时长 (\d+(?:\.\d+)?)s$/.exec(message);
  if (range && isClipId(range[1])) {
    const [, id, point, seconds, duration] = range;
    const limit = point === '入' ? 'time[0] 必须小于' : 'time[1] 请勿超过';
    return `片段 ${id} 的${point}点为 ${seconds}s，素材时长为 ${duration}s。${limit} ${duration}s。`;
  }
  const silent = /^片段 "([a-zA-Z][\w-]*)" 的视频没有音轨/.exec(message);
  if (silent) return '片段 ' + silent[1] + ' 的视频没有音轨，请改用 audioSeconds 大于 0 的素材。';
  const overlap = /^轨道 (\d+) 上片段 "([^"]+)"（[\d.]+s~([\d.]+)s）与 "([^"]+)"（从 ([\d.]+)s 开始）重叠 ([\d.]+)s。/.exec(message);
  if (overlap && isClipId(overlap[2]) && isClipId(overlap[4])) {
    const [, track, prev, end, next, start, seconds] = overlap;
    return `轨道 ${track} 的 ${prev} 与 ${next} 重叠 ${seconds}s。要无缝衔接，请将 ${next} 的 at 从 ${start} 改为 ${end}，并重新核对后续切点。`;
  }
  if (message.startsWith('方案会修改已锁定的轨道') || detail?.code === 'LOCKED_TRACK') {
    return '请重新读取 get_timeline，保留 locked 为 true 的轨道及片段。';
  }
  if (detail && typeof detail === 'object') {
    const loc = typeof detail.path === 'string' && SAFE_PATH_RE.test(detail.path) ? detail.path : null;
    const opNum = Number.isInteger(detail.opIndex) && detail.opIndex >= 0 ? detail.opIndex + 1 : null;
    const allowed = SAFE_LIST(detail.allowed);
    if (detail.op === 'stage') {
      return `第 ${opNum ?? '?'} 项 stage 操作${loc ? `（${loc}）` : ''}：请直接写 w、h，均为 16 到 8192 的整数像素。参考 opExamples。`;
    }
    if (detail.op === 'insert') {
      const prefix = `第 ${opNum ?? '?'} 项 insert 操作${loc ? `（${loc}）` : ''}：`;
      if (detail.misplaced === 'inside_clip' || detail.misplaced === 'outside_clip') {
        return prefix + '请把 src、time、speed、volume、sound、fit、fade 等放在 clip 内，at 和 track 或 newTrack 放在 clip 外，轨道字段只能选一个。';
      }
      if (detail.code === 'UNKNOWN_ASSET' || (detail.code === 'MISSING_FIELD' && detail.field === 'src')) {
        return prefix + 'clip.src 必须使用本次工程摘要中 assets 的 id。';
      }
      if ((detail.field === 'track' || detail.field === 'newTrack') && detail.code === 'INVALID_VALUE') {
        return prefix + '请用从 0 开始的整数轨号，新建轨用 newTrack，已有轨用 track。';
      }
      if (detail.field === 'id' && (detail.code === 'INVALID_VALUE' || detail.code === 'DUPLICATE_ID')) {
        return prefix + 'clip.id 需唯一，以英文字母开头，最多 64 个字母、数字、下划线或短横线。';
      }
    }
    const head = loc ? `${loc}: ` : (opNum ? `第 ${opNum} 项操作: ` : '');
    switch (detail.code) {
      case 'UNSUPPORTED_OP':
        return `${head}不支持的操作${allowed ? `（允许：${allowed}）` : ''}`;
      case 'UNSUPPORTED_FIELD':
        return `${head}不支持的字段${allowed ? `（允许：${allowed}）` : ''}`;
      case 'INVALID_TRANSITION_TYPE':
        return `${head}不支持的转场类型${allowed ? `（允许：${allowed}）` : ''}`;
      case 'CONFLICTING_FIELDS':
        return `${head}${typeof detail.reason === 'string' ? detail.reason : '字段冲突'}`;
      case 'MISSING_FIELD':
        return `${head}缺少必填字段${typeof detail.reason === 'string' ? `（${detail.reason}）` : ''}`;
      case 'UNKNOWN_CLIP':
        return `${head}引用的片段${isClipId(detail.clip) ? ` ${detail.clip}` : ''} 不存在`;
      case 'DUPLICATE_ID':
        return `${head}片段 id${isClipId(detail.clip) ? ` ${detail.clip}` : ''} 已被使用`;
      case 'OUT_OF_RANGE': {
        const bounds = Number.isFinite(detail.min) && Number.isFinite(detail.max)
          ? `（允许 ${detail.min}~${detail.max}）`
          : Number.isFinite(detail.max) ? `（最大 ${detail.max}）`
            : Number.isFinite(detail.min) ? `（最小 ${detail.min}）` : '';
        return `${head}数值超出允许范围${bounds}`;
      }
      case 'TRANSITION_DURATION_EXCEEDED':
        return `${head}转场时长过长${Number.isFinite(detail.max) ? `（当前相邻片段最多允许 ${detail.max}s）` : ''}`;
      case 'TRANSITION_NOT_ADJACENT':
      case 'TRANSITION_TRACK_MISMATCH':
      case 'BUILTIN_ASSET_MISSING':
      case 'INSUFFICIENT_HANDLE':
      case 'UNSAFE_STYLE':
      case 'UNSAFE_TEXT':
      case 'INVALID_PAGE_PATH':
      case 'INVALID_PAGE_PROTOCOL':
      case 'UNSAFE_PAGE':
      case 'INVALID_PLAN':
        return `${head}${typeof detail.reason === 'string' ? detail.reason : '参数校验未通过'}`;
      case 'TRANSITION_UNSUPPORTED_KIND':
        return `${head}该转场类型不适用于此片段类型${allowed ? `（允许：${allowed}）` : ''}`;
      case 'INVALID_COLOR':
        return `${head}颜色格式不合法（允许十六进制 #rgb/#rrggbb/#rrggbbaa、rgb()/rgba()、transparent 或常见颜色词）`;
      case 'INVALID_SHADOW':
        return `${head}阴影格式不合法${allowed ? `（允许预设：${allowed}，或标准 CSS text-shadow）` : ''}`;
      case 'INVALID_VALUE':
        return `${head}值不合法${allowed ? `（允许：${allowed}）` : typeof detail.reason === 'string' ? `（${detail.reason}）` : typeof detail.expected === 'string' ? `（期望：${detail.expected}）` : ''}`;
      case 'NATIVE_REFUSED':
        return `${detail.op && /^[a-z-]+$/.test(detail.op) ? `${detail.op} 操作` : '操作'}被拒绝：${typeof detail.reason === 'string' ? detail.reason : '请检查片段 id 与轨道号'}`;
      default:
        break;
    }
  }
  const insert = /^第 (\d+) 条操作（insert）/.exec(message);
  const stage = /^第 (\d+) 条操作（stage）/.exec(message);
  if (stage) return `第 ${stage[1]} 项 stage 操作请直接写 w、h，均为 16 到 8192 的整数像素。参考 opExamples。`;
  if (insert) {
    const prefix = `第 ${insert[1]} 项 insert 操作`;
    if (/的 (newTrack|track) 必须/.test(message)) return prefix + '请用从 0 开始的整数轨号，新建轨用 newTrack，已有轨用 track。';
    if (message.includes('引用的素材') || message.includes('缺少 src'))
      return prefix + '的 clip.src 必须使用本次工程摘要中 assets 的 id。';
    if (message.includes('的 id "'))
      return prefix + '的 clip.id 需唯一，以英文字母开头，最多 64 个字母、数字、下划线或短横线。';
    if (message.includes('不支持的字段') || message.includes('缺少 clip') || message.includes('只能写一个'))
      return prefix + '请把 src、time、speed、volume、sound 放在 clip 内，at 和 track 或 newTrack 放在 clip 外，轨道字段只能选一个。';
  }
  const operation = message.match(/^第\s*(\d+)\s*(?:个|条|项|步)/)?.[1];
  return operation ? `第 ${operation} 项操作没通过校验。` : '方案没通过时间线校验。';
}

/** Shared, read-only compiler path for validation and the local review queue. */
export function previewPlan({ input, applyOps, publicText = (text) => text }, text) {
  const binding = { project: input.projectId, rev: input.rev };
  const reject = (errors, extra = {}) => ({ result: { ...binding, ok: false, ...extra, errors: errors.map(publicText) } });
  let parsed;
  try {
    parsed = readPlan(text).plan;
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    return reject(['无法解析 openfilm_plan JSON。']);
  }
  if (parsed.openfilm_plan !== 1) return reject(['需要 openfilm_plan: 1。']);
  if (parsed.project !== binding.project || parsed.rev !== binding.rev) {
    return reject(['project 或 rev 与绑定工程当前版本不一致，请重新读取。']);
  }
  const libPrep = preprocessLibraryOps(parsed.ops, input.files, input.audioAdapter);
  if (!libPrep.ok) {
    return reject(libPrep.errors);
  }
  const matchExtra = libPrep.libraryMatches.length ? {
    libraryMatches: libPrep.libraryMatches.map((match) => ({ ...match,
      ref: typeof match.ref === 'string' ? publicText(match.ref) : undefined,
    })),
  } : {};
  // Keep only protocol data used by the compiler. The reviewer displays the compiled impact.
  const plan = { openfilm_plan: 1, ...binding,
    ...(typeof parsed.summary === 'string' ? { summary: parsed.summary.slice(0, 200) } : {}), ops: parsed.ops };
  if (libPrep.searchOnly) {
    const curSnap = snapshotOf(input);
    return {
      plan,
      compiled: {
        ok: true,
        batches: [],
        pageWrites: [],
        libraryImports: [],
        libraryMatches: libPrep.libraryMatches,
        searchOnly: true,
        warnings: [],
        warningCodes: [],
        stats: { duration: curSnap.duration, inserted: [], removed: [], changed: [] },
      },
      result: {
        ...binding,
        ok: true,
        searchOnly: true,
        ...matchExtra,
        note: '已从 OpenFilm 内置音效/配乐库匹配候选（见 libraryMatches）。请结合候选 cid 与 dur 补充 sfx 或 insert 时间线操作后重新预检并调用 submit_plan。',
      },
    };
  }
  const effectivePlan = { ...plan, ops: libPrep.rewrittenOps };
  const effectiveFiles = libPrep.virtualFiles.length ? [...input.files, ...libPrep.virtualFiles] : input.files;
  const compiled = compilePlan(effectivePlan, {
    projectId: binding.project,
    rev: binding.rev,
    film: input.film,
    assets: assetsOf(effectiveFiles),
    applyOps,
    hasTextAsset: input.hasTextAsset,
    hasWhiteTransition: input.hasWhiteTransition,
  });
  if (!compiled.ok) {
    const details = compiled.errorDetails ?? [];
    return reject([...new Set(compiled.errors.map((msg, idx) => publicPlanError(msg, details[idx] ?? null)))], matchExtra);
  }
  compiled.effectivePlan = effectivePlan;
  compiled.libraryImports = libPrep.libraryImports;
  compiled.libraryMatches = libPrep.libraryMatches;
  const { inserted, removed, changed, pagesWritten, pagesDeleted, ...counts } = compiled.stats;
  const stats = {
    ...counts,
    inserted: inserted.filter(isClipId),
    removed: removed.filter(isClipId),
    changed: changed.filter(isClipId),
    ...(Array.isArray(pagesWritten) ? { pagesWritten: pagesWritten.filter(isEditableCodePath) } : {}),
    ...(Array.isArray(pagesDeleted) ? { pagesDeleted: pagesDeleted.filter(isEditableCodePath) } : {}),
  };
  return {
    plan,
    compiled,
    result: {
      ...binding,
      ok: true,
      stats,
      ...matchExtra,
      warningCount: compiled.warnings.length,
      ...(compiled.warningCodes?.length ? { warningCodes: compiled.warningCodes } : {}),
    },
  };
}

function sanitizePreviewNote(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, '[本机路径]')
    .replace(/\/(?:Users|home|var|tmp|opt|mnt)\/[^\s"'<>]+/g, '[本机路径]');
}

async function encodePreviewPngToJpegBase64(pngFile) {
  const { ffmpegDir } = runtimes();
  if (!ffmpegDir) throw new Error('ffmpeg unavailable');
  const ffmpeg = join(ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const encode = async (quality) => {
    const { stdout } = await runFile(ffmpeg, [
      '-nostdin', '-v', 'error', '-i', pngFile,
      '-vf', "scale='min(1600,iw)':-2", '-frames:v', '1',
      '-c:v', 'mjpeg', '-q:v', String(quality), '-f', 'image2pipe', 'pipe:1',
    ], { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' });
    return stdout;
  };
  let jpeg = await encode(5);
  if (jpeg.length > 1.3 * 1024 * 1024) {
    const smaller = await encode(9);
    if (smaller.length > 2 && smaller.readUInt16BE() === 0xffd8) jpeg = smaller;
  }
  if (jpeg.length <= 2 || jpeg.readUInt16BE() !== 0xffd8) {
    throw new Error('Failed to encode preview JPEG');
  }
  return jpeg.toString('base64');
}

export async function callProjectTool(readProject, tool, args = {}) {
  const loaded = await readProject();
  if (tool === 'validate_plan') return previewPlan(loaded, args.plan).result;
  const { input } = loaded;
  const sanitizeTracks = (rawTracks = []) => rawTracks.map((track) => {
    const outTrack = { ...track };
    if (outTrack.captions && !safeRelative(outTrack.captions)) delete outTrack.captions;
    outTrack.clips = (outTrack.clips ?? []).map((clip) => {
      const out = { ...clip };
      if (!safeFilmSrc(out.src)) delete out.src;
      else out.src = (loaded.publicText?.(out.src) ?? out.src).replace(/\\/g, '/');
      if (!isClipId(out.id)) delete out.id;
      delete out.name;
      return out;
    });
    return outTrack;
  });
  if (tool === 'get_visual_preview') {
    const mode = args.mode ?? 'timeline';
    if (!['timeline', 'assets'].includes(mode)) {
      return { ok: false, errors: ['mode 仅支持 timeline 或 assets。'] };
    }
    if (!input.projectFolder) {
      return { ok: false, errors: ['当前会话未绑定工程目录，无法生成视觉预览。'] };
    }
    if (mode === 'timeline') {
      const count = Math.min(24, Math.max(1, Math.round(Number(args.frames) || 12)));
      const res = await generatePreviewSheet(input.projectFolder, { count });
      const base64 = await encodePreviewPngToJpegBase64(res.file);
      const note = sanitizePreviewNote(loaded.publicText ? loaded.publicText(res.note) : res.note);
      return {
        ok: true,
        mode: 'timeline',
        frameCount: res.frameCount,
        note,
        _images: [{ mimeType: 'image/jpeg', data: base64 }],
      };
    }
    const assetId = typeof args.asset === 'string' && args.asset.trim() ? args.asset.trim() : undefined;
    const imgs = await sampleVideos(
      { folder: input.projectFolder, verifyInputs() {} },
      input,
      AbortSignal.timeout(25000),
      { assetId },
    );
    return {
      ok: true,
      mode: 'assets',
      count: imgs.length,
      sheets: imgs.map(({ asset: id, seconds, grid }, i) => ({
        image: i + 1,
        asset: id,
        grid,
        timestamps: seconds,
      })),
      _images: imgs.map((i) => ({ mimeType: 'image/jpeg', data: i.data })),
    };
  }
  const snap = snapshotOf(input);
  if (tool === 'get_project_summary') {
    const { project, name, rev, stage, fps, duration, assets, assetsOmitted, tracks: rawTracks } = snap;
    const tracks = sanitizeTracks(rawTracks);
    const capabilities = capabilitiesOf({
      openfilmVersion: readOpenfilmVersion(),
      hasTextAsset: input.hasTextAsset ?? true,
      hasWhiteTransition: input.hasWhiteTransition ?? true,
      hasAudioLibrary: Boolean(input.hasAudioLibrary),
      audioCatalogCounts: input.audioCatalogCounts ?? null,
    });
    const instructions = 'get_project_summary 已内联当前时间线 tracks（首次读取一次即可同时获得工程、素材、时间线与能力清单；后续需要单独刷新时间线可调 get_timeline）。submit_plan 成功后会直接返回最新 rev、trackCount、clipCount 与 duration，可直接用于下一轮规划。按需可调 get_visual_preview 查看合成成片拼图（mode 为 timeline）或素材抽帧雪碧图（mode 为 assets）。按用户最新要求设计剪辑，保留未要求更改的部分。用户改口时以新要求为准。示例不限定成片时长、素材数量、画幅或轨数。仅在实际收到预览图时描述画面。'
      + '由你生成并预检方案，无需用户编写操作。validate_plan 的 plan 参数是 JSON 字符串，包含 openfilm_plan:1、本次 project、rev、创意说明 summary 和操作数组 ops。'
      + '请先查阅 capabilities 了解全部可用操作、字段（含 fit、fade、volumeKeys、reverse、box、size、style）、转场类型、文字动画预设、audioLibrary 内置免费音效与配乐库（5792 种 CC0 音效 + 1239 首 CC0 配乐）以及 codePages 代码动效页面能力。'
      + '【内置音效与配乐库（audioLibrary）】本机已开放 OpenFilm 内置免费音效与配乐目录（约 5792 种 CC0 音效 + 1239 首 CC0 配乐）。你可以直接使用 capabilities.audioLibrary.sfxPresets / musicPresets 中的现成 cid，也可以在 validate_plan 中单独提交 op 为 library（kind 填 sfx 或 music，query 填中英文关键词）来搜索查看候选列表（libraryMatches 会返回最优项及最多 8 个备选 cid 与精确 dur，不会修改时间线）；放置音效可直接用 op 为 sfx 一步到位（传 cid 如 sound/whoosh 或 query 如 cinematic impact boom，指定 at、volume、newTrack/track），背景配乐可先用 library 声明别名再用 insert 挂载，submit_plan 会自动导入工程。'
      + '【重要：支持任意编写 HTML/Web/DOM/SVG/Canvas 2D/WebGL 代码动效】当用户需要自定义 MG 动效、DOM 标题、光学转场、粒子/流光/色散或叠加滤镜时，请在同一 plan 的 ops 中先用 op 为 page（传入 path 如 scenes/xxx.html 与完整 html 代码字符串；配套模块可写 shared/*.js、shared/*.css、shared/*.svg）写入代码页面，再用 op 为 insert（src 填 scenes/xxx.html，time 填 [0, 时长]，style 可填 mix-blend-mode: screen，newTrack: 0）叠到上层轨道。'
      + 'HTML 页面须离线自包含（禁止外部 http/https CDN），透明叠层设 html,body{margin:0;height:100%;overflow:hidden;background:transparent}，并在脚本中暴露 window.film = { duration?, ready?, width?, height?, frame(t) { /* 画面仅由 t 秒决定 */ } }。已有自定义代码文件会随 codeFiles 返回，可直接修改覆盖或设 delete:true 删除。'
      + '下方 opExamples 仅演示单项写法，请按实际要求选镜和定时。用 assets 的 id（或刚用 page 写入的 path）作为 src，新片段 id 唯一，以英文字母开头，只用英文字母、数字、短横线和下划线。'
      + '单位为秒。time 为源入点和出点，出点不超过 dur。at 为成片起点，同轨无缝衔接时下一个 at = 前一个 at + (出点-入点)/speed，默认 speed 为 1。'
      + '轨道从 0 开始，0 为最顶层。新建轨只在首段用 newTrack，已有轨用 track。保留 locked 轨道。'
      + '非标准比例素材铺满画布请在 clip 内写 fit: cover（与 box 互斥）。切点转场可用内置 transition 操作，也可用自定义 HTML 页面配合 mix-blend-mode: screen / plus-lighter 叠在切点上方。快速预设标题可用 text 操作，高定制动效标题请用 page + insert。'
      + '需要独立原声时画面设 volume:0，声音片段设 sound:true，仅取 audioSeconds 大于 0 的视频，原声出点不超过 audioSeconds。';
    const opExamples = [
      {op:'insert',clip:{id:'v1',src:'<素材id>',time:[0,2],speed:1,volume:0,fit:'cover',fade:[0.2,0]},at:0,newTrack:0},
      {op:'insert',clip:{id:'v2',src:'<素材id>',time:[0,2],speed:1,volume:0,fit:'cover'},at:2,track:0},
      {op:'insert',clip:{id:'a1',src:'<有声视频id>',time:[0,4],sound:true,fade:[0.2,0.3]},at:0,newTrack:1},
      {op:'transition',from:'v1',to:'v2',type:'cut-zoom-through',duration:0.4},
      ...(capabilities.text.supported ? [{op:'text',id:'title1',text:'开场标题',at:0,duration:2.5,position:'center',font:'SmileySans',color:'#ffffff',in:'pop',out:'fade-out'}] : []),
      ...(capabilities.audioLibrary.supported ? [{op:'sfx',id:'sfx1',cid:'sound/whoosh',at:2,volume:0.65,newTrack:2}] : []),
      {op:'page',path:'scenes/flare-title.html',duration:2.5,html:"<!doctype html><html><head><meta charset='utf-8'><style>html,body{margin:0;height:100%;overflow:hidden;background:transparent;display:grid;place-items:center}</style></head><body><canvas id='c'></canvas><script>const c=document.getElementById('c'),g=c.getContext('2d');window.film={duration:2.5,frame(t){c.width=innerWidth;c.height=innerHeight;g.clearRect(0,0,c.width,c.height);/* draw deterministic MG for t */}};</script></body></html>"},
      {op:'insert',clip:{id:'mg1',src:'scenes/flare-title.html',time:[0,2.5],style:'mix-blend-mode: screen'},at:0,newTrack:0},
      {op:'stage',...stage},
    ];
    if (tracks.length) opExamples.push(
      {op:'move',clip:'<片段id>',at:1,track:0},
      {op:'split',clip:'<片段id>',at:1,restId:'right1'},
      {op:'props',edits:[{clip:'<片段id>',prop:'volume',value:0.5}]},
      {op:'remove',clip:'<片段id>'},
    );
    const codeFiles = Array.isArray(input.codeFiles) ? input.codeFiles : [];
    return {
      project, name, rev, stage, fps, duration, assets, assetsOmitted, tracks,
      ...(codeFiles.length ? { codeFiles } : {}),
      capabilities, instructions, opExamples,
      trackCount: tracks.length,
      clipCount: tracks.reduce((n, track) => n + (track.clips?.length ?? 0), 0),
    };
  }
  if (tool === 'get_timeline') {
    const { assets, assetsOmitted, ...timeline } = snap;
    timeline.tracks = sanitizeTracks(timeline.tracks);
    if (Array.isArray(input.codeFiles) && input.codeFiles.length) {
      timeline.codeFiles = input.codeFiles;
    }
    return timeline;
  }
  throw new Error('Unknown project tool');
}
