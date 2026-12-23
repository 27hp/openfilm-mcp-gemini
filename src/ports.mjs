// @ts-check
/**
 * Port choice for the workbench's Studio. OpenFilm Studio listens on three consecutive ports (port: editor,
 * port+1: film pages, port+2: plugin pages), so a usable choice is a block of three free ports. A taken port is
 * never "freed": the workbench simply picks another block; only Studio's own advertised run.json is ever used.
 */
import { createServer } from 'node:net';

/** Whether `port` can be bound on 127.0.0.1 right now. */
export function portFree(port, host = '127.0.0.1') {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

/** Whether `port`, `port+1` and `port+2` are all free. */
export async function blockFree(port, host = '127.0.0.1') {
  if (!Number.isInteger(port) || port < 1 || port > 65533) return false;
  for (let i = 0; i < 3; i++) if (!(await portFree(port + i, host))) return false;
  return true;
}

/**
 * Preferred fixed port first (keeps the editor's localStorage / undo record on one origin), then a scan of
 * 5100–5180; 0 lets OpenFilm pick an ephemeral port itself (its run.json still says where it listens).
 */
export async function choosePort({ preferred = 4797, override, host = '127.0.0.1' } = {}) {
  const forced = Number(override);
  if (Number.isInteger(forced) && forced >= 0 && forced <= 65533) return forced;
  if (await blockFree(preferred, host)) return preferred;
  for (let p = 5100; p <= 5180; p++) if (await blockFree(p, host)) return p;
  return 0;
}
