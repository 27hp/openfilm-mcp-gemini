import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { stable } from '../plugin/web-ai-bridge/core/media.mjs';
import { previewPlan } from './mcp-project.mjs';

const fingerprint = (value) => createHash('sha256').update(stable(value)).digest('hex');
const planFingerprint = ({ project, rev, ops }) => fingerprint({ project, rev, ops });
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function createReviewQueue(readProject, { replacePending = false } = {}) {
  const prepared = new Set();
  let pending;
  let confirming = false;


  async function submit(planText) {
    const previous = pending;
    if (confirming) return { ok:false, errors:['本机正在确认方案，请稍后重读时间线。'] };
    const { plan, compiled, result } = previewPlan(await readProject(), planText);
    if (!result.ok) return result;
    const id = planFingerprint(plan);
    if (prepared.has(id)) return { ...result, fingerprint: id, status: 'already_prepared' };
    if (pending?.fingerprint === id) return { ...result, fingerprint: id, status: 'pending_local_review' };
    if (confirming || previous !== pending) return { ok:false, errors:['本机待审状态已变化，请重读时间线并预检。'] };
    if (pending && (!replacePending || pending.plan.rev !== plan.rev || pending.plan.project !== plan.project))
      return { ok: false, errors: ['本机已有待确认方案。'] };
    pending = {
      plan, compiled, fingerprint: id, effect: fingerprint(compiled.batches),
      ticket: randomBytes(24).toString('hex'),
    };
    return { ...result, fingerprint: id, status: 'pending_local_review', ...(previous && {replacedPending:true}) };
  }

  async function decide(ticket, action) {
    if (!['approve', 'discard'].includes(action)) throw new Error('invalid');
    const review = pending;
    if (!review || ticket !== review.ticket) throw new Error('expired');
    pending = undefined;
    if (action === 'discard') return null;
    confirming = true;
    try {
      const check = previewPlan(await readProject(), JSON.stringify(review.plan));
      if (!check.result.ok || planFingerprint(check.plan) !== review.fingerprint || fingerprint(check.compiled.batches) !== review.effect)
        throw new Error('stale');
      prepared.add(review.fingerprint);
      return check;
    } finally { confirming = false; }
  }
  return { submit, decide, peek: () => pending };
}

export async function startLocalReview(readProject) {
  const path = '/review/' + randomBytes(24).toString('hex');
  const queue = createReviewQueue(readProject);
  let origin, host;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    const end = (status) => res.writeHead(status).end();
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return end(403);
    if (req.url !== path) return end(404);
    const render = (status, body) => res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    }).end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>OpenFilm 方案确认</title>
    <style>body{font:16px/1.6 system-ui,sans-serif;margin:48px auto;padding:0 20px;max-width:760px;color:#15272b}
    pre,textarea{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f6f6;padding:12px;border:1px solid #c5d2d2}
    textarea{width:100%;box-sizing:border-box}button{font:inherit;margin:12px 12px 0 0;padding:6px 16px;cursor:pointer}
    button[value=approve]{background:#076c6a;color:white;border:1px solid #076c6a;border-radius:4px}</style>
    <main><h1>OpenFilm 方案确认</h1>${body}</main></html>`);
    const back = '<p><a href="' + path + '">查看待确认方案</a></p>';
    if (req.method === 'GET') {
      const pending = queue.peek();
      if (!pending) return render(200, '<p>当前没有待确认方案。</p>' + back);
      const { plan, compiled, fingerprint: id, ticket } = pending;
      const stats = compiled.stats;
      return render(200, `<p>工程 ${escapeHtml(plan.project)} · 版本 ${escapeHtml(plan.rev)}</p>
        ${plan.summary ? '<p>AI 说明 ' + escapeHtml(plan.summary) + '</p>' : ''}
        <p>新增 ${stats.inserted.length} 段，删除 ${stats.removed.length} 段，修改 ${stats.changed.length} 段。轨道 ${stats.tracksBefore} → ${stats.tracksAfter}，成片约 ${stats.duration} 秒。</p>
        <p>方案指纹 <code>${id.slice(0, 12)}</code></p>
        ${compiled.warnings.length ? '<pre>' + escapeHtml(compiled.warnings.join('\n')) + '</pre>' : ''}
        <details><summary>查看操作明细</summary><pre>${escapeHtml(JSON.stringify(compiled.batches, null, 2))}</pre></details>
        <form method="post"><input type="hidden" name="ticket" value="${ticket}">
        <button name="action" value="approve">确认并准备交接</button><button name="action" value="discard">丢弃方案</button></form>`);
    }
    if (req.method !== 'POST') return end(405);
    if (req.headers.origin !== origin) return end(403);
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') return end(415);
    let body = '';
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 1024) { res.setHeader('connection', 'close'); return end(413); }
      }
    } catch { return end(400); }
    const form = new URLSearchParams(body);
    const action = form.get('action');
    const review = queue.peek();
    if (action !== 'approve' && action !== 'discard') return end(400);
    if (!review || form.get('ticket') !== review.ticket) return render(409, '<p>这份确认已失效。</p>' + back);
    try {
      const check = await queue.decide(review.ticket, action);
      if (!check) return render(200, '<p>方案已丢弃。</p>' + back);
      return render(200, `<p>已确认。复制下面的方案，在隔离工作台使用「应用 AI 剪辑方案」。</p>
        <textarea rows="12" readonly aria-label="已确认的剪辑方案">${escapeHtml(JSON.stringify(check.plan, null, 2))}</textarea>` + back);
    } catch {
      return render(409, '<p>工程版本或操作结果已变化。请重新读取并生成方案。</p>' + back);
    }
  });
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ok);
  });
  host = '127.0.0.1:' + server.address().port;
  origin = 'http://' + host;
  return { server, url: origin + path, submit: queue.submit };
}
