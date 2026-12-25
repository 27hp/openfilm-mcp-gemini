import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { assertInsideWorkbench, PLUGIN_NAME, WORKBENCH_ROOT } from './config.mjs';
import { createReviewQueue } from './mcp-review.mjs';
import { isTrailerFixture } from '../tests/mcp-live-fixture.mjs';
import { isInPlaceSession } from './in-place-session.mjs';
import { isProjectSession, sessionRoot } from './project-copy.mjs';

// This receiver belongs to exactly one isolated fixture. The public OAuth
// gateway gets only submit(), never the editor URL, pairing key or ticket.
export async function startEditorReview({ fixture, readProject, creative = false, continuous = false, onChange = () => {} }) {
  const { paths, projectId } = fixture;
  const inPlace = isInPlaceSession(fixture);
  const projectCopy = isProjectSession(fixture) || inPlace;
  const root = inPlace ? paths.data : projectCopy ? sessionRoot : join(WORKBENCH_ROOT, 'tests', '.tmp');
  const dir = assertInsideWorkbench({ data: root }, paths.data);
  const name = isTrailerFixture(fixture) ? 'TrailerVerify' : 'Synthetic Gemini';
  if ((!projectCopy && (!/^gemini-live-[\w-]+$/.test(dir.slice(root.length + 1))
      || resolve(fixture.folder) !== join(dir, 'Projects', name)))
      || (await readProject()).input.projectId !== projectId) throw new Error('需要独立合成工程。');
  const origin = new URL(fixture.editorUrl).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('仅允许本机编辑器。');
  const entry = assertInsideWorkbench({data:dir},join(paths.skills,PLUGIN_NAME,'ui.js'));
  const original = await readFile(entry,'utf8');
  const key = randomBytes(32).toString('hex');
  const queue = createReviewQueue(readProject, {replacePending:continuous && projectCopy});
  let host, closed = false, delivery;
  const server = createServer({requestTimeout:5000,headersTimeout:4000},async (req,res) => {
    const reply = (code,data = {}) => res.writeHead(code,{
      'cache-control':'no-store','content-type':'application/json; charset=utf-8',
      'x-content-type-options':'nosniff',
    }).end(JSON.stringify(data));
    if (closed || req.headers.host !== host || req.headers.origin !== origin) return reply(403);
    if (req.url !== '/editor') return reply(404);
    res.setHeader('access-control-allow-origin',origin);
    res.setHeader('vary','Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods','POST');
      res.setHeader('access-control-allow-headers','content-type,x-editor-key');
      res.setHeader('access-control-max-age','300');
      return res.writeHead(204).end();
    }
    if (req.method !== 'POST' || req.headers['x-editor-key'] !== key
        || req.headers['content-type'] !== 'application/json') return reply(403);
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1024) return reply(413);
      }
      const { action, ticket, project, appliedRev } = JSON.parse(raw);
      if (project !== projectId || closed) return reply(403);
      if (action === 'result' && delivery && delivery === ticket) {
        delivery = undefined;
        if (continuous && projectCopy) {
          try { fixture.acceptTimeline(appliedRev); }
          catch { onChange('stale'); return reply(409); }
        }
        onChange('applied');
        return reply(200);
      }
      if (action === 'failed' && delivery && delivery === ticket) {
        delivery = undefined;
        onChange('failed');
        return reply(200);
      }
      const item = queue.peek();
      if (action === 'peek') {
        if (!item) return reply(200,{pending:false});
        const { stats, warnings, batches } = item.compiled;
        return reply(200,{pending:true,ticket:item.ticket,stats,warnings,batches,rev:item.plan.rev,
          ...(creative ? {summary:item.plan.summary ?? ''} : {})});
      }
      if (item && ticket !== item.ticket && continuous && projectCopy) return reply(409,{replaced:true});
      if (!item || ticket !== item.ticket || !['approve','discard'].includes(action)) return reply(409);
      let check;
      try { check = await queue.decide(ticket,action); }
      catch { onChange('stale'); return reply(409); }
      if ( closed ) return reply(410);
      if (!check) { onChange('discarded'); return reply(200); }
      if (check.compiled?.libraryImports?.length && typeof fixture.applyLibraryImports === 'function') {
        const live = await readProject();
        if (typeof live.input.audioAdapter?.fetchItemFile === 'function') {
          await fixture.applyLibraryImports(check.compiled.libraryImports, live.input.audioAdapter.fetchItemFile);
        }
      }
      if (check.compiled?.pageWrites?.length && typeof fixture.applyCodeWrites === 'function') {
        fixture.applyCodeWrites(check.compiled.pageWrites);
      }
      delivery = ticket;
      onChange('confirmed');
      return reply(200,{plan:check.compiled?.effectivePlan ?? check.plan});
    } catch {
      if (!res.headersSent) reply(409);
    }
  });
  await new Promise((ok,fail) => { server.once('error',fail);server.listen(0,'127.0.0.1',ok); });
  host = '127.0.0.1:' + server.address().port;
  const options = {origin, projectId, trailer:isTrailerFixture(fixture), creative, projectCopy, url:'http://' + host + '/editor', key};
  // Only the newly generated test Studio gets a pairing. No user installation,
  // shared plugin source, browser URL, diagnostic file or Git entry gets it.
  const paired = original + '\nstartReviewInbox(' + JSON.stringify(options) + ');\n';
  async function close() {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections();
    if (await readFile(entry,'utf8') === paired) await writeFile(entry,original,'utf8');
  }
  try { await writeFile(entry,paired,'utf8'); }
  catch (error) { await close(); throw error; }
  return { close, async submit(text) {
    if (closed || delivery) return {ok:false, errors:['当前无法接收新方案，请检查本机编辑器。']};
    const result = await queue.submit(text);
    if (result.status === 'pending_local_review') onChange('pending');
    return result;
  }};
}
