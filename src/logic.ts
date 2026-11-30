/**
 * 与 I/O 无关的纯函数集中放这里，方便单元测试。
 */
import type { AltApp } from './altstore.ts';
import type { RepoConfig } from './config.ts';
import type { RepoRef } from './github.ts';

export type { RepoRef };

export { parseRepoRef } from './github.ts';

const IPA_RE = /\.ipa$/i;

/**
 * 从一个 Release 的资产里挑出最适合自签安装的 IPA。
 * 规则：只要 .ipa（不要 .tipa），排除越狱/TrollStore/调试版，优先 unsigned。
 */
export function pickAssets(
  assets: { name: string; size: number; browser_download_url: string }[],
  cfg: Pick<RepoConfig, 'asset' | 'exclude'>,
) {
  const include = cfg.asset ? new RegExp(cfg.asset, 'i') : null;
  const exclude = cfg.exclude ? new RegExp(cfg.exclude, 'i') : null;

  const score = (name: string) => {
    let s = 0;
    if (/unsigned/i.test(name)) s += 1; // 自签工具最需要未签名包
    if (/jailbroken|trollstore|tipa|debug/i.test(name)) s -= 5;
    if (/\blite\b/i.test(name)) s -= 2; // iPadn 等提供 lite 版时优先完整版
    return s;
  };

  const scored = assets
    .filter((a) => IPA_RE.test(a.name))
    .filter((a) => (include ? include.test(a.name) : true))
    .filter((a) => (exclude ? !exclude.test(a.name) : true))
    .map((a) => ({ asset: a, score: score(a.name) }))
    .sort((x, y) => y.score - x.score);

  // 只要存在普通包，就不逆回越狱/TrollStore 专用包；
  // 只有在整个仓库都只提供越狱包时，才退而求其次。
  const normal = scored.filter((s) => s.score >= 0);
  const usable = normal.length ? normal : scored;
  return usable.map((s) => s.asset);
}

/**
 * 合并「包内版本号」与「tag 版本号」。
 *
 * 有些仓库 tag 比包内更精确（tag `v1.4.1.13`，而 CFBundleShortVersionString 仍是
 * `1.4.1`），只用包内值会让历史版本撞名、排序错乱；只取 tag 又会丢掉真实版本。
 * 规则：取小数段更多的那个，一样多时优先包内值。
 */
export function bestVersion(pkgVersion: string | undefined, tag: string): string {
  const fromTag = tagToVersion(tag);
  if (!pkgVersion) return fromTag;
  const parts = (v: string) => v.split('.').filter((x) => x !== '').length;
  if (parts(fromTag) > parts(pkgVersion)) return fromTag;
  return pkgVersion;
}

/**
 * 从 tag 里抠出 build 号：`v13.2-b34666` → `34666`，`v1.3.1-6` → `6`。
 * 很多仓库只在 tag 里放 build 号，包内的 CFBundleVersion 反而不干净。
 */
export function tagToBuild(tag: string): string | undefined {
  const m = tag.match(/(?:^|[^\d])(?:b|\+build\.?)(\d{2,})\b/i) ?? tag.match(/-(\d+)$/);
  return m?.[1];
}

/** 从 tag 名里抠出版本号，作为读不到 Info.plist 时的兜底。 */
export function tagToVersion(tag: string): string {
  const m = tag.match(/v?(\d+(?:\.\d+)*)/);
  return m?.[1] ?? tag.replace(/^v/i, '');
}

/** AltStore 的 minOSVersion 需要 x.y 形式，"17" 要补成 "17.0"。 */
export function normalizeMinOS(v: string | undefined | null): string | undefined {
  if (!v) return undefined;
  const m = String(v).match(/^(\d+)(?:\.(\d+))?/);
  if (!m) return undefined;
  return `${m[1]}.${m[2] ?? '0'}`;
}

export const truncate = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);

/** 生成一段人可读的构建摘要（写进 Actions 的 job summary）。 */
export function summarize(apps: AltApp[], header = '构建结果'): string {
  const rows = apps
    .map((a) => {
      const v = a.versions[0];
      const os = v?.minOSVersion ? `iOS ${v.minOSVersion}+` : '—';
      return `| ${a.name} | \`${a.bundleIdentifier}\` | ${v?.version ?? '—'} | ${os} | ${a.versions.length} |`;
    })
    .join('\n');
  return [
    `### ${header}`,
    '',
    `共 **${apps.length}** 个应用、**${apps.reduce((n, a) => n + a.versions.length, 0)}** 个版本`,
    '',
    '| 应用 | Bundle ID | 最新版 | 最低系统 | 版本数 |',
    '| --- | --- | --- | --- | --- |',
    rows,
  ].join('\n');
}
