import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only Studio can resolve an id to a folder. No paths or desktop credentials cross the UI boundary.
export default function routes(studio) {
  let opening = false;
  return {
    'POST /projects/:project/desktop': async ({ req, params }) => {
      const body = await studio.readJson(req, 256);
      if (!body || Object.keys(body).join() !== 'rev' || typeof body.rev !== 'string' || !/^[a-f0-9]{16}$/.test(body.rev)) {
        throw new studio.HttpError(400, '请先保存时间线。');
      }
      if (opening) throw new studio.HttpError(409, '正在交接，请稍候。');
      opening = true;
      try {
        const root = process.env.WEB_AI_WORKBENCH_ROOT;
        const home = process.env.OPENFILM_HOME;
        if (!root || !isAbsolute(root) || !home || !isAbsolute(home) || req.headers['x-openfilm-session']) throw new Error();
        const load = (name) => import(pathToFileURL(join(root, 'src', name)).href);
        const { dataPaths, PLUGIN_NAME, PLUGIN_UID, assertInsideWorkbench } = await load('config.mjs');
        const paths = dataPaths(dirname(home));
        if (studio.id !== PLUGIN_UID || relative(home, paths.home) ||
            relative(paths.library, process.env.OPENFILM_LIBRARY) ||
            relative(assertInsideWorkbench(paths, join(paths.skills, PLUGIN_NAME)), studio.folder)) throw new Error();
        const project = await studio.project(params.project);
        if (project.id !== params.project || relative(project.path, studio.projectOf(req))) throw new Error();
        const { handoff, HandoffError } = await load('desktop-handoff.mjs');
        try { return await handoff({ paths, project, rev: body.rev }); }
        catch (error) {
          if (error instanceof HandoffError) return { ok: false, message: error.message };
          throw error;
        }
      } catch {
        throw new studio.HttpError(403, '请在本机独立工作台里打开工程后再试。');
      } finally { opening = false; }
    },
  };
}
