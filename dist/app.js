import {
  appendYaml,
  CATEGORIES,
  existingRepos,
  parseInput,
  yamlFor,
} from './lib.js';

// ---------------------------------------------------------------- 配置

/** 由 repo.json 覆盖；默认指向本项目 */
const CONFIG = {
  owner: 'yebuwudong',
  repo: 'ipa-source',
  branch: 'main',
  yamlPath: 'sources.yaml',
  /** 已生成源的地址；相对路径在 Pages 下有效，raw 作为兜底 */
  sourceJsonUrl: './source.json',
};

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const listEl = $('list');
const inputEl = /** @type {HTMLTextAreaElement} */ ($('input'));

/** @type {any[]} */
let entries = [];
/** @type {Set<string>} */
let known = new Set();
/** @type {Set<string>} */
let checked = new Set();

// ---------------------------------------------------------------- 工具

let toastTimer;
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyText(text, okMsg = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    // 非 https 或权限被拒时退回 execCommand
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? okMsg : '复制失败，请手动选中复制', !ok);
  }
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------------------------------------------------------------- 启动

async function init() {
  // 读同目录的 repo.json（部署时可自定义目标仓库）
  try {
    const res = await fetch('./repo.json', { cache: 'no-store' });
    if (res.ok) Object.assign(CONFIG, await res.json());
  } catch { /* 用默认值 */ }

  // 已知仓库：读已生成的 source.json，用于标「已存在」
  const rawFallback = `https://raw.githubusercontent.com/${CONFIG.owner}/${CONFIG.repo}/${CONFIG.branch}/dist/source.json`;
  for (const url of [CONFIG.sourceJsonUrl, rawFallback]) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        known = existingRepos(await res.json());
        break;
      }
    } catch { /* 试下一个 */ }
  }

  bind();
}

function bind() {
  $('btn-paste').addEventListener('click', onPaste);
  $('btn-clear').addEventListener('click', () => {
    inputEl.value = '';
    entries = [];
    checked = new Set();
    render();
    syncButtons();
  });
  $('btn-example').addEventListener('click', () => {
    inputEl.value = [
      'https://github.com/NihilDigit/piko',
      'kolbicz/WQFiles',
      'https://github.com/gideonsencku/Relay',
      'https://github.com/huamurui/zhihu-minus-minus/releases/latest/download/altstore-source.json',
    ].join('\n');
    onInput();
  });
  inputEl.addEventListener('input', onInput);
  $('btn-parse').addEventListener('click', onParse);
  $('btn-gen').addEventListener('click', onGenerate);
  $('btn-copy-yaml').addEventListener('click', () => copyText($('yaml').textContent ?? ''));
  $('btn-dl-yaml').addEventListener('click', onDownload);
  $('btn-copy-cmd').addEventListener('click', () => copyText(commitCommand(), '命令已复制'));
  $('btn-submit').addEventListener('click', onSubmit);
}

// ---------------------------------------------------------------- 主流程

function onInput() {
  const { entries: found } = parseInput(inputEl.value);
  $('count').textContent = `${found.length} 项`;
  syncButtons();
  // 输入变了，之前的查询结果作废
  if (found.length !== entries.length || found.some((f, i) => f.url !== entries[i]?.url)) {
    checked = new Set();
    $('yaml-panel').classList.add('hidden');
  }
}

function syncButtons() {
  const { entries: found } = parseInput(inputEl.value);
  $('btn-parse').disabled = found.length === 0;
  $('btn-gen').disabled = entries.length === 0;
}

async function onPaste() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) return toast('剪贴板是空的', true);
    // 追加而不是覆盖：方便一次贴一批
    inputEl.value = inputEl.value.trim() ? `${inputEl.value.trim()}\n${text.trim()}` : text.trim();
    onInput();
    const { entries: found } = parseInput(inputEl.value);
    toast(`识别到 ${found.length} 个仓库`);
    await onParse();
  } catch (err) {
    toast('读不到剪贴板：请允许权限，或直接手动粘贴（Ctrl/Cmd+V）', true);
  }
}

async function onParse() {
  const { entries: found, invalid } = parseInput(inputEl.value);
  if (!found.length) return toast('没识别出仓库', true);

  entries = found.map((e) => ({
    ...e,
    dup: known.has(`${e.owner}/${e.repo}`.toLowerCase()),
    category: 'Utilities',
    status: 'loading',
    name: e.repo,
    subtitle: '',
    stars: 0,
    found: false,
  }));
  render();
  $('result-panel').classList.remove('hidden');

  if (invalid.length) toast(`${invalid.length} 条无法识别，已忽略`, true);

  // 并发查询上游信息（限制 4 个并发，避免 GitHub 限流）
  await runLimited(entries, 4, async (item) => {
    await hydrate(item);
    render();
  });

  syncButtons();
  const ok = entries.filter((e) => e.found).length;
  const unverified = entries.filter((e) => e.status === 'unverified').length;
  if (ok === entries.length) {
    toast(`查询完成：${ok} 个仓库全部可用`);
  } else if (unverified) {
    toast(`${ok}/${entries.length} 可用，${unverified} 个未校验（限流/离线），仍可添加`, ok === 0);
  } else {
    toast(`查询完成：${ok}/${entries.length} 可用`, true);
  }
}

