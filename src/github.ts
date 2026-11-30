/** 极简 GitHub REST 客户端：内置重试、并发限制、令牌透传。 */

const API = 'https://api.github.com';

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  name: string | null;
  body: string | null;
  prerelease: boolean;
  draft: boolean;
  published_at: string;
  assets: ReleaseAsset[];
}

export interface RepoMeta {
  full_name: string;
  description: string | null;
  default_branch: string;
  owner: { login: string };
  stargazers_count: number;
  archived: boolean;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

/** 把各种 GitHub 网址归一成 owner/repo。失败返回 null。 */
export function parseRepoRef(input: string): RepoRef | null {
  const s = input.trim().replace(/\.git$/, '');
  const m =
    s.match(/^([\w.-]+)\/([\w.-]+)$/) ??
    s.match(/github\.com\/([\w.-]+)\/([\w.-]+)/i);
  if (!m) return null;
  return { owner: m[1]!, repo: m[2]! };
}

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

async function request<T>(path: string, init: RequestInit = {}, attempt = 1): Promise<T> {
  const res = await fetch(path.startsWith('http') ? path : API + path, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'ipa-source-builder',
      'x-github-api-version': '2022-11-28',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });

  if (res.status === 403 || res.status === 429 || res.status >= 500) {
    const retryAfter = Number(res.headers.get('retry-after'));
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (attempt <= 3 && (remaining === '0' || res.status >= 500 || retryAfter > 0)) {
      const wait = retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 1000;
      await sleep(wait);
      return request<T>(path, init, attempt + 1);
    }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new GitHubError(res.status, path, body.slice(0, 300));
  }
  return (await res.json()) as T;
}

export class GitHubError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: string;

  constructor(status: number, path: string, body: string) {
    const hint =
      status === 403 && /blocked/i.test(body)
        ? '（仓库已被 GitHub 封禁或无权访问）'
        : status === 404
          ? '（仓库不存在或已改名）'
          : '';
    super(`GitHub ${status} ${path} ${hint} ${body}`);
    this.name = 'GitHubError';
    this.status = status;
    this.path = path;
    this.body = body;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function getRepo(ref: RepoRef) {
  return request<RepoMeta>(`/repos/${ref.owner}/${ref.repo}`);
}

export function getReleases(ref: RepoRef, perPage = 30) {
  return request<Release[]>(`/repos/${ref.owner}/${ref.repo}/releases?per_page=${perPage}`);
}

/** 直接抓取上游已经做好的 AltStore 源（用于只给 JSON 的仓库）。 */
export function fetchJson<T>(url: string) {
  return request<T>(url, {
    headers: { accept: 'application/json, */*' },
  });
}

/** 简单并发闸门，避免同时开太多连接。 */
export function createLimiter(concurrency: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= concurrency) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}
