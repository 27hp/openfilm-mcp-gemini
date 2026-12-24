#!/usr/bin/env node
/** Local stdio MCP bridge. Source projects are copied into a workbench session. */
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { prepareProjectCopy } from '../src/project-copy.mjs';
import { callProjectTool } from '../src/mcp-project.mjs';
import { prepareAutoApplyProject, createAutoApplier } from '../src/auto-apply.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
if (process.argv[2] !== 'mcp') throw Error('Usage: node scripts/ofc.mjs mcp --project <OpenFilm project directory>.');
const planSchema = {
  type: 'object',
  properties: { plan: { type: 'string', description: 'The openfilm_plan:1 JSON string returned by get_project_summary and get_timeline.' } },
  required: ['plan'], additionalProperties: false,
};
const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
const readTools = [
  { name: 'get_project_summary', description: 'Read the bound OpenFilm project, assets, editing operations, and preview availability.' },
  { name: 'get_timeline', description: 'Read the bound project timeline and current revision.' },
  { name: 'validate_plan', description: 'Validate an openfilm_plan:1 string against the current project revision.' },
].map(({ name, description }) => ({
  name, description, inputSchema: name === 'validate_plan' ? planSchema : emptySchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));
const submitTool = {
  name: 'submit_plan', description: 'Submit the same plan string that passed validation. Apply it to the isolated workbench copy and push it to OpenFilm Desktop when available.',
  inputSchema: planSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });
const source = (() => { const args = process.argv.slice(2); const i = args.indexOf('--project'); return i >= 0 ? args[i + 1] : process.env.OPENFILM_PROJECT_DIR; })();
if (!source) throw Error('Provide --project <OpenFilm project directory>.');

const copy = prepareProjectCopy(source);
const copyId = basename(copy.paths.data);
const prepared = await prepareAutoApplyProject(copyId);
const applier = createAutoApplier({ fixture: prepared.fixture, readProject: prepared.readProject });
let validatedPlan;
const tools = [...readTools, submitTool];
const close = async () => applier.close();
process.once('SIGINT', () => void close().finally(() => process.exit(0)));
process.once('SIGTERM', () => void close().finally(() => process.exit(0)));

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let message;
  try { message = JSON.parse(line); } catch { fail(null, -32700, 'Invalid JSON'); continue; }
  if (message.method === 'notifications/initialized') continue;
  if (message.method === 'initialize') {
    reply(message.id, {
      protocolVersion: versions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'openfilm-workbench-stdio', version: '0.3.3' },
      instructions: 'Read get_project_summary and get_timeline first. Pass validate_plan a JSON string containing openfilm_plan:1, the current project, rev, summary and ops. Fix validation errors before submitting the same plan once.',
    });
    continue;
  }
  if (message.method === 'ping') { reply(message.id, {}); continue; }
  if (message.method === 'tools/list') { reply(message.id, { tools }); continue; }
  if (message.method !== 'tools/call') { fail(message.id, -32601, 'Method not found'); continue; }
  const tool = tools.find(item => item.name === message.params?.name);
  if (!tool) { fail(message.id, -32602, 'Unknown tool'); continue; }
  const args = message.params?.arguments ?? {};
  try {
    let result;
    if (tool === submitTool) {
      result = validatedPlan === args.plan
        ? await applier.submit(args.plan)
        : { ok: false, errors: ['请先调用 validate_plan 预检当前方案，通过后原样提交。'] };
    } else {
      result = await callProjectTool(prepared.readProject, tool.name, args);
      if (tool.name === 'validate_plan') validatedPlan = result.ok ? args.plan : undefined;
    }
    reply(message.id, { content: [{ type: 'text', text: JSON.stringify(result) }], ...(result?.ok === false ? { isError: true } : {}) });
  } catch {
    // Native filesystem and probe exceptions may include private source paths.
    reply(message.id, { isError: true, content: [{ type: 'text', text: '无法读取或更新绑定工程，请在本机核对素材和工程状态。' }] });
  }
}
await close();
