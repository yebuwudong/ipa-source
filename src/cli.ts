#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { loadCache, saveCache } from './cache.ts';
import { build, readConfig, summary } from './build.ts';
import { getRepo, getReleases, parseRepoRef, GitHubError, type RepoRef } from './github.ts';
import { createLimiter } from './github.ts';

const USAGE = `用法: ipa-source <命令> [选项]

命令:
  build      读取 sources.yaml，生成 dist/source.json（默认命令）
  check      只校验配置与上游可访问性，不写文件
  add <url>  往 sources.yaml 追加一个仓库

选项:
  --config <path>   YAML 路径（默认 sources.yaml）
  --out <dir>       输出目录（默认 dist）
  --only <子串>     只重建匹配的仓库（可重复，逗号分隔亦可）
  --no-cache        忽略 .cache/ipa.json
  --json            以 JSON 打印结果（便于 CI）

环境变量:
  GITHUB_TOKEN      GitHub API 令牌，强烈建议设置以避免限流
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'sources.yaml' },
      out: { type: 'string', default: 'dist' },
      only: { type: 'string', multiple: true, default: [] },
      'no-cache': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const command = positionals[0] ?? 'build';
  const log = (msg: string) => process.stderr.write(`${msg}\n`);

  if (command === 'add') {
    const url = positionals[1];
    if (!url) throw new Error('add 需要一个仓库地址，例如: npm run add -- owner/repo');
    await addRepo(values.config, url, log);
    return;
  }

  if (command === 'check') {
    await check(values.config, log);
    return;
  }

  if (command !== 'build') throw new Error(`未知命令: ${command}\n\n${USAGE}`);

  const config = await readConfig(values.config);
  const cache = values['no-cache'] ? {} : await loadCache('.cache/ipa.json');

  log(`🔍 ${config.repos.length} 个仓库，开始构建…`);
  const only = values.only.flatMap((v) => v.split(',')).map((s) => s.trim()).filter(Boolean);
  const result = await build({ config, cache, outDir: values.out, only, log });
  await saveCache('.cache/ipa.json', result.cache);

  if (values.json) {
    process.stdout.write(`${JSON.stringify(summary(result.source), null, 2)}\n`);
  } else {
    console.error(
      `\n📦 已生成 ${values.out}/source.json —— ${result.source.apps.length} 个应用，` +
        `${result.source.apps.reduce((n, a) => n + a.versions.length, 0)} 个版本`,
    );
    if (result.warnings.length) {
      console.error(`\n⚠️  ${result.warnings.length} 条警告:`);
      for (const w of result.warnings) console.error(`   - ${w}`);
    }
  }

  // 有警告但生成了内容 -> 成功；全空 -> 失败
  if (!result.source.apps.length) process.exitCode = 1;
}

/** 校验 YAML + 逐个探测上游（不读 IPA，很快）。 */
async function check(configPath: string, log: (m: string) => void) {
  const config = await readConfig(configPath);
  log(`✅ ${configPath} 校验通过，共 ${config.repos.length} 个仓库`);

  const limit = createLimiter(4);
  let failed = 0;

  await Promise.all(
    config.repos.map((repo) =>
      limit(async () => {
        if (!repo.enabled) {
          log(`⏸  ${repo.url}（已停用）`);
          return;
        }
        try {
          if (/\.json(\?.*)?$/i.test(repo.url)) {
            const res = await fetch(repo.url);
            log(`${res.ok ? '✅' : '❌'} ${repo.url} → HTTP ${res.status}`);
            if (!res.ok) failed++;
            return;
          }
          const ref = parseRepoRef(repo.url) as RepoRef;
          const meta = await getRepo(ref);
          const releases = await getReleases(ref, 5);
          const withIpa = releases.filter((r) =>
            r.assets.some((a) => a.name.toLowerCase().endsWith('.ipa')),
          ).length;
          log(
            `${withIpa ? '✅' : '⚠️'} ${meta.full_name} → ⭐${meta.stargazers_count} ` +
              `最近 ${releases.length} 个 Release 中 ${withIpa} 个含 IPA` +
              (meta.archived ? '（仓库已归档）' : ''),
          );
          if (!withIpa) failed++;
        } catch (err) {
          failed++;
          const msg =
            err instanceof GitHubError ? `HTTP ${err.status} ${err.body.slice(0, 80)}` : String(err);
          log(`❌ ${repo.url} → ${msg}`);
        }
      }),
    ),
  );

  if (failed) {
    log(`\n${failed} 个仓库不可用（配置里可加 enabled: false 暂时跳过）`);
    process.exitCode = 1;
  }
}

/** 用 YAML AST 追加仓库，保留原有注释与格式。 */
async function addRepo(configPath: string, url: string, log: (m: string) => void) {
  const { parseDocument } = await import('yaml');
  const text = await readFile(configPath, 'utf8');
  const doc = parseDocument(text);

  const entry: Record<string, unknown> = { url: url.trim() };
  const ref = parseRepoRef(url);
  if (!ref) throw new Error(`无法解析仓库地址: ${url}`);

  // 顺手填上名字/副标题，省得以后手动补
  try {
    const meta = await getRepo(ref);
    entry.name = ref.repo;
    if (meta.description) entry.subtitle = meta.description;
  } catch (err) {
    log(`⚠️  无法访问 ${ref.owner}/${ref.repo}（${(err as Error).message.slice(0, 80)}），仅写入地址`);
  }

  doc.addIn(['repos'], doc.createNode(entry));
  await writeFile(configPath, doc.toString());
  log(`➕ 已添加 ${ref.owner}/${ref.repo} 到 ${configPath}`);
  log('   接下来: git add -A && git commit -m "add source" && git push');
}

main().catch((err: unknown) => {
  process.stderr.write(`\n💥 ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
