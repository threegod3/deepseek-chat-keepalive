# 发布指南：GitHub + Greasy Fork

本文是把这个脚本发出去的完整步骤。所有命令假设仓库根目录就是本目录（`dsscript`）。

---

## 0. 上传前检查清单

- [ ] `browser-profile/`、`refs/` **不要提交**（里面是你的登录态和第三方仓库克隆）——`.gitignore` 已经排除，`git status` 里不应出现。
- [ ] `node build.js` 生成最新 `dist/deepseek-keepalive.user.js`，并且 `node --check` 通过。
- [ ] `src/` 里的 `@version` 与 `package.json` / `CHANGELOG.md` 一致。
- [ ] `shots/` 里的截图能正常显示（README 引用了 `shots/v21-auto.png`）。
- [ ] README 里的安装方式、功能描述与实际行为一致。

```bash
node build.js
node --check dist/deepseek-keepalive.user.js
```

---

## 1. 发到 GitHub

### 1.1 建仓库并推送

```bash
cd C:\Users\39455\workspace\dsscript
git init
git add .
git status                 # 确认没有 browser-profile/ 与 refs/
git commit -m "feat: DeepSeek 长对话保活 userscript v2.2.0"
git branch -M main
git remote add origin https://github.com/<你的用户名>/deepseek-chat-keepalive.git
git push -u origin main
```

> 如果推送需要代理（本机 `127.0.0.1:10808`）：
> ```bash
> git -c http.proxy=socks5h://127.0.0.1:10808 -c https.proxy=socks5h://127.0.0.1:10808 push -u origin main
> ```

### 1.2 仓库设置建议

| 项 | 建议值 |
|---|---|
| Repository name | `deepseek-chat-keepalive` |
| Description | `Tampermonkey userscript: keep DeepSeek web conversations active so long threads never expire after 7 days of inactivity` |
| Topics | `tampermonkey`, `userscript`, `deepseek`, `greasyfork`, `browser-extension`, `automation` |
| License | MIT（已放 `LICENSE`） |
| Releases | 打 `v2.2.0` tag，附上 `dist/deepseek-keepalive.user.js` 作为附件，方便别人直接装 |

### 1.3 README 里可回填的链接

README 顶部可以加两行（把 `<user>` 换成你的用户名）：

```markdown
[![GitHub release](https://img.shields.io/github/v/release/<user>/deepseek-chat-keepalive)](https://github.com/<user>/deepseek-chat-keepalive/releases)
```

Greasy Fork 发布后，再补一个安装徽章（把 `NNNN` 换成脚本 id）：

```markdown
[![Install](https://img.shields.io/badge/install-Greasy%20Fork-670000)](https://greasyfork.org/scripts/NNNN)
```

---

## 2. 发到油猴脚本站（Greasy Fork）

