import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * 把 web/ 目录组装进 dist/，这样 GitHub Pages 同时提供：
 *   /            添加仓库的网页
 *   /source.json 软件源本体
 * 一份部署，两个地址都能用。
 */
const WEB = 'web';
const DIST = 'dist';

const files = ['index.html', 'app.js', 'lib.js', 'repo.json'];

for (const f of files) {
  await writeFile(join(DIST, f), await readFile(join(WEB, f)));
}

console.log(`✅ 已输出网页 ${files.length} 个文件到 ${DIST}/`);
