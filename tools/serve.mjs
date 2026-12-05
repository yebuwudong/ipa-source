import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

/**
 * 本地预览 dist/ 里的网页。零依赖，等价于 python3 -m http.server，
 * 只是为了不让人必须装 Python。
 */
const ROOT = 'dist';
const PORT = Number(process.env.PORT ?? 8899);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
  } catch {
    /* 非法编码按根路径处理 */
  }
  if (pathname.endsWith('/')) pathname += 'index.html';

  // 目录穿越防护
  const file = join(ROOT, normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
}).listen(PORT, () => {
  console.log(`网页预览： http://127.0.0.1:${PORT}/`);
  console.log(`软件源：   http://127.0.0.1:${PORT}/source.json`);
});