[Greasy Fork](https://greasyfork.org/) 是 Tampermonkey / Violentmonkey 用户找脚本的主要站点，装脚本的人大多从这里搜。

### 2.1 注册

用 GitHub 或邮箱在 <https://greasyfork.org/users/new> 注册，然后到账号设置里绑定邮箱（用于找回密码）。

### 2.2 创建脚本

1. 打开 <https://greasyfork.org/scripts/new>（需登录）。
2. 语言选择 **中文（简体）**，也可以之后再加英文翻译。
3. **代码**：直接把 `dist/deepseek-keepalive.user.js` 的全文粘进去（或用它提供的"上传文件/选择文件"）。
   - 这个文件里已经包含了脚本头（`// ==UserScript==`），Greasy Fork 会自动解析。
4. **附加信息**（保存后还能改）：
   - **Script name**：`DeepSeek 长对话保活（7天防过期）`
   - **Description**（简短，会显示在列表里）：
     > 打开 chat.deepseek.com 自动加载会话；默认手动，点按钮才保活。自动模式只处理"即将满 7 天"的会话，逐个串行刷新活跃时间，不发消息、不消耗额度。支持勾选保活名单并保存。
   - **License**：MIT
   - **Category**：`Chat & Instant Messaging`（或 `Utilities`）
   - **Tags / 关键词**：`deepseek`、`保活`、`会话`、`keep-alive`、`7天`（**不要**堆无关关键词，站规禁止）
   - **Homepage / Support URL**：填你的 GitHub 仓库地址（站规允许推广自己的仓库）
5. 保存。首次发布通常几分钟内自动通过，如被标记会在脚本页面上提示原因。

### 2.3 会被自动改写的地方（不用自己加）

Greasy Fork 会**自动**给脚本补上/改写成它自己的地址：

- `@updateURL`、`@downloadURL` → 指向 `https://update.greasyfork.org/scripts/<id>/...user.js`
- 移除 `@installURL`；缺失时补 `@version`、`@namespace`

所以**不要**在脚本头里硬写 GitHub 的 raw 地址当 `@updateURL`——会被覆盖，也容易让人以为要绕过 Greasy Fork 安装（站规不允许"引导用户改用别的下载源"）。GitHub 仓库只作为 Homepage / 源码地址出现即可。

### 2.4 必填的脚本头字段（本站脚本已满足）

| 字段 | 本站取值 | 说明 |
|---|---|---|
| `@name` | DeepSeek 长对话保活（7天防过期） | 必填 |
| `@name:en` | DeepSeek Long-Chat Keep-Alive | 英文界面显示 |
| `@namespace` | `deepseek-keepalive` | **必填**，且以后不要改（改了几百万用户会当成新脚本） |
| `@version` | `2.2.0` | 必填，**每次改代码必须递增** |
| `@description` / `@description:en` | 见文件 | 必填 |
| `@match` | `https://chat.deepseek.com/*` | 决定在哪些页面运行 |
| `@license` | MIT | 显示在脚本页 |
| `@grant` | GM_getValue 等 5 项 | 声明用到的接口 |
| `@noframes` | — | 不在 iframe 里运行 |

### 2.5 以后怎么更新

1. 改代码 → 把 `src/...tpl.js` 的 `@version` 加一（例如 `2.2.1`）→ `node build.js`。
2. GitHub 提交并推送。
3. Greasy Fork 上打开脚本页 → 「更新脚本」（或直接访问 `https://greasyfork.org/scripts/<SCRIPTID>/versions/new`）→ 粘贴新的 `dist/deepseek-keepalive.user.js` 全文 → 保存。
4. 站方会校验版本号必须递增，否则报错。

> Greasy Fork 没有"发布 API"，只有一个表单预填地址（`POST https://greasyfork.org/scripts/<SCRIPTID>/versions/prefill`，参数 `script_version[code]`），登录态下用它可以把代码塞进更新表单，但仍需人工点保存。所以更新是要手动点一次的。

### 2.6 站规要点（避免被下架）

- **代码必须可读**：不能压缩/混淆。本脚本的 82 KB 是正常可读代码，内联的 wasm 只作数据常量，并在注释里写明了来源。
- **描述必须与功能一致**，不能做描述之外的隐藏行为；本脚本不联网、不上报，写在 README 的「隐私」一节即可。
- **不堆关键词、不刷版本**；只在真有改动时才更新。
- **只在自己的账号上操作**，不要写"批量控制别人账号""绕过限制"这类表述——把功能描述成"保持会话活跃、避免长期未使用失效"。
- 脚本体积上限 2 MB（本站 82 KB）。

### 2.7 另一个站（可选）

[OpenUserJS](https://openuserjs.org/) 也收脚本，流程类似（注册 → `New Script` → 粘贴代码）。可以两边都发，互不影响。

---

## 3. 装脚本的人需要注意的一件事

Chrome 138+ / Edge 默认关闭第三方用户脚本执行：装完 Tampermonkey 后，进 `chrome://extensions` → Tampermonkey「详情」→ 打开 **允许用户脚本 / Allow user scripts**。建议把这条写进脚本描述，能省掉大量"装了没反应"的反馈。

---

## 4. 发布文案（可直接复制）

**简短描述**

> 防止 DeepSeek 网页端的长对话因为长期不活跃在 7 天后失效。默认手动模式，点一下才动作；自动模式只处理"即将满 7 天"的会话，逐个串行刷新，不发消息、不消耗额度。支持勾选保活名单，新会话自动加入。

**详细描述**

> 打开 chat.deepseek.com 后面板会出现在右下角，自动读取 7 天内的会话列表。
>
> - **手动（默认）**：点「立即保活」才执行，保活名单内的会话逐个刷新。
> - **自动**：只处理距上次活动 ≥ 6 天（可调）的会话，进页面延迟几秒跑一轮，后台每分钟检查一次。严格串行，默认间隔 2.5 秒，随时可停止。
> - **两种方式**：默认静默刷新（只更新会话活跃时间，不发消息、不耗额度）；也可切换为真的发一句 `1`。
> - **保活名单**：默认勾选全部 7 天内的会话，可逐条取消后保存；新会话自动进入名单。
> - **可隐藏**：点「隐藏」面板从页面彻底消失，`Alt+Shift+D` 召回。
>
> 隐私：脚本不向任何第三方发送数据，只使用你浏览器里已登录的会话访问 chat.deepseek.com。
> 说明：「7 天」是社区观察到的行为，站点无公开文档保证；本脚本只能让会话保持活跃，不能复活已经失效的对话。

**标签**

`deepseek` `keep-alive` `会话保活` `7天` `chat` `会话管理`
