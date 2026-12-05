import {
  appendYaml,
  CATEGORIES,
  existingRepos,
  parseInput,
  reposInYaml,
  yamlFor,
} from './lib.js';

// ---------------------------------------------------------------- 配置

/** 由 repo.json 覆盖；默认指向本项目 */
const CONFIG = {
  owner: 'yebuwudong',
  repo: 'ipa-source',
  branch: 'main',
  yamlPath: 'sources.yaml',
  /** 已生成源的地址；本地预览时用同目录文件，否则直接用 raw */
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

// ---------------------------------------------------------------- 令牌

const TOKEN_KEY = 'ipa-source-token';

/** @returns {string} */
function getToken() {
  return /** @type {HTMLInputElement} */ ($('token')).value.trim();
}

function setTokenBadge(state, text) {
  const el = $('token-badge');
  el.textContent = text;
  el.className = `badge ${state}`;
}

function saveToken(t) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* 隐私模式忽略 */ }
}

/**
 * 用令牌实际打一次 API，确认「能用 + 有这个仓库的写权限」。
 * 只验证读权限 + push 权限探测，不改任何东西。
 * @returns {Promise<{ok: boolean, msg: string, level: 'ok'|'warn'|'err'}>}
 */
async function checkToken(token = getToken()) {
  if (!token) return { ok: false, msg: '未填写令牌', level: 'err' };

  // 粗校验格式，省一次网络请求，也能提示"复制不完整"
  if (!/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})$/.test(token)) {
    return {
      ok: false,
      level: 'err',
      msg: '令牌格式不对：应以 ghp_ 或 github_pat_ 开头，且复制完整（常见问题是开头/结尾少了字符）',
    };
  }

  const headers = { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` };
  const repoApi = `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}`;
  try {
    // GitHub 单次请求约 1s，串行三次太慢，这里并发发前两个
    const [me, repo] = await Promise.all([
      fetch('https://api.github.com/user', { headers }),
      fetch(repoApi, { headers }),
    ]);

    if (me.status === 401) {
      return { ok: false, level: 'err', msg: '令牌无效或已过期（GitHub 返回 401 Bad credentials）' };
    }
    // 看不到目标仓库时，GitHub 会伪装成 404
    if (repo.status === 404) {
      return {
        ok: false,
        level: 'err',
        msg: `令牌里没有勾选 ${CONFIG.owner}/${CONFIG.repo} 这个仓库。到令牌设置里把 Repository access 加上它，否则会一直返回 Not Found。`,
      };
    }
    if (!me.ok) {
      return { ok: false, level: 'err', msg: `令牌校验失败（HTTP ${me.status}）` };
    }
    if (!repo.ok) {
      return { ok: false, level: 'err', msg: `读取仓库失败（HTTP ${repo.status}）` };
    }
    const meta = await repo.json();

    // c) 探测是否有写权限（push 可能被禁止）
    if (meta.permissions && meta.permissions.push === false) {
      return {
        ok: false,
        level: 'err',
        msg: '令牌能读但不能写。请把 Contents 权限设为 Read and write。',
      };
    }

    // d) 确认真的能读到配置文件
    const file = await fetch(
      `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${CONFIG.yamlPath}?ref=${CONFIG.branch}`,
      { headers },
    );
    if (file.status === 404) {
      return {
        ok: false,
        level: 'err',
        msg: `令牌看不到 ${CONFIG.yamlPath}，通常是 Contents 权限没给到 Read。`,
      };
    }

    return { ok: true, level: 'ok', msg: `已认证为 @${meta.full_name.split('/')[0]}，可以提交` };
  } catch (err) {
    return { ok: false, level: 'err', msg: `网络错误：${err.message}` };
  }
}

/** 把 HTTP 状态翻译成能照着做的提示 */
function explainSubmitError(status, body) {
  const b = String(body ?? '');
  if (status === 404) {
    return `Not Found：GitHub 认为这个仓库对你不可见。九成是令牌里没勾选 ${CONFIG.owner}/${CONFIG.repo}，或者 Contents 权限没开。`;
  }
  if (status === 401) return '令牌无效或已过期（401）';
  if (status === 403) {
    if (/rate limit/i.test(b)) return '触发限流（403），稍等一会儿再试';
    if (/not accessible|resource not accessible/i.test(b)) return '令牌权限不足（403）：需要 Contents 的 Read and write';
    return `没有权限（403）${b ? '：' + b.slice(0, 120) : ''}`;
  }
  if (status === 409) return '文件冲突（409）：远端刚被改动，刷新页面重试';
  if (status === 422) return `参数被拒绝（422）${b ? '：' + b.slice(0, 120) : ''}`;
  return `提交失败（HTTP ${status}）${b ? '：' + b.slice(0, 120) : ''}`;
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
  // 本地开 dist/ 预览时同目录就有 source.json，部署在别的静态托管上也成立
  for (const url of [CONFIG.sourceJsonUrl, rawFallback]) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        known = existingRepos(await res.json());
        break;
      }
    } catch { /* 试下一个 */ }
  }

  // 恢复上次填的令牌并自动验证，省得每次重填
  let saved = '';
  try {
    saved = localStorage.getItem(TOKEN_KEY) ?? '';
  } catch { /* 隐私模式 */ }
  if (saved) {
    /** @type {HTMLInputElement} */ ($('token')).value = saved;
    $('btn-forget').classList.remove('hidden');
    validateToken();
  } else {
    setTokenBadge('', '未填写');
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
  $('btn-check-token').addEventListener('click', () => {
    saveToken(getToken());
    validateToken();
  });
  $('btn-forget').addEventListener('click', () => {
    /** @type {HTMLInputElement} */ ($('token')).value = '';
    saveToken('');
    setTokenBadge('', '未填写');
    $('btn-forget').classList.add('hidden');
    $('token-hint').textContent = '已清除本地保存的令牌。';
  });
  // 输入变化就记住（不要每次按键都请求验证）
  $('token').addEventListener('input', () => {
    const t = getToken();
    saveToken(t);
    $('btn-forget').classList.toggle('hidden', !t);
    if (!t) {
      setTokenBadge('', '未填写');
    } else {
      setTokenBadge('warn', '未验证');
    }
  });
}

/** 验证并显示令牌状态；有令牌时顺带解决 API 限流问题 */
async function validateToken() {
  const t = getToken();
  if (!t) {
    setTokenBadge('', '未填写');
    return false;
  }
  setTokenBadge('warn', '验证中…');
  $('token-hint').textContent = '正在校验令牌…';
  const res = await checkToken(t);
  setTokenBadge(res.level, res.ok ? '可用' : res.level === 'warn' ? '部分可用' : '不可用');
  $('token-hint').innerHTML = res.ok
    ? `✅ ${esc(res.msg)}`
    : `❌ ${esc(res.msg)}`;
  return res.ok;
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
  const token = getToken();
  const headers = {
    accept: 'application/vnd.github+json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  try {
    const res = await fetch(api, { headers });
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
    const rel = await fetch(`${api}/releases?per_page=5`, { headers });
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
  $('btn-submit').style.display = '';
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
  const token = getToken();
  const hint = $('submit-hint');
  if (!token) {
    hint.textContent = '请先在顶部填写 GitHub 令牌。';
    $('token-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    /** @type {HTMLInputElement} */ ($('token')).focus();
    return;
  }
  const use = usableEntries();
  if (!use.length) return toast('没有需要新增的仓库', true);

  const btn = /** @type {HTMLButtonElement} */ ($('btn-submit'));
  btn.disabled = true;
  hint.textContent = '正在校验令牌…';

  // 提交前先确认令牌真的能写这个仓库，避免拿到莫名其妙的 Not Found
  const pre = await checkToken(token);
  if (!pre.ok) {
    hint.textContent = `❌ ${pre.msg}`;
    toast('令牌不可用，请看顶部提示', true);
    btn.disabled = false;
    $('token-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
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
    if (!cur.ok) {
      const body = await cur.text().catch(() => '');
      throw new Error(explainSubmitError(cur.status, body));
    }
    const data = await cur.json();
    // atob 得到 latin1 字符串，需按 UTF-8 还原中文
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(String(data.content).replace(/\n/g, '')), (c) => c.charCodeAt(0)),
    );

    // 2) 以文件为准二次去重：前端缓存可能过期（别人刚 push 过）
    const inFile = reposInYaml(decoded);
    const fresh = use.filter((e) => !inFile.has(`${e.owner}/${e.repo}`.toLowerCase()));
    const skipped = use.length - fresh.length;
    if (!fresh.length) {
      hint.textContent = `这些仓库已经都在 ${CONFIG.yamlPath} 里了，没有需要新增的。`;
      toast('没有需要新增的仓库', true);
      // 已无待提交内容，隐藏提交按钮，避免重复点击
      $('btn-submit').style.display = 'none';
      btn.disabled = false;
      return;
    }
    if (skipped) {
      toast(`${skipped} 个已在文件里，已自动跳过`);
    }

    // 3) 生成新内容
    const blocks = fresh.map((e) =>
      yamlFor(e, { name: e.name, category: e.category, subtitle: e.subtitle }),
    );
    const updated = appendYaml(decoded, blocks.join('\n'));

    // 4) 提交
    const put = await fetch(api, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `add ${fresh.length} repo(s): ${fresh
          .map((e) => `${e.owner}/${e.repo}`)
          .join(', ')
          .slice(0, 180)}`,
        content: btoa(String.fromCharCode(...new TextEncoder().encode(updated))),
        sha: data.sha,
        branch: CONFIG.branch,
      }),
    });
    if (!put.ok) {
      const text = await put.text().catch(() => '');
      let msg = '';
      try {
        msg = JSON.parse(text).message ?? '';
      } catch { /* 不是 JSON */ }
      throw new Error(explainSubmitError(put.status, msg || text));
    }

    // 已提交的仓库即刻标记为「已在源里」，避免重复添加
    for (const e of fresh) {
      e.dup = true;
      known.add(`${e.owner}/${e.repo}`.toLowerCase());
    }
    render();

    const run = `https://github.com/${CONFIG.owner}/${CONFIG.repo}/actions`;
    hint.innerHTML = `✅ 已提交，Actions 正在重建源。查看进度：<a href="${run}" target="_blank" rel="noreferrer">${run}</a>`;
    toast('提交成功，稍等 1~2 分钟源就会更新');
    // 已提交完，隐藏按钮防止重复点
    $('btn-submit').style.display = 'none';
  } catch (err) {
    hint.textContent = `❌ ${err.message}`;
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

init();
