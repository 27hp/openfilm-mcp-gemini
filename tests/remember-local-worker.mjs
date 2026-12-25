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
    export const inspectStudio=paths=>inspect((process.argv.includes('--copy')||process.argv.includes('--project-dir'))?paths:dataPaths(process.env.LOCALAPPDATA));
  `],
  ['./ngrok.mjs', `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    let attempts = 0;
    export function startNgrok(url,configPath) {
      writeFileSync(configPath,'test',{flag:'wx'});
      const child = spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true});
      process.send({type:'loopback',url,tunnelPid:child.pid,configPath,at:Date.now()});
      process.on('message',msg=>{ if(msg?.type==='dropTestTunnel') child.kill(); });
      return child;
    }
    export const waitForNgrok=async ()=>{
      if (process.env.TEST_COLLISION && !attempts++) throw Error(process.env.TEST_COLLISION);
      return 'https://example.test';
    };
    export const redirectCache=(_,registration)=>({
      read:()=>registration==='project'?
        (process.env.MISSING_PROJECT==='1'?null:process.env.TEST_PROJECT_REDIRECT || 'https://oauth-redirect-test.googleusercontent.com/r/project-test'):
        'https://oauth-redirect-test.googleusercontent.com/r/local-test',
      save:(_origin,uri)=>{
        if(registration!=='project'||!uri.endsWith('/assistant-test')) throw Error('wrong cache');
        process.send({type:'savedProjectRedirect'});
      }
    });
  `],
]);
if (process.argv.includes('--cloudflared')) {
  replace.set('node:child_process', `
    import { spawn as start } from 'node:child_process';
    export function spawn(file,args,options) {
      const configPath=args[args.indexOf('--config')+1];
      const child=start(process.execPath,['-e','console.log("https://mock.trycloudflare.com");setInterval(()=>{},1000)'],options);
      process.send({type:'loopback',url:args.at(-1),tunnelPid:child.pid,configPath});
      process.on('message',msg=>{ if(msg?.type==='dropTestTunnel') child.kill(); });
      return child;
    }
  `);
}
registerHooks({
  resolve(specifier,context,next) {
    if (context.parentURL?.endsWith('/src/mcp-oidc-cli.mjs') && replace.has(specifier))
      return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(replace.get(specifier))};
    return next(specifier,context);
  },
});
await import('../src/mcp-oidc-cli.mjs');
