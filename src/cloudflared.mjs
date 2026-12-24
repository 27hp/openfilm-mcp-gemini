import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { WORKBENCH_ROOT, assertInsideWorkbench } from './config.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
const exe = join(temp, 'cloudflared-2026.12.2.exe');
const sha256 = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264';

export function verifiedCloudflared(path = exe) {
  if (!isAbsolute(path)) throw Error('请使用 cloudflared 可执行文件的绝对路径。');
  const file = assertInsideWorkbench({data:temp},path,'临时 cloudflared');
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha256)
    throw Error('未找到已校验的 cloudflared 2026.12.2，已阻止启动。');
  return file;
}
