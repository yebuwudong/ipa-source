/**
 * 让 `node src/cli.ts` 直接跑 TypeScript，零构建步骤。
 *
 * 官方 Node 22.6+ / 24 原生支持 type stripping；但部分发行版（如 Debian
 * 打包的 node）在编译时关掉了该特性，会抛 ERR_NO_TYPESCRIPT。
 * 这里注册一个模块钩子：优先用原生能力，不可用时退回独立发布的 amaro。
 * 只擦除类型、不做类型检查——类型检查交给 `npm run typecheck`。
 */
import { registerHooks } from 'node:module';

let strip;
try {
  const mod = await import('node:module');
  const out = mod.stripTypeScriptTypes('const a: number = 1');
  if (out) strip = (src) => mod.stripTypeScriptTypes(src, { mode: 'strip' });
} catch {
  // 发行版阉割了原生 TS 支持，用 npm 版 amaro
}

if (!strip) {
  const amaro = await import('amaro');
  strip = (src) => amaro.transformSync(src, { mode: 'strip-only', sourceMap: false }).code;
}

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.ts') && !url.endsWith('.mts')) {
      return nextLoad(url, context);
    }
    const result = nextLoad(url, { ...context, format: 'module' });
    if (result.format !== 'module' || result.source == null) return result;
    const source =
      typeof result.source === 'string'
        ? result.source
        : Buffer.from(result.source).toString('utf8');
    return { format: 'module', source: strip(source), shortCircuit: true };
  },
});
