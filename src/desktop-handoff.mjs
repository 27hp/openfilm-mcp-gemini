import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { assertInsideWorkbench, dataPaths, isInside, WORKBENCH_ROOT } from './config.mjs';
import { saveReviewCopy } from './desktop-copy.mjs';
import { desktopStudio } from './desktop-target.mjs';
import { openInStudio } from './studio.mjs';

export class HandoffError extends Error {}
const invalid = '请从工作台工程库打开要交接的工程。';
const changed = '工程或时间线已变化，请等保存完成后重新交接。';

function inspect(paths, project) {
  try {
    const scope = { data: paths.library };
    const folder = assertInsideWorkbench(scope, project.path);
    if (relative(paths.library, dirname(folder)) || basename(folder).startsWith('.')) throw new Error();
    const read = (file) => {
      const path = assertInsideWorkbench(scope, join(folder, file));
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isFile() || stat.nlink !== 1) throw new Error();
      return readFileSync(path, 'utf8');
    };
    const id = read('.openfilm/id')?.trim() || '';
    const text = read('film.html');
    if ((!id && !text) || id !== project.id) throw new Error();
    return { folder, id, rev: text === null ? null : createHash('sha256').update(text).digest('hex').slice(0, 16) };
  } catch { throw new HandoffError(invalid); }
}

export async function handoff({ paths, project, rev }, { find = desktopStudio, open = openInStudio } = {}) {
  const before = inspect(paths, project);
  if (rev !== undefined && rev !== before.rev) throw new HandoffError(changed);
  const temporary = isInside(join(WORKBENCH_ROOT, 'tests', '.tmp'), paths.data);
  if (temporary && !/^gemini-live-[\w-]+$/.test(basename(paths.data))) throw new HandoffError(invalid);
  const desk = await find({ launch: true });
  if (!desk) throw new HandoffError('未连接到 OpenFilm 桌面版。请手动打开桌面版，等主界面出现后重试。');
  const { folder, id, rev: current } = inspect(paths, project);
  if (current !== before.rev) throw new HandoffError(changed);
  let target = folder;
  if (temporary) {
    try {
      target = saveReviewCopy({ folder, library: dataPaths(join(WORKBENCH_ROOT, 'data')).library, rev: current });
    } catch { throw new HandoffError('无法安全保存联调副本。请检查工程版本、素材链接和工作台库的写入权限。'); }
  }
  try {
    const opened = await open(desk, { path: target, now: false, waitForPage: true });
    const result = opened.project;
    if (!result?.id || relative(target, result.path) || (temporary ? result.id === id : id && result.id !== id)) throw new Error();
    return { ok: true, copied: temporary, name: basename(target), visible: opened.pages > 0 };
  } catch {
    throw new HandoffError('未能确认桌面版已打开目标工程。请先切到 OpenFilm 核对，避免同时在两边编辑。');
  }
}
