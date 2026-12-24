// Run the actual CLI without a tunnel or access to the user's settings. Only
// the owner Studio lookup and the external ngrok process are substituted.
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { WORKBENCH_ROOT } from '../src/config.mjs';

const dir = process.env.LOCALAPPDATA;
if (!dir?.startsWith(join(WORKBENCH_ROOT,'tests','.tmp','lifetime-')) || !process.send) throw Error('test only');
// Advance only the disposable worker's clock. Never change system time.
const now = Date.now;
process.on('message', msg => {
  if (msg?.type === 'advance119min') {
    Date.now = () => now() + 119*60_000;
    process.send({type:'advanced'});
  }
});
const studio = new URL('../src/studio.mjs',import.meta.url).href;
const config = new URL('../src/config.mjs',import.meta.url).href;
const replace = new Map([
  ['./studio.mjs', `
    import {inspectStudio as inspect} from '${studio}';
    import {dataPaths} from '${config}';
    export const inspectStudio=paths=>inspect(process.argv.includes('--copy')?paths:dataPaths(process.env.LOCALAPPDATA));
  `],
  ['./ngrok.mjs', `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    export function startNgrok(url,configPath) {
      writeFileSync(configPath,'test',{flag:'wx'});
      const child = spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true});
      process.send({type:'loopback',url,tunnelPid:child.pid});
      process.on('message',msg=>{ if(msg?.type==='dropTestTunnel') child.kill(); });
      return child;
    }
    export const waitForNgrok=async ()=>'https://example.test';
    export const redirectCache=(_,registration)=>({
      read:()=>registration==='project'?
        (process.env.MISSING_PROJECT==='1'?null:'https://oauth-redirect-test.googleusercontent.com/r/project-test'):
        'https://oauth-redirect-test.googleusercontent.com/r/local-test',
      save:(_origin,uri)=>{
        if(registration!=='project'||!uri.endsWith('/assistant-test')) throw Error('wrong cache');
        process.send({type:'savedProjectRedirect'});
      }
    });
  `],
]);
registerHooks({
  resolve(specifier,context,next) {
    if (context.parentURL?.endsWith('/src/mcp-oidc-cli.mjs') && replace.has(specifier))
      return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(replace.get(specifier))};
    return next(specifier,context);
  },
});
await import('../src/mcp-oidc-cli.mjs');