/** 查 GitHub API 拿名字/简介/星标，并确认有 IPA 可发 */
async function hydrate(item) {
  const api = `https://api.github.com/repos/${item.owner}/${item.repo}`;
  try {
    const res = await fetch(api, { headers: { accept: 'application/vnd.github+json' } });
    if (res.status === 403 || res.status === 429) {
      // 未认证时 60 次/小时，非常容易限流。此时不阻塞流程：
      // 直接按地址生成配置，等 CI 构建时再由服务端校验。
      item.status = 'unverified';
      item.found = true;
      item.reason = 'GitHub API 限流，未校验（仍可添加）';
      return;
    }
    if (!res.ok) {
      item.status = res.status === 404 ? 'notfound' : 'error';
      item.reason = res.status === 404 ? '仓库不存在或已被封禁' : `HTTP ${res.status}`;
      return;
    }
    const meta = await res.json();
    item.name = meta.name || item.repo;
    item.subtitle = meta.description ?? '';
    item.stars = meta.stargazers_count ?? 0;
    item.archived = Boolean(meta.archived);

    // 看最近几个 Release 里有没有 .ipa
    const rel = await fetch(`${api}/releases?per_page=5`, {
      headers: { accept: 'application/vnd.github+json' },
    });
    if (rel.ok) {
      const releases = await rel.json();
      item.ipaCount = releases.filter((r) =>
        (r.assets ?? []).some((a) => /\.ipa$/i.test(a.name)),
      ).length;
    }
    item.found = true;
    item.status = 'ok';
  } catch {
    // 网络不通（离线、被墙）也不要卡住用户
    item.status = 'unverified';
    item.found = true;
    item.reason = '网络不可用，未校验（仍可添加）';
  }
}

async function runLimited(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
}

// ---------------------------------------------------------------- 渲染

function render() {
  if (!entries.length) {
    $('result-panel').classList.add('hidden');
    return;
  }
  $('result-panel').classList.remove('hidden');

  listEl.innerHTML = entries
    .map((e, idx) => {
      const badge = badgeFor(e);
      const catOpts = CATEGORIES.map(
        (c) => `<option value="${c}"${c === e.category ? ' selected' : ''}>${c}</option>`,
      ).join('');
      const meta = [
        `${e.owner}/${e.repo}`,
        e.stars ? `⭐ ${e.stars}` : '',
        e.ipaCount !== undefined ? `${e.ipaCount} 个 Release 含 IPA` : '',
        e.kind === 'source' ? '上游源 JSON' : '',
        e.reason ?? '',
      ]
        .filter(Boolean)
        .join(' · ');

      return `
        <div class="item ${e.dup ? 'dup' : ''} ${e.status === 'notfound' || e.status === 'error' ? 'bad' : ''}">
          <div>
            <div class="name">${esc(e.name)} ${badge}</div>
            <div class="meta">${esc(meta)}</div>
            ${e.subtitle ? `<div class="desc">${esc(e.subtitle)}</div>` : ''}
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <select data-cat="${idx}" aria-label="分类">${catOpts}</select>
            <button class="del" data-del="${idx}" title="移除" aria-label="移除">×</button>
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('select[data-cat]').forEach((sel) => {
    sel.addEventListener('change', (ev) => {
      const idx = Number(/** @type {HTMLElement} */ (ev.target).dataset.cat);
      entries[idx].category = /** @type {HTMLSelectElement} */ (ev.target).value;
      $('yaml-panel').classList.add('hidden');
    });
  });
  listEl.querySelectorAll('button[data-del]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      const idx = Number(/** @type {HTMLElement} */ (ev.target).dataset.del);
      entries.splice(idx, 1);
      render();
      syncButtons();
    });
  });
}

function badgeFor(e) {
  /** @type {string[]} */
  const out = [];

  // 「已在源里」是最重要的信息，任何状态下都要显示
  if (e.dup) out.push('<span class="badge warn">已在源里</span>');

  switch (e.status) {
    case 'loading':
      out.push('<span class="badge">查询中…</span>');
      break;
    case 'unverified':
      out.push('<span class="badge warn">未校验</span>');
      break;
    case 'notfound':
      out.push('<span class="badge err">不存在/已封禁</span>');
      break;
    case 'error':
      out.push(`<span class="badge err">${esc(e.reason ?? '查询失败')}</span>`);
      break;
    default:
      if (e.ipaCount === 0) out.push('<span class="badge warn">近期无 IPA</span>');
      else if (!e.dup) out.push('<span class="badge ok">可添加</span>');
  }
  return out.join(' ');
}

// ---------------------------------------------------------------- 生成

function usableEntries() {
  // 已在源里的默认跳过，用户明确要重复添加可手动改，但不该默默写进去
  return entries.filter((e) => !e.dup && (e.found || e.status === 'ok' || e.status === 'loading'));
}

async function onGenerate() {
  const use = usableEntries();
  if (!use.length) {
    // 说清为什么没有可生成的，而不是让人以为坏了
    const dup = entries.filter((e) => e.dup).length;
    const bad = entries.filter((e) => e.status === 'notfound' || e.status === 'error').length;
    const parts = [];
    if (dup) parts.push(`${dup} 个已在源里`);
    if (bad) parts.push(`${bad} 个仓库不可用`);
    const why = parts.length ? `（${parts.join('、')}）` : '';
    return toast(`没有需要新增的仓库${why}`, true);
  }

  const blocks = use.map((e) =>
    yamlFor(e, { name: e.name, category: e.category, subtitle: e.subtitle }),
  );

  // 顺便校验能不能安全追加到真实文件
  let warn = '';
  try {
    const raw = await fetch(
      `https://raw.githubusercontent.com/${CONFIG.owner}/${CONFIG.repo}/${CONFIG.branch}/${CONFIG.yamlPath}`,
      { cache: 'no-store' },
    );
    if (raw.ok) appendYaml(await raw.text(), blocks.join('\n'));
  } catch (err) {
    warn = `注意：${err.message}`;
  }

  $('yaml').textContent = blocks.join('\n');
  $('yaml-panel').classList.remove('hidden');
  $('yaml-hint').textContent = warn
    ? `${warn} —— 请手动添加，不要直接提交。`
    : '把它粘贴到 sources.yaml 的 repos: 末尾（本仓库 repos: 是最后一个顶层键，直接追加到文件末尾即可）。';
  if (!warn) toast('已生成，可复制或直接提交');
}

