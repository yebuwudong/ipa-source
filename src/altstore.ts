/** AltStore / SideStore source v2 数据模型。 https://faq.altstore.io/developers/make-a-source */

export interface AltVersion {
  version: string;
  buildVersion?: string;
  date: string;
  downloadURL: string;
  size: number;
  minOSVersion?: string;
  localizedDescription?: string;
}

export interface AltApp {
  name: string;
  bundleIdentifier: string;
  developerName: string;
  subtitle?: string;
  localizedDescription?: string;
  iconURL?: string;
  tintColor?: string;
  category?: string;
  versions: AltVersion[];
  /** 我们自己加的溯源字段，AltStore 会忽略未知键 */
  sourceRepo?: string;
}

export interface AltSource {
  name: string;
  identifier: string;
  subtitle?: string;
  description?: string;
  iconURL?: string;
  headerURL?: string;
  website?: string;
  tintColor?: string;
  featuredApps?: string[];
  apps: AltApp[];
  news?: unknown[];
}

/** 版本排序：先比语义版本，再比 build。 */
export function compareVersions(a: AltVersion, b: AltVersion): number {
  const pa = parseSemver(a.version);
  const pb = parseSemver(b.version);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d !== 0) return d;
  }
  return Number(b.buildVersion ?? 0) - Number(a.buildVersion ?? 0);
}

function parseSemver(v: string): number[] {
  return v
    .replace(/^[vV]/, '')
    .split(/[.\-+]/)
    .map((p) => Number.parseInt(p, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));
}

/** 合并同一 bundleId 的多条记录（同仓库历史版本 / 多仓库同款应用）。 */
export function mergeApp(a: AltApp, b: AltApp): AltApp {
  const seen = new Set<string>();
  const versions = [...a.versions, ...b.versions]
    .sort(compareVersions)
    .filter((v) => {
      const k = `${v.version}@${v.buildVersion ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return { ...a, ...(b.name ? { name: b.name } : {}), versions };
}
