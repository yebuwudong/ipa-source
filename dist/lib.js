/**
 * 网页端用到的纯函数：解析粘贴内容、生成 YAML、安全追加。
 * 不依赖 DOM，因此可以被 Node 的单测直接导入验证。
 *
 * @typedef {{ kind: 'repo' | 'source', owner: string, repo: string, url: string, raw: string }} Entry
 */

/** URL 末尾可能粘上的标点（中文标点、括号、句号等） */
const TRIM_TAIL = /[)\].,;:，。；、）】》"'”’]+$/;

const URL_RE = /https?:\/\/[^\s<>"'`]+/g;

export const CATEGORIES = [
  'Utilities',
  'Developer',
  'Entertainment',
  'Social',
  'Photo & Video',
  'Music',
  'News',
  'Customization',
  'Productivity',
  'Games',
  'Other',
];

/**
 * 把一条原始输入归一化成仓库或「上游源 JSON」。
 * 认不出来返回 null。
 * @param {string} raw
 * @returns {Entry | null}
 */
export function normalize(raw) {
  const s = String(raw).trim().replace(/^[-*•\s]+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!s) return null;

  if (/^https?:\/\//i.test(s)) {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (!/(^|\.)github\.com$/i.test(u.hostname)) return null;
    // URL 会把中文等字符转成 %XX，解码回可读形式，否则写进 YAML 就是坏地址
    const seg = u.pathname
      .split('/')
      .filter(Boolean)
      .map((x) => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      });
    if (seg.length < 2) return null;
    const [owner, repo] = seg;
    if (!owner || !repo) return null;

    // 直接指向上游已做好的 altstore-source.json
    if (/\.json$/i.test(u.pathname)) {
      // 保留原始 href：上游 JSON 的地址必须一字不差
      return { kind: 'source', owner, repo: repo.replace(/\.git$/i, ''), url: u.href, raw };
    }
    return { kind: 'repo', owner, repo, url: `https://github.com/${owner}/${repo}`, raw };
  }

  const m = s.match(/^(?:github\.com\/)?([\w.-]+)\/([\w.-]+)$/i);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  return { kind: 'repo', owner, repo, url: `https://github.com/${owner}/${repo}`, raw };
}

/**
 * 批量识别。支持一行一个、逗号/分号/空格分隔、Markdown 链接、带说明文字的混杂文本。
 * @param {string} text
 * @returns {{ entries: Entry[], invalid: string[] }}
 */
export function parseInput(text) {
  /** @type {Entry[]} */
  const entries = [];
  /** @type {string[]} */
  const invalid = [];
  const seen = new Set();

  const push = (e) => {
    if (!e) return;
    const key = `${e.owner}/${e.repo}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(e);
  };

  const input = String(text ?? '');

  // 1) 先抓所有完整 URL
  for (const m of input.matchAll(URL_RE)) {
    const raw = m[0].replace(TRIM_TAIL, '');
    const e = normalize(raw);
    if (e) push(e);
    else invalid.push(raw);
  }

  // 2) 再在剩下的文本里找 owner/repo 这种简写
  const rest = input.replace(URL_RE, ' ');
  for (const tokRaw of rest.split(/[\s,;，；、|]+/)) {
    const tok = tokRaw.replace(TRIM_TAIL, '').replace(/^[-*•\s]+/, '');
    if (!tok) continue;
    if (!/^[\w.-]+\/[\w.-]+$/.test(tok)) {
      // 只有看起来像想加仓库的残留才报错，避免把句子里的普通词算成失败
      if (/github\.com/i.test(tok)) invalid.push(tok);
      continue;
    }
    const e = normalize(tok);
    if (e) push(e);
    else invalid.push(tok);
  }

  return { entries, invalid };
}

/** YAML 标量：需要时加引号，避免冒号、井号等破坏结构 */
export function yamlScalar(value) {
  const v = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!v) return "''";
  if (/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5 .,&()\-/+]*$/.test(v) && !/^(true|false|null|yes|no)$/i.test(v)) {
    return v;
  }
  return JSON.stringify(v);
}

/**
 * 生成一条仓库配置的 YAML 片段。
 * @param {Entry} entry
 * @param {{ name?: string, category?: string, subtitle?: string }} opts
 */
export function yamlFor(entry, opts = {}) {
  const lines = [`  - url: ${entry.url}`];
  if (opts.name) lines.push(`    name: ${yamlScalar(opts.name)}`);
  if (opts.category) lines.push(`    category: ${yamlScalar(opts.category)}`);
  if (opts.subtitle) lines.push(`    subtitle: ${yamlScalar(opts.subtitle)}`);
  return lines.join('\n');
}

/**
 * 把新条目追加到 sources.yaml 末尾。
 * 前提：`repos:` 是最后一个顶层键（本项目的文件就是这个结构），
 * 否则抛错让人手动处理，绝不猜着改。
 * @param {string} current 现有的 sources.yaml 全文
 * @param {string} block 新增的条目（可多条，已按 YAML 缩进）
 */
export function appendYaml(current, block) {
  const text = String(current ?? '');
  const trimmed = text.replace(/\s+$/, '');
  const match = trimmed.match(/^repos:[ \t]*$/m);
  if (!match || match.index === undefined) {
    throw new Error('sources.yaml 里找不到顶层的 repos:');
  }
  const after = trimmed.slice(match.index).split('\n').slice(1).join('\n');
  // 顶层键顶格写，仓库条目都以两个空格开头，所以这条正则能区分
  if (/^[A-Za-z_][\w-]*:/m.test(after)) {
    throw new Error('repos: 不是最后一个顶层键，为避免弄坏文件请手动添加');
  }
  // 直接接在列表末尾，不插空行（YAML 里列表中间的空行合法但难看）
  return `${trimmed}\n${block.replace(/^\n+/, '')}\n`;
}

/**
 * 从 sources.yaml 原文里抽出所有仓库地址，用于提交前二次去重。
 * 前端缓存的 known 可能过期（别人刚 push 过），提交前必须以文件为准。
 * @param {string} yamlText
 * @returns {Set<string>} 小写的 owner/repo
 */
export function reposInYaml(yamlText) {
  const set = new Set();
  const re = /^\s*-\s*url:\s*(\S+)/gm;
  for (const m of String(yamlText ?? '').matchAll(re)) {
    const raw = m[1].replace(/^["']|["']$/g, '');
    const hit = raw.match(/github\.com\/([\w.-]+)\/([\w.-]+)/i);
    if (hit) set.add(`${hit[1]}/${hit[2]}`.replace(/\.git$/i, '').toLowerCase());
  }
  return set;
}

/** 从现有 source.json 里抽出已有仓库集合，用于标「已存在」 */
export function existingRepos(sourceJson) {
  const set = new Set();
  for (const app of sourceJson?.apps ?? []) {
    const s = String(app.sourceRepo ?? '').toLowerCase();
    const m = s.match(/github\.com\/([\w.-]+)\/([\w.-]+)/);
    if (m) set.add(`${m[1]}/${m[2]}`.replace(/\.git$/, '').toLowerCase());
  }
  return set;
}
