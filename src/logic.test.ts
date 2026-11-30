import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, mergeApp, type AltApp } from './altstore.ts';
import {
  bestVersion,
  normalizeMinOS,
  parseRepoRef,
  pickAssets,
  summarize,
  tagToBuild,
  tagToVersion,
} from './logic.ts';

test('parseRepoRef 支持多种写法', () => {
  assert.deepEqual(parseRepoRef('NihilDigit/piko'), { owner: 'NihilDigit', repo: 'piko' });
  assert.deepEqual(parseRepoRef('https://github.com/kolbicz/WQFiles'), {
    owner: 'kolbicz',
    repo: 'WQFiles',
  });
  assert.deepEqual(parseRepoRef('https://github.com/kolbicz/WQFiles.git'), {
    owner: 'kolbicz',
    repo: 'WQFiles',
  });
  // 深链接（源码子目录）也只取 owner/repo
  assert.deepEqual(parseRepoRef('https://github.com/imxieyi/Kernarium/tree/main/app'), {
    owner: 'imxieyi',
    repo: 'Kernarium',
  });
  assert.equal(parseRepoRef('不是地址'), null);
});

test('tagToVersion 从各种 tag 里抠版本号', () => {
  assert.equal(tagToVersion('v1.6.0'), '1.6.0');
  assert.equal(tagToVersion('0.3.1'), '0.3.1');
  assert.equal(tagToVersion('v1.3.1-6'), '1.3.1');
  assert.equal(tagToVersion('1.0b15-release'), '1.0');
  assert.equal(tagToVersion('andarium-1.1'), '1.1');
});

test('normalizeMinOS 补全 x.y', () => {
  assert.equal(normalizeMinOS('17'), '17.0');
  assert.equal(normalizeMinOS('16.4'), '16.4');
  assert.equal(normalizeMinOS(undefined), undefined);
  assert.equal(normalizeMinOS(''), undefined);
});

const asset = (name: string) => ({ name, size: 1, browser_download_url: `u/${name}` });

test('pickAssets 默认挑最通用的 IPA', () => {
  const picked = pickAssets(
    [asset('App-Jailbroken.ipa'), asset('App-TrollStore.tipa'), asset('App.ipa'), asset('x.apk')],
    {},
  );
  assert.deepEqual(
    picked.map((a) => a.name),
    ['App.ipa', 'x.apk'].filter((n) => n.endsWith('.ipa')),
  );
});

test('pickAssets 支持 asset / exclude 正则', () => {
  const assets = [asset('Piko.apk'), asset('piko-ios-arm64-1.6.0.ipa'), asset('other.ipa')];
  const only = pickAssets(assets, { asset: 'ios' });
  assert.deepEqual(only.map((a) => a.name), ['piko-ios-arm64-1.6.0.ipa']);

  const excluded = pickAssets([asset('A.ipa'), asset('A-jailbroken.ipa')], {
    exclude: 'jailbroken',
  });
  assert.deepEqual(excluded.map((a) => a.name), ['A.ipa']);
});

test('版本排序：新版在前，且处理非数字段', () => {
  const v = (version: string, buildVersion?: string) => ({
    version,
    buildVersion,
    date: '2026-01-01',
    downloadURL: 'u',
    size: 1,
  });
  const sorted = [v('1.4.1.8'), v('1.4.1.13'), v('1.4.1.12'), v('2.0')].sort(compareVersions);
  assert.deepEqual(
    sorted.map((x) => x.version),
    ['2.0', '1.4.1.13', '1.4.1.12', '1.4.1.8'],
  );
});

test('mergeApp 去重多仓库同名应用', () => {
  const base: AltApp = {
    name: '知乎--',
    bundleIdentifier: 'com.huamurui.ZhihuMinusMinus',
    developerName: 'huamurui',
    versions: [
      { version: '0.10.1', date: '2026-11-25', downloadURL: 'a', size: 1 },
    ],
  };
  const merged = mergeApp(base, {
    ...base,
    versions: [
      { version: '0.10.1', date: '2026-11-25', downloadURL: 'a', size: 1 },
      { version: '0.9.10', date: '2026-10-01', downloadURL: 'b', size: 1 },
    ],
  });
  assert.deepEqual(
    merged.versions.map((v) => v.version),
    ['0.10.1', '0.9.10'],
  );
});

test('summarize 输出可直接给 PR 评论/日志用', () => {
  const text = summarize(
    [
      {
        name: 'WQ Files',
        bundleIdentifier: 'cz.kolbi.wqfiles',
        developerName: 'kolbicz',
        versions: [
          { version: '0.9.31', date: '2026-11-27', downloadURL: 'a', size: 1, minOSVersion: '26.0' },
        ],
      },
    ],
    'zh',
  );
  assert.match(text, /WQ Files/);
  assert.match(text, /0\.9\.31/);
  assert.match(text, /iOS 26\.0/);
});

test('bestVersion 在包内版本与 tag 之间取更精确的', () => {
  // tag 更精确：MeloX 的 tag 带 build 号，包内只有 1.4.1
  assert.equal(bestVersion('1.4.1', 'v1.4.1.13'), '1.4.1.13');
  // 包内更精确：tag 是 v1.3.1-6，包内 1.3.1
  assert.equal(bestVersion('1.3.1', 'v1.3.1-6'), '1.3.1');
  // 一样精确时信包内
  assert.equal(bestVersion('0.9.31', 'v0.9.30'), '0.9.31');
  // 包内缺失时用 tag
  assert.equal(bestVersion(undefined, 'andarium-1.1'), '1.1');
});

test('tagToBuild 从 tag 里抠 build 号', () => {
  assert.equal(tagToBuild('v13.2-b34666'), '34666');
  assert.equal(tagToBuild('v1.3.1-6'), '6');
  assert.equal(tagToBuild('v1.4.0'), undefined);
  assert.equal(tagToBuild('0.3'), undefined);
});
