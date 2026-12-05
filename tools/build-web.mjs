import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * 把 web/ 目录组装进 dist/。
 * 网页是纯静态的，本地 `npm run serve` 起个服务器就能用；
 * 想公开访问可以放到任意静态托管（Cloudflare Pages / Vercel / 自己的服务器）。
 *
 * 注意：不再依赖 GitHub Pages。软件源本身走 raw 地址，和网页是否托管无关。
 */
const WEB = 'web';
const DIST = 'dist';

const files = ['index.html', 'app.js', 'lib.js', 'repo.json'];

for (const f of files) {
  await writeFile(join(DIST, f), await readFile(join(WEB, f)));
}

console.log(`✅ 已输出网页 ${files.length} 个文件到 ${DIST}/`);
