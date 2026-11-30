import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AltApp, AltSource, AltVersion } from './altstore.ts';
import { compareVersions, mergeApp } from './altstore.ts';
import type { Cache } from './cache.ts';
import type { RepoConfig, SourceConfig } from './config.ts';
import {
  createLimiter,
  fetchJson,
  getReleases,
  getRepo,
  GitHubError,
  parseRepoRef,
  sleep,
} from './github.ts';
import { readIpaIcon, readIpaInfo } from './ipa.ts';
import {
  bestVersion,
  normalizeMinOS,
  tagToBuild,
  pickAssets,
  summarize,
  tagToVersion,
  truncate,
} from './logic.ts';

export interface BuildOptions {
  config: SourceConfig;
  cache: Cache;
  outDir: string;
  /** 只重建这些（owner/repo 或 url），其余走缓存 */
  only?: string[];
  log: (msg: string) => void;
}

export interface BuildResult {
  source: AltSource;
  cache: Cache;
  /** bundleId -> 图标路径/URL */
  icons: Record<string, string>;
  warnings: string[];
}

export async function build(options: BuildOptions): Promise<BuildResult> {
  const { config, outDir, log } = options;
  const cache: Cache = { ...options.cache };
  const warnings: string[] = [];
  const icons: Record<string, string> = {};
  const limit = createLimiter(4);
  const only = options.only?.map((s) => s.toLowerCase());
  void only;

  const apps = new Map<string, AltApp>();
  const jobs = config.repos.filter(
    (raw) =>
      raw.enabled &&
      !(options.only?.length && !options.only.some((o) => raw.url.toLowerCase().includes(o))),
  );
  for (const raw of config.repos) {
    if (!raw.enabled) log(`⏸  ${raw.url} 已停用，跳过`);
  }

  // 仓库之间并发（每个仓库内部已经用 limit 限制连接数）
  await Promise.all(
    jobs.map(async (raw) => {
      const maxVersions = raw.maxVersions ?? config.defaults.maxVersions;
      const prereleases = raw.prereleases ?? config.defaults.prereleases;
      const probe = raw.probe ?? config.defaults.probe;
      if (!probe && !raw.bundleIdentifier) {
        warnings.push(`${raw.url}: 关闭了 probe 但没填 bundleIdentifier，已跳过`);
        log(`⚠️  ${raw.url} 缺少 bundleIdentifier，跳过`);
        return;
      }

      try {
        const isJson = /\.json(\?.*)?$/i.test(raw.url);
        const { apps: built, icon } = isJson
          ? { apps: await fromUpstreamSource(raw, log), icon: undefined }
          : await fromGitHubRepo(raw, {
              maxVersions,
              prereleases,
              probe,
              cache,
              limit,
              log,
              warnings,
              outDir,
            });

        for (const app of built) {
          const existing = apps.get(app.bundleIdentifier);
          apps.set(app.bundleIdentifier, existing ? mergeApp(existing, app) : app);
          if (icon && !app.iconURL?.startsWith('http') && !app.iconURL?.startsWith('data:')) {
            icons[app.bundleIdentifier] = icon;
          }
        }
        if (!built.length) {
          warnings.push(`${raw.url}: 没有找到可用的 IPA`);
          log(`⚠️  ${raw.url} 没有可用 IPA`);
        } else {
          log(`✅ ${built.map((a) => `${a.name} ${a.versions[0]?.version}`).join(', ')}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`${raw.url}: ${msg}`);
        log(`❌ ${raw.url} → ${msg}`);
      }
    }),
  );

  const featured = config.source.featured;
  const list = [...apps.values()].sort((a, b) => {
    const ia = featured.indexOf(a.bundleIdentifier);
    const ib = featured.indexOf(b.bundleIdentifier);
    if (ia !== ib) return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });

  const source: AltSource = {
    name: config.source.name,
    identifier: config.source.identifier,
    subtitle: config.source.subtitle,
    description: config.source.description,
    website: config.source.website,
    tintColor: config.source.tintColor,
    ...(config.source.iconURL ? { iconURL: config.source.iconURL } : {}),
    ...(config.source.headerURL ? { headerURL: config.source.headerURL } : {}),
    featuredApps: featured.filter((id) => apps.has(id)),
    apps: list.map((app) => ({
      ...app,
      iconURL: app.iconURL ?? icons[app.bundleIdentifier] ?? undefined,
    })),
  };

  // 图标URL 用绝对地址，方便任何客户端/镜像解析
  const base = process.env.SOURCE_BASE_URL?.replace(/\/$/, '');
  if (base) {
    for (const app of source.apps) {
      if (app.iconURL && !/^(https?:|data:)/.test(app.iconURL)) {
        app.iconURL = `${base}/${app.iconURL}`;
      }
    }
  }

  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'source.json'), `${JSON.stringify(source, null, 2)}\n`);
  await writeFile(join(outDir, 'meta.json'), `${JSON.stringify(summary(source), null, 2)}\n`);

  return { source, cache, icons, warnings };
}

export { summarize };

export function summary(source: AltSource) {
  return {
    generatedAt: new Date().toISOString(),
    name: source.name,
    identifier: source.identifier,
    appCount: source.apps.length,
    apps: source.apps.map((a) => ({
      name: a.name,
      bundleIdentifier: a.bundleIdentifier,
      version: a.versions[0]?.version,
      minOSVersion: a.versions[0]?.minOSVersion,
      versions: a.versions.length,
      repo: a.sourceRepo,
    })),
  };
}

interface RepoBuildCtx {
  maxVersions: number;
  prereleases: boolean;
  probe: boolean;
  cache: Cache;
  outDir: string;
  limit: <T>(fn: () => Promise<T>) => Promise<T>;
  log: (msg: string) => void;
  warnings: string[];
}

/** 直接把上游已经做好的 AltStore 源并入。 */
async function fromUpstreamSource(
  cfg: RepoConfig,
  log: (m: string) => void,
): Promise<AltApp[]> {
  const upstream = await fetchJson<AltSource>(cfg.url);
  const apps: AltApp[] = [];
  for (const app of upstream.apps ?? []) {
    if (!app.bundleIdentifier || !app.versions?.length) continue;
    apps.push({
      ...app,
      name: cfg.name ?? app.name,
      developerName: cfg.developer ?? app.developerName,
      subtitle: cfg.subtitle ?? app.subtitle,
      category: cfg.category ?? app.category,
      tintColor: cfg.tintColor ?? app.tintColor,
      versions: [...app.versions].sort(compareVersions),
      sourceRepo: cfg.url,
    });
    log(`   ↳ 并入上游源 ${app.name} (${app.versions.length} 个版本)`);
  }
  return apps;
}

export async function fromGitHubRepo(
  cfg: RepoConfig,
  ctx: RepoBuildCtx,
): Promise<{ apps: AltApp[]; icon?: string }> {
  const ref = parseRepoRef(cfg.url);
  if (!ref) throw new Error('无法从 url 解析出 owner/repo');

  const meta = await ctx.limit(() => getRepo(ref));
  const releases = await ctx.limit(() => getReleases(ref, 30));
  const usable = releases
    .filter((r) => !r.draft)
    .filter((r) => ctx.prereleases || !r.prerelease)
    .slice(0, ctx.maxVersions + 5);

  const versions: AltVersion[] = [];
  let icon: string | undefined;
  let ipaInfoName: string | undefined;
  let bundleIdentifier: string | undefined;

  for (const [index, release] of usable.entries()) {
    if (versions.length >= ctx.maxVersions) break;
    const asset = pickAssets(release.assets ?? [], cfg)[0];
    if (!asset) continue;

    const key = asset.browser_download_url;
    let info = ctx.cache[key];

    if (!info?.bundleIdentifier) {
      // 只有最新版（且首次启用时）才真正去读包内的 Info.plist：
      // 一个仓库一次连接即可拿到 Bundle ID / 图标 / 最低系统要求。
      if (!ctx.probe) {
        info = {
          bundleIdentifier: cfg.bundleIdentifier!,
          version: tagToVersion(release.tag_name),
          name: cfg.name,
        };
      } else {
        try {
          info = await withRetry(() => readIpaInfo(key));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.warnings.push(`${cfg.url} ${asset.name}: 读取 Info.plist 失败（${msg}）`);
          continue;
        }
      }
      ctx.cache[key] = info;
    }

    if (bundleIdentifier && bundleIdentifier !== info.bundleIdentifier) {
      ctx.warnings.push(
        `${cfg.url}: ${asset.name} 的 Bundle ID (${info.bundleIdentifier}) 与其他版本不一致，已跳过`,
      );
      continue;
    }
    bundleIdentifier ??= info.bundleIdentifier;
    ipaInfoName ??= info.name;

    // 包内版本号与 tag 取更精确的那个（见 bestVersion 注释）；
    // build 号优先包内的纯数字，其次从 tag 里抠（如 v13.2-b34666）
    const version = bestVersion(info.version, release.tag_name);
    const buildVersion = info.buildVersion ?? tagToBuild(release.tag_name);

    versions.push({
      version,
      ...(buildVersion ? { buildVersion } : {}),
      date: release.published_at.slice(0, 10),
      downloadURL: key,
      size: asset.size,
      ...(normalizeMinOS(info.minOSVersion) ? { minOSVersion: normalizeMinOS(info.minOSVersion)! } : {}),
      // 只有最新版保留完整更新日志，历史版本只留摘要，避免源文件膨胀
      ...(release.body
        ? { localizedDescription: truncate(release.body, index === 0 ? 2500 : 400) }
        : {}),
    });

    if (!icon && ctx.probe) {
      const cacheKey = `icon:${key}:${info.iconFileName ?? ''}`;
      const cachedIcon = ctx.cache[cacheKey]?.icon;
      if (cachedIcon) {
        icon = cachedIcon;
      } else {
        const drawn = await withRetry(() => readIpaIcon(key, info.iconFileName), 2).catch(
          () => undefined,
        );
        if (drawn) {
          const name = `${info.bundleIdentifier}.png`;
          await mkdir(join(ctx.outDir, 'icons'), { recursive: true });
          await writeFile(join(ctx.outDir, 'icons', name), drawn.bytes);
          // 相对源文件目录，便于换托管位置；SOURCE_BASE_URL 可改成绝对地址
          icon = `icons/${name}`;
          ctx.cache[cacheKey] = { ...info, icon };
        }
      }
      if (!icon) ctx.warnings.push(`${cfg.url}: 未能抽取图标，将使用占位图标`);
    }
  }

  if (!versions.length || !bundleIdentifier) return { apps: [] };

  versions.sort(compareVersions);

  return {
    icon,
    apps: [
      {
        name: cfg.name ?? ipaInfoName ?? meta.full_name.split('/')[1]!,
        bundleIdentifier,
        developerName: cfg.developer ?? meta.owner.login,
        subtitle: cfg.subtitle ?? meta.description ?? undefined,
        localizedDescription:
          cfg.description ??
          [meta.description, `上游仓库：${meta.full_name}（⭐ ${meta.stargazers_count}）`]
            .filter(Boolean)
            .join('\n\n'),
        ...(icon ? { iconURL: icon } : cfg.icon ? { iconURL: cfg.icon } : {}),
        tintColor: cfg.tintColor ?? '#0A84FF',
        category: cfg.category ?? 'Utilities',
        versions,
        sourceRepo: `https://github.com/${meta.full_name}`,
      },
    ],
  };
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (err instanceof GitHubError && err.status === 404) break;
      await sleep(500 * i);
    }
  }
  throw last;
}

export async function readConfig(path: string): Promise<SourceConfig> {
  const { parse } = await import('yaml');
  const { SourceConfig } = await import('./config.ts');
  const raw = parse(await readFile(path, 'utf8'));
  const parsed = SourceConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `sources.yaml 校验失败:\n${parsed.error.issues
        .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('\n')}`,
    );
  }
  return parsed.data;
}

export { dirname };
