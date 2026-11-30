# 自建 iOS 软件源（AltStore / SideStore）

把一堆散落在 GitHub 上的 iOS 应用仓库，聚合成**一个**可以直接订阅的软件源。
加新仓库＝在 `sources.yaml` 里加几行 + `git push`，其余全自动。

订阅地址（部署后）：

```
https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/dist/source.json
```

---

## 它做什么

```
sources.yaml  ──►  GitHub Actions（每天 03:17 或每次 push）
                        │
                        ├─ 调 GitHub API 取每个仓库的 Release 列表
                        ├─ 用 HTTP Range 只读 .ipa 里的 Info.plist（几 KB，不下载整包）
                        │     → 真实 Bundle ID / 版本号 / 最低 iOS 版本 / 图标
                        └─ 生成 dist/source.json + dist/icons/*.png
                              └─ 自动 commit 回仓库 → Pages 发布
```

- **IPA 不托管、不转存**：`downloadURL` 全部指向上游 GitHub Release 原始地址，客户端直连下载。
- **只用 Range 读元数据**：一个 200MB 的包只传输约 4KB。为什么要读？因为 GitHub 的 tag 不可靠
  （`v1.3.1-6`、`1.0b15-release` 都有），而 `bundleIdentifier` 填错会导致同一 App 在手机上重复出现、覆盖安装失败。
- **增量**：结果缓存在 `.cache/ipa.json`，已探测过的版本不再重复联网。
- **重复自动合并**：同一 `bundleIdentifier` 出现在多个仓库时按版本号去重合并。

## 网页版：点按钮加仓库

部署后打开 <https://yebuwudong.github.io/ipa-source/> 就能：

- **点「从剪贴板粘贴」** —— 自动读剪切板并识别
- **批量识别** —— 一次贴一堆链接，支持 `owner/repo` 简写、Markdown 链接、带说明文字的混杂文本；
  自动去重、标出已在源里的仓库、无效链接单独提示
- 逐个改分类、删掉不要的
- 生成 YAML 片断，可「复制」「下载」或「复制提交命令」
- 或直接在页面底部填 GitHub Token **一键提交**（Token 只在你浏览器里，直连 `api.github.com`）

网页和源在同一份部署里，一份 Pages 同时提供 `/`（网页）和 `/source.json`（源）。

> 注意：网页查上游信息走 GitHub 公开 API，未认证限流 60 次/小时，被限流时会标「未校验」但仍允许添加，
> 最终正确性由 CI 构建时校验。

修改网页后本地预览：

```bash
npm run web                                   # 组装到 dist/
cd dist && python3 -m http.server 8899        # 打开 http://127.0.0.1:8899
```

## 加一个仓库

**方式一（推荐，命令行）**

```bash
npm run add -- https://github.com/owner/repo
git add -A && git commit -m "add owner/repo" && git push
```

会自动补上名字和仓库简介。

**方式二（手动编辑）** —— 在 `sources.yaml` 的 `repos:` 下追加：

```yaml
  - url: https://github.com/owner/repo
    name: 应用名            # 可省，默认取 App 内的 CFBundleDisplayName
    category: Utilities     # AltStore 分类
    subtitle: 一句话介绍
```

改完 push 即可。

### 支持的 `url` 形式

| 写法 | 说明 |
| --- | --- |
| `https://github.com/owner/repo` | 普通仓库，自动从 Release 里挑 `.ipa` |
| `owner/repo` | 简写 |
| `https://github.com/owner/repo/releases/latest/download/altstore-source.json` | 上游已有源，直接并入 |

### 可配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `name` / `developer` / `subtitle` / `description` | 自动 | 展示信息 |
| `category` | `Utilities` | AltStore 分类 |
| `tintColor` | `#0A84FF` | 主题色 |
| `icon` | 从 IPA 自动抠 | 自定义图标 URL |
| `asset` | — | 只匹配某类 IPA 的正则，如 `ios` |
| `exclude` | — | 排除某类产物的正则，如 `jailbroken\|trollstore` |
| `maxVersions` | 5 | 保留多少个历史版本 |
| `prereleases` | false | 是否包含预发布版 |
| `probe` | true | 是否读包内 Info.plist。关掉需自己填 `bundleIdentifier` |
| `bundleIdentifier` | — | 手填 Bundle ID（`probe: false` 时必填） |
| `enabled` | true | 设为 false 暂时停用但保留配置 |

**纯转发模式**（完全不读包，最快）：

```yaml
  - url: https://github.com/owner/repo
    probe: false
    bundleIdentifier: com.example.app   # 必须自己填
```

## 本地命令

```bash
npm ci
npm run check              # 只校验配置 + 探测上游是否可用，不写文件
npm run build              # 生成 dist/
npm run build -- --only piko     # 只重建含 "piko" 的仓库
npm test                   # 单元测试
npm run typecheck          # 类型检查
```

> 需要 Node ≥ 22.6。本仓库用 `tools/ts.mjs` 注册了一个模块钩子，所以 `.ts` 可以直接
> `node src/cli.ts` 运行，不需要任何构建步骤（Debian 等发行版阉割了原生 TS 支持时也能跑）。

GitHub token 可选但强烈建议（避免 API 限流）：

```bash
export GITHUB_TOKEN=$(gh auth token)
```

## 部署到自己的账号

1. 新建一个仓库，把本目录推上去（`main` 分支）。
2. 仓库 **Settings → Pages → Source** 选 **GitHub Actions**。
3. **Actions** 标签页手动跑一次 `Build source`。
4. 订阅下面任一地址：

```
https://raw.githubusercontent.com/<用户>/<仓库>/main/dist/source.json
https://<用户>.github.io/<仓库>/source.json          # Pages
```

5. 手机端：SideStore / AltStore / Feather / ESign / Scarlet 里「添加源」，粘贴上面的 URL。

`source.json` 里图标默认是 `icons/xxx.png` 相对路径，CI 会把它们拼成 raw 绝对地址；
想换托管位置就改工作流里的 `SOURCE_BASE_URL`。

## 目录结构

```
sources.yaml               ← 你要维护的唯一文件
web/                       ← 浏览器端「添加仓库」页面（纯静态）
  index.html
  app.js                  读剪切板、查上游、生成 YAML、提交
  lib.js                  纯函数：批量解析 / YAML 生成（有单测）
  repo.json               目标仓库配置，部署到别处时改这里
src/
  cli.ts                   命令行入口（build / check / add）
  config.ts                YAML 的 zod schema
  github.ts                GitHub API 客户端（重试 / 并发闸门）
  ipa.ts                   HTTP Range 读远程 IPA 的 Info.plist 与图标
  build.ts                 聚合、去重、排序、写 dist/
  altstore.ts              AltStore v2 数据结构与版本排序
  logic.ts                 纯函数（挑资产 / 版本号 / 摘要），有单测覆盖
  cache.ts                 增量缓存
tools/ts.mjs               让 node 直接跑 .ts 的模块钩子
tools/build-web.mjs        把 web/ 组装进 dist/
.github/workflows/build.yml
```

## 注意

- 源里全是**未签名 IPA**，需要用 SideStore / AltStore 等工具自签安装。
- 部分应用要求 iOS 26+ / 特定 entitlement（例如保留 App Group），签名配置不对会装不上，见各应用自身 README。
- 上游仓库被删/被封（如 `anonymousjav/AvPlayRelease` 已被 GitHub 以 ToS 封禁）时，构建不会中断，
  只会在日志里警告；配置里可加 `enabled: false` 静音。
- 请遵守各应用自己的许可协议，仅自用。