function commitCommand() {
  return [
    `cd ${CONFIG.repo}`,
    '# 把上面的内容粘贴到 sources.yaml 的 repos: 末尾，然后：',
    'git add sources.yaml',
    `git commit -m "add ${usableEntries().length} repo(s)"`,
    'git push',
  ].join('\n');
}

function onDownload() {
  const blob = new Blob([`${$('yaml').textContent ?? ''}\n`], { type: 'text/yaml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'repos-snippet.yaml';
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------- 提交

async function onSubmit() {
  const token = /** @type {HTMLInputElement} */ ($('token')).value.trim();
  const hint = $('submit-hint');
  if (!token) {
    hint.textContent = '请先填入 GitHub Token。';
    return;
  }
  const use = usableEntries();
  if (!use.length) return toast('没有可用的仓库', true);

  const btn = /** @type {HTMLButtonElement} */ ($('btn-submit'));
  btn.disabled = true;
  hint.textContent = '正在提交…';

  const api = `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${CONFIG.yamlPath}`;
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };

  try {
    // 1) 取当前文件与 sha
    const cur = await fetch(`${api}?ref=${CONFIG.branch}`, { headers });
    if (!cur.ok) throw new Error(`读取 ${CONFIG.yamlPath} 失败（HTTP ${cur.status}）`);
    const data = await cur.json();
    // atob 得到 latin1 字符串，需按 UTF-8 还原中文
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(String(data.content).replace(/\n/g, '')), (c) => c.charCodeAt(0)),
    );

    // 2) 生成新内容
    const blocks = use.map((e) =>
      yamlFor(e, { name: e.name, category: e.category, subtitle: e.subtitle }),
    );
    const updated = appendYaml(decoded, blocks.join('\n'));

    // 3) 提交
    const put = await fetch(api, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `add ${use.length} repo(s): ${use
          .map((e) => `${e.owner}/${e.repo}`)
          .join(', ')
          .slice(0, 180)}`,
        content: btoa(String.fromCharCode(...new TextEncoder().encode(updated))),
        sha: data.sha,
        branch: CONFIG.branch,
      }),
    });
    if (!put.ok) {
      const err = await put.json().catch(() => ({}));
      throw new Error(err.message || `提交失败（HTTP ${put.status}）`);
    }

    const run = `https://github.com/${CONFIG.owner}/${CONFIG.repo}/actions`;
    hint.innerHTML = `✅ 已提交，Actions 正在重建源。查看进度：<a href="${run}" target="_blank" rel="noreferrer">${run}</a>`;
    toast('提交成功，稍等 1~2 分钟源就会更新');
  } catch (err) {
    hint.textContent = `❌ ${err.message}`;
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

init();
