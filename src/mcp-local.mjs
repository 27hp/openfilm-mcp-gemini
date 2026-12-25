import { handleCors } from './mcp-cors.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { t } from './i18n/index.mjs';
import { resolveLocale } from './i18n/node.mjs';
import { bindSyntheticProject, callProjectTool } from './mcp-project.mjs';
import { startLocalReview } from './mcp-review.mjs';
import { mcpOAuthFromEnv, mcpReviewScope, projectReviewScope, projectEndpoint, sessionWindowMs } from './mcp-oauth.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const planInput = { type: 'object', properties: { plan: { type: 'string', description: '序列化 JSON 字符串，包含 openfilm_plan:1、project、rev、summary、ops。操作格式见 get_project_summary 返回的 opExamples。' } },
  required: ['plan'], additionalProperties: false };
const visualInput = {
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['timeline', 'assets'], description: 'timeline 查看当前合成成片拼图（默认）；assets 查看视频素材 3x2 抽帧雪碧图。' },
    asset: { type: 'string', description: '仅 mode 为 assets 时可选：指定单个视频素材 id。' },
    frames: { type: 'integer', minimum: 1, maximum: 24, description: '仅 mode 为 timeline 时可选：采样帧数（1~24，默认 12）。' },
  },
  additionalProperties: false,
};
const readTools = [
  ['get_project_summary', '先读取已绑定的 OpenFilm 工程、素材、当前时间线 tracks、剪辑操作格式和可选的抽帧预览。仅在实际收到图像时描述画面。'],
  ['get_timeline', '单独刷新读取已绑定的工程主时间线及其当前版本。'],
  ['validate_plan', '读取摘要或时间线后，试运行当前版本的 openfilm_plan。按 errors 自行修正并重新预检，直到 ok 为 true。'],
  ['get_visual_preview', '按需获取只读视觉预览图（供 Claude Code、Cursor、Codex 等支持 MCP 图像块的本地客户端使用；网页版 Gemini 可能剥离 MCP 图像块，若未收到图像内容请以用户手动上传的关键帧或成片拼图为准）。mode="timeline"（默认）渲染当前合成成片拼图；mode="assets" 生成视频素材抽帧雪碧图。'],
].map(([name, description]) => ({
  name, description, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: name === 'validate_plan' ? planInput
    : name === 'get_visual_preview' ? visualInput
    : { type: 'object', properties: {}, additionalProperties: false },
}));
const submitTool = {
  name: 'submit_plan', description: '剪辑请求预检成功后，原样提交同一 plan 一次。仅预检的请求请勿提交。pending_local_review 表示等待用户在本机确认，尚未应用。',
  inputSchema: planInput, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export function replyProjectGatewayReady(res, req) {
  const locale = resolveLocale({ acceptLanguage: req?.headers?.['accept-language'] });
  return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><title>${t('gateway.title', {}, locale)}</title>` +
    `<main><h1>${t('gateway.heading', {}, locale)}</h1><p>${t('gateway.ready', {}, locale)}</p></main></html>`);
}

export async function startLocalMcp(readProject, { submitPlan, submitReview, onValidated, previewImages = [], oauth, publicCatalog = false, persistent = false, autoApply = false, ttlMs = sessionWindowMs, record = () => {} } = {}) {
  if (publicCatalog && (!oauth || submitPlan)) throw new Error('Only the OAuth fixture can publish tool descriptions.');
  if (oauth && submitPlan) throw new Error('OAuth 联调端点只提供三个只读工具。');
  if (oauth?.scope===projectReviewScope && !submitReview) throw Error('工程副本需要本机待审。');
  if (submitReview !== undefined && (typeof submitReview !== 'function' || ![mcpReviewScope,projectReviewScope].includes(oauth?.scope))) {
    throw new Error('OAuth 待审提交需要专用权限和待审回调。');
  }
  if (oauth) {
    if (persistent ? !submitReview || ttlMs !== Infinity : !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > sessionWindowMs) throw new Error('OAuth 联调期限无效。');
    await oauth.verifyProvider();
  }
  if (previewImages.length && oauth?.scope !== projectReviewScope) throw Error('预览仅限本次工程授权。');
  const submit = submitReview ?? submitPlan;
  const reviewTool = autoApply
    ? {
      ...submitTool,
      description: '剪辑请求预检成功后，原样提交同一 plan 一次。仅预检的请求请勿提交。applied 表示已自动应用到工程并同步直推本机 OpenFilm 桌面版，同时直接返回最新 rev、trackCount、clipCount 与 duration。用户继续提出修改时，可直接用返回的最新 rev（或调用 get_timeline 刷新）预检并提交下一轮方案。',
    }
    : persistent && oauth?.scope === projectReviewScope
      ? {...submitTool, description:submitTool.description + '用户修改要求时，重新读取工程和时间线，预检并提交完整新方案。同一版本的新提交会替换尚未确认的待审方案。'}
      : submitTool;
  const tools = submit ? [...readTools, reviewTool] : readTools;
  const endpoint = oauth ? (oauth.scope===projectReviewScope ? projectEndpoint : '/mcp') : `/mcp/${randomBytes(24).toString('hex')}`;
  let deadline = Infinity;
  let host;
  const server = createServer({ requestTimeout: 35_000, headersTimeout: 5_000 }, async (req, res) => {
    const end = (status) => res.writeHead(status).end();
    if (req.headers.host !== host) return end(403);
    if (handleCors(req,res)) return;
    if (Date.now() >= deadline) return end(410);
    if (oauth && [oauth.discoveryPath, oauth.discoveryPath + endpoint].includes(req.url)) {
      if (req.method !== 'GET') { res.setHeader('allow', 'GET'); return end(405); }
      return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(oauth.metadata));
    }
    if (endpoint === projectEndpoint && req.method === 'GET' && req.url === '/') return replyProjectGatewayReady(res, req);
    if (req.url !== endpoint) {
      if (req.url === '/') return res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Use /project/mcp as the MCP Server URL.');
      return end(404);
    }
    res.setHeader('cache-control', 'no-store');
    // Only the fixed, data-free handshake can be requested before sign-in.
    // Reject bad/revoked credentials even when the method is public.
    const catalogOnly = publicCatalog && !req.headers.authorization && req.method === 'POST';
    const challenge = async () => {
      const access = await oauth.authorize(req.headers.authorization).catch(() => ({ status: 503 }));
      if (res.destroyed) return;
      if (Date.now() >= deadline) return end(410);
      if (access.status !== 200) {
        if (access.challenge) res.setHeader('www-authenticate', access.challenge);
        return end(access.status);
      }
      return true;
    };
    if (oauth && !catalogOnly && await challenge() !== true) return;
    const version = req.headers['mcp-protocol-version'];
    if (version && !versions.includes(version)) return end(400);
    if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return end(405); }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return end(415);
    const reply = (id, body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
    const fail = (id, code, message, status) => reply(id, { error: { code, message } }, status);
    const chunks = [];
    let bytes = 0;
    let msg;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) { res.setHeader('connection', 'close'); return res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' }).end('MCP request exceeds the 1 MB limit.'); }
        chunks.push(chunk);
      }
      msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return fail(null, -32700, 'Invalid JSON', 400); }
    if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(null, -32600, 'Invalid Request', 400);
    if (catalogOnly && !['initialize', 'notifications/initialized', 'ping', 'tools/list'].includes(msg.method)) {
      if (msg.method === 'tools/call') record({ at: new Date().toISOString(), method: 'tools/call', outcome: 'authorization_required' });
      await challenge();
      return;
    }
    if (!Object.hasOwn(msg, 'id')) return end(msg.method.startsWith('notifications/') ? 202 : 400);
    if (!['string', 'number'].includes(typeof msg.id)) return fail(null, -32600, 'Invalid Request', 400);
    const { id, params = {}, method } = msg;
    const audit = (outcome, tool) => {
      if (oauth) record({ at: new Date().toISOString(), method, ...(tool && { tool }), outcome });
    };
    if (method === 'initialize' || method === 'tools/list') audit(catalogOnly ? 'catalog_only' : 'ok');
    if (method === 'initialize') return reply(id, { result: {
      protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'OpenFilmCut', version: '0.4.0' },
      instructions: 'Read get_project_summary first (it includes tracks and capabilities; call get_timeline only when refreshing later). Call get_visual_preview on demand for rendered timeline or asset contact sheets in MCP image-capable local clients (such as Claude Code, Cursor, or Codex; 网页版 Gemini 可能剥离 MCP 图像块，若未收到图像内容请以用户手动上传的关键帧或成片拼图为准). Pass validate_plan a plan string containing JSON with openfilm_plan:1, current project, rev, summary and ops. Fix validation errors before continuing. ' +
        (submit && !catalogOnly
          ? (autoApply
            ? 'Call submit_plan with the same validated plan once. applied means the plan was automatically applied and pushed to OpenFilm Desktop, returning the updated rev directly.'
            : 'Call submit_plan with the same validated plan once for local review. Only the local editor can apply it.')
          : 'No changes are applied.'),
    } });
    if (method === 'ping') return reply(id, { result: {} });
    if (method === 'tools/list') return reply(id, { result: { tools: catalogOnly ? readTools : tools } });
    if (method !== 'tools/call') return fail(id, -32601, 'Method not found');
    const tool = tools.find((entry) => entry.name === params?.name);
    if (!tool) return fail(id, -32602, 'Unknown tool');
    const args = params.arguments ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) return fail(id, -32602, 'Invalid tool arguments');
    const keys = Object.keys(args);
    if (tool.inputSchema === planInput) {
      if (keys.length !== 1 || typeof args.plan !== 'string') return fail(id, -32602, 'Invalid tool arguments');
    } else if (tool.inputSchema === visualInput) {
      const allowedKeys = new Set(['mode', 'asset', 'frames']);
      if (keys.some((k) => !allowedKeys.has(k))) return fail(id, -32602, 'Invalid tool arguments');
      if (args.mode !== undefined && !['timeline', 'assets'].includes(args.mode)) return fail(id, -32602, 'Invalid tool arguments');
      if (args.asset !== undefined && typeof args.asset !== 'string') return fail(id, -32602, 'Invalid tool arguments');
      if (args.frames !== undefined && (!Number.isInteger(args.frames) || args.frames < 1 || args.frames > 24)) return fail(id, -32602, 'Invalid tool arguments');
    } else if (keys.length !== 0) {
      return fail(id, -32602, 'Invalid tool arguments');
    }
    if (Date.now() >= deadline) return end(410);
    try {
      const rawData = tool === reviewTool ? await submit(args.plan) : await callProjectTool(readProject, tool.name, args);
      if (res.destroyed) return;
      if (Date.now() >= deadline) return end(410);
      if (tool.name === 'validate_plan') onValidated?.(args.plan, rawData);
      audit(rawData.ok === false ? 'rejected' : 'ok', tool.name);
      const data = { ...rawData };
      const toolImages = Array.isArray(data._images) ? data._images : [];
      delete data._images;
      const summaryImages = tool.name === 'get_project_summary' ? previewImages : [];
      if (summaryImages.length) {
        data.preview = summaryImages.map(({ asset, seconds }, index) => ({
          image: index + 1,
          asset,
          grid: '3x2',
          readingOrder: 'row-major',
          timestamps: seconds,
          leftToRightSeconds: seconds,
        }));
      }
      const images = [
        ...toolImages.map((img) => ({ mimeType: img.mimeType || 'image/jpeg', data: img.data })),
        ...summaryImages.map((img) => ({ mimeType: 'image/jpeg', data: img.data })),
      ];
      const content = [{ type: 'text', text: JSON.stringify(data) }];
      for (const image of images) content.push({ type: 'image', mimeType: image.mimeType, data: image.data });
      return reply(id, { result: {
        content,
        ...(images.length === 0 ? { structuredContent: data } : {}),
        ...(data.ok === false ? { isError: true } : {}),
      } });
    } catch (error) {
      if (res.destroyed) return;
      audit('error', tool.name);
      const copyChanged = typeof error?.message === 'string'
        && /^副本(?:包含未选中的额外文件|内容发生变化|文件类型发生变化|素材清单发生变化)/.test(error.message);
      const text = copyChanged
        ? '当前工程副本检测到未登记的本地文件变动。请在本机工作台点击「切换工程」重新打开一次该工程以同步完整文件清单。'
        : '无法读取绑定工程。请确认隔离 Studio 与工程身份、项目文件格式及本地素材后重新绑定。';
      return reply(id, { result: { isError: true, content: [{ type: 'text', text }] } });
    }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  host = `127.0.0.1:${server.address().port}`;
  if (oauth && !persistent) {
    deadline = Date.now() + ttlMs;
    const timer = setTimeout(() => {
      server.close();
      server.closeAllConnections();
    }, ttlMs);
    server.once('close', () => clearTimeout(timer));
  }
  return { server, url: `http://${host}${endpoint}`, ...(oauth && { expiresAt: persistent ? null : new Date(deadline).toISOString() }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let review;
  try {
    const [flag, folder, ...rest] = process.argv.slice(2);
    if (flag !== '--project' || !folder || rest.length > 1 || (rest.length && !['--review', '--oauth'].includes(rest[0]))) {
      throw new Error('用法：node src/mcp-local.mjs --project <隔离测试工程目录> [--review | --oauth]');
    }
    const oauth = rest[0] === '--oauth' ? mcpOAuthFromEnv() : undefined;
    const readProject = await bindSyntheticProject(folder);
    if (rest[0] === '--review') review = await startLocalReview(readProject);
    const { url, expiresAt } = await startLocalMcp(readProject, {
      submitPlan: review?.submit, oauth, record: (event) => console.log(JSON.stringify(event)),
    });
    console.log(`本地 MCP  ${url}${review ? '\n本机待审页  ' + review.url : '（只读）'}\n按 Ctrl+C 关闭。`);
    if (expiresAt) console.log(`OAuth 回环入口将在 ${expiresAt} 自动关闭。`);
  } catch (error) {
    review?.server.close();
    console.error(error.message);
    process.exitCode = 1;
  }
}
