import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendYaml,
  existingRepos,
  normalize,
  parseInput,
  reposInYaml,
  yamlFor,
  yamlScalar,
} from './lib.js';

test('normalize 认各种写法', () => {
  assert.deepEqual(normalize('https://github.com/NihilDigit/piko'), {
    kind: 'repo',
    owner: 'NihilDigit',
    repo: 'piko',
    url: 'https://github.com/NihilDigit/piko',
    raw: 'https://github.com/NihilDigit/piko',
  });
  assert.equal(normalize('NihilDigit/piko')?.url, 'https://github.com/NihilDigit/piko');
  assert.equal(normalize('github.com/kolbicz/WQFiles')?.repo, 'WQFiles');
  // 源码子目录也只取 owner/repo
  assert.equal(normalize('https://github.com/imxieyi/Kernarium/tree/main/app')?.repo, 'Kernarium');
  // .git 后缀
  assert.equal(normalize('https://github.com/a/b.git')?.repo, 'b');
  // 上游源 JSON
  assert.equal(
    normalize('https://github.com/huamurui/zhihu-minus-minus/releases/latest/download/altstore-source.json')
      ?.kind,
    'source',
  );
  // 非 GitHub / 垃圾输入
  assert.equal(normalize('https://example.com/a/b'), null);
  assert.equal(normalize('随便一句话'), null);
  assert.equal(normalize(''), null);
});

test('parseInput 支持批量与混杂格式', () => {
  const text = `
    给我加这几个：
    - https://github.com/NihilDigit/piko
    - kolbicz/WQFiles，
    https://github.com/gideonsencku/Relay   ← 这个有说明文字
    Reukix/Reloc; minh-ton/reynard-browser
    [某个应用](https://github.com/iam567/qiongtu)
    https://github.com/huamurui/zhihu-minus-minus/releases/latest/download/altstore-source.json
  `;
  const { entries } = parseInput(text);
  // 顺序不必严格，按集合比较
  assert.deepEqual(
    [...new Set(entries.map((e) => `${e.owner}/${e.repo}`))].sort(),
    [
      'NihilDigit/piko',
      'kolbicz/WQFiles',
      'gideonsencku/Relay',
      'Reukix/Reloc',
      'minh-ton/reynard-browser',
      'iam567/qiongtu',
      'huamurui/zhihu-minus-minus',
    ].sort(),
  );
  assert.equal(entries.length, 7);
  assert.equal(entries.find((e) => e.owner === 'huamurui')?.kind, 'source');
});

test('parseInput 去重且不误报普通文字', () => {
  const { entries, invalid } = parseInput(`
    owner/repo
    https://github.com/owner/repo
    OWNER/Repo
    这是一句说明文字，不该报错
  `);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.owner, 'owner');
  assert.deepEqual(invalid, []);
});

test('parseInput 标出真正的无效链接', () => {
  const { entries, invalid } = parseInput('https://github.com/onlyowner 还有 https://example.com/x/y');
  assert.equal(entries.length, 0);
  // 缺仓库名、非 GitHub 域名，都应被标出而不是静默丢弃
  assert.equal(invalid.length, 2);
  assert.ok(invalid.some((u) => /onlyowner/.test(u)));
  assert.ok(invalid.some((u) => /example\.com/.test(u)));
});

test('yamlScalar 该加引号时加引号', () => {
  assert.equal(yamlScalar('WQ Files'), 'WQ Files');
  assert.equal(yamlScalar('墙图'), '墙图');
  assert.equal(yamlScalar('文件浏览器: 支持 iOS 26+'), '"文件浏览器: 支持 iOS 26+"');
  assert.equal(yamlScalar('#开头'), '"#开头"');
  assert.equal(yamlScalar(''), "''");
});

test('yamlFor 生成合法片段', () => {
  const entry = normalize('https://github.com/kolbicz/WQFiles');
  assert.ok(entry);
  const yaml = yamlFor(entry, { name: 'WQ Files', category: 'Utilities', subtitle: '文件浏览器' });
  assert.equal(
    yaml,
    ['  - url: https://github.com/kolbicz/WQFiles', '    name: WQ Files', '    category: Utilities', '    subtitle: 文件浏览器'].join('\n'),
  );
});

test('appendYaml 追加到文件末尾', () => {
  const before = ['source:', '  name: x', 'repos:', '  - url: https://github.com/a/b'].join('\n');
  const out = appendYaml(before, '  - url: https://github.com/c/d');
  assert.match(out, /github\.com\/c\/d\n$/);
  // 原有内容一字不改
  assert.ok(out.startsWith(before.trimEnd()));
});

test('appendYaml 发现 repos 不在末尾就拒绝', () => {
  const bad = ['source:', '  name: x', 'repos:', '  - url: https://github.com/a/b', 'defaults:', '  maxVersions: 5'].join('\n');
  assert.throws(() => appendYaml(bad, '  - url: x'), /不是最后一个顶层键/);
});

test('existingRepos 从 source.json 抽取已有仓库', () => {
  const set = existingRepos({
    apps: [
      { sourceRepo: 'https://github.com/kolbicz/WQFiles' },
      { sourceRepo: 'https://github.com/NihilDigit/piko' },
      { sourceRepo: null },
    ],
  });
  assert.ok(set.has('kolbicz/wqfiles'));
  assert.ok(set.has('nihildigit/piko'));
  assert.equal(set.size, 2);
});

test('normalize 还原中文百分号编码', () => {
  const e = normalize('https://github.com/%E4%B8%AD%E6%96%87%E7%94%A8%E6%88%B7/repo%E5%90%8D');
  assert.equal(e?.owner, '中文用户');
  assert.equal(e?.repo, 'repo名');
  // 生成的地址不能含 %XX
  assert.equal(e.url, 'https://github.com/中文用户/repo名');
});

test('reposInYaml 从真实文件里抽取仓库，用于提交前去重', () => {
  const yaml = `
repos:
  - url: https://github.com/NihilDigit/piko
    name: Piko
  - url: https://github.com/kolbicz/WQFiles
  - url: https://github.com/huamurui/zhihu-minus-minus/releases/latest/download/altstore-source.json
    name: 知乎--
  - url: "https://github.com/a/b.git"
`;
  const set = reposInYaml(yaml);
  assert.ok(set.has('nihildigit/piko'));
  assert.ok(set.has('kolbicz/wqfiles'));
  // 上游源 JSON 也要能识别出库名
  assert.ok(set.has('huamurui/zhihu-minus-minus'));
  assert.ok(set.has('a/b'));
  assert.equal(set.size, 4);
});
