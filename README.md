# DeepSeek 长对话保活（7 天防过期）

> 一个 Tampermonkey / Violentmonkey 用户脚本：在你快忘记某个对话之前，帮它"活动一下"，避免长期不活跃的会话在 7 天后无法继续使用。

打开 `chat.deepseek.com` 就自动加载会话列表。**默认手动模式**，点「立即保活」才动作；切到自动模式后，只处理"**还没满 7 天、但马上要满 7 天**"的会话，并且**逐个串行**执行（不并发，避免触发风控）。

中文 | [English](README.en.md)

![面板](shots/v21-auto.png)

## 特性

- **两种模式**：手动（默认）/ 自动，设一次就一直沿用。
- **只保快到期的**：自动模式命中"距上次活动 ≥ 7 − 提前天数"（默认 6 天）的会话；手动模式保活名单内全部会话。
- **串行不并发**：一会话一请求，默认间隔 2.5 秒（可调 1–60 秒）+ 随机抖动，随时可「停止」。
- **两种保活方式**：
  - **静默刷新（默认）**：只刷新会话的活跃时间，**不发消息、不产生对话、不消耗额度**；
  - 发一条短消息：真的发一句 `1` 并收到回复，走站点自己的 PoW 校验（脚本内联了求解器）。
- **可保存的保活名单**：默认包含 7 天内所有会话且全部勾选，可逐条取消；**新会话默认自动加入名单**。
- **列表自动增量同步**：新建/切换对话后约 4 秒自动更新；后台标签页按设定间隔静默刷新。
- **完全隐藏**：面板可一键从页面彻底消失（`Alt+Shift+D` 或油猴菜单召回），隐藏状态跨刷新保持。
- **效率**：只拉 7 天内的会话（列表按活跃时间倒序，通常 1 个请求就够）；名单稀疏存储；列表最多渲染 300 行；单行勾选不重建列表。

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey）。
2. 打开 [`dist/deepseek-keepalive.user.js`](dist/deepseek-keepalive.user.js)，点「Raw」——Tampermonkey 会弹出安装页；
   或把该文件拖进浏览器窗口。
3. 打开 <https://chat.deepseek.com/>，右下角出现「DeepSeek 保活」面板即安装成功。

> Chrome 138+ / Edge 需要给 Tampermonkey 开启「允许用户脚本」（扩展详情页里的开关），否则脚本不会运行。

也可以用 Greasy Fork 安装（发布后）：见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

## 用法

| 操作 | 说明 |
|---|---|
| 手动 / 自动 | 顶部开关。手动＝点按钮才跑；自动＝进页面延迟几秒自动跑一轮，之后每分钟检查"有没有会话进入保活窗口" |
| 立即保活 | 按当前名单保活；运行中显示 `第 3/19 个 · 标题`，可点「停止」 |
| 刷新列表 | 立即重新拉一次会话列表 |
| 保活名单 | 点行切换勾选 → 点「保存」；之后自动/手动都按保存后的名单执行 |
| 隐藏 | 面板彻底消失（页面看起来就是原版 DeepSeek）；`Alt+Shift+D` 或油猴菜单「显示面板」召回 |
| 设置 | 提前天数、保活方式、串行间隔、自动启动延迟、列表刷新间隔 |
| 日志 | 折叠区，记录每一步动作与失败原因 |

油猴菜单里也有：`立即保活一次` / `切换 手动·自动` / `彻底隐藏面板` / `展开·收起面板` / `重置设置`。

## 工作原理

DeepSeek 网页端每个会话都有 `updated_at`（最后活跃时间），会话列表按它排序。脚本做两件事：

1. 读会话列表，算出 7 天内的会话以及它们各自还有多久到期；
2. 对命中的会话逐个发出一次"活动"请求：
   - **静默方式**：`POST /api/v0/chat_session/batch_update_pinned`，把该会话**当前的置顶状态原样回写**。服务端会刷新这个会话的 `updated_at`，但置顶状态、消息内容都不变——**不新增消息，不消耗额度**；
   - **发消息方式**：`POST /api/v0/chat/completion`，先取 PoW 挑战并用内联的 wasm 求解，再发一条 `1`，读到 `event: close` 即结束。

接口细节、字段、PoW 调用约定都记在 [docs/REVERSE-NOTES.md](docs/REVERSE-NOTES.md)。

## 常见问题

**会不会给我的对话里塞满消息？**
默认的静默方式不会产生任何消息。只有你把「保活方式」切成「发一条短消息」时才会写进对话。

**会消耗额度/次数吗？**
静默方式不消耗；发消息方式会正常消耗一次对话额度。

**会不会被风控？**
脚本严格串行，默认每 2.5 秒一个会话并带随机抖动，不会并发轰炸。仍建议把提前天数设成 1–2 天，把动作摊平到几天里。

**电脑关了还会保活吗？**
不会。用户脚本只在 `chat.deepseek.com` 页面里运行；连续 7 天不开浏览器/不开这个站点，脚本没有机会执行。建议每天开着浏览器时顺手打开一次 DeepSeek 标签页。

**面板会挡住页面吗？**
会占右下角一小块，标题栏可拖动；点「隐藏」就彻底不渲染了（`display:none`）。

**保活后会话跑到列表最上面了？**
是的，`updated_at` 一变排序就变，任何保活手段都一样。默认只动快到期的那些，影响面最小。

**站点改版了怎么办？**
静默方式只依赖一个接口，通常不受影响；发消息方式依赖站点 PoW 算法，若报 `PoW 求解失败`，替换 `research/sha3.wasm` 后 `node build.js` 即可。

## 隐私

- 脚本**不向任何第三方发送数据**，没有统计、没有远端上报。
- 只用你自己浏览器里已登录的会话（读取页面 `localStorage` 里的 `userToken` 作为请求头），请求都发往 `chat.deepseek.com`。
- 设置与名单存在 Tampermonkey 的脚本存储里（`dska2.*`），不上传。

## 开发

```bash
node build.js          # 把 src/*.tpl.js + research/sha3.wasm 打包成 dist/*.user.js
node --check dist/deepseek-keepalive.user.js
```

```
├─ dist/deepseek-keepalive.user.js   # 发布产物（内联了 PoW wasm）
├─ src/deepseek-keepalive.tpl.js     # 源码（占位符 __POW_WASM_B64__）
├─ build.js                          # 构建脚本（含语法检查）
├─ research/sha3.wasm                # DeepSeekHashV1 求解器
├─ research/probes/                  # 反推 PoW 时的实验脚本
├─ docs/REVERSE-NOTES.md             # 接口与 PoW 记录
├─ docs/PUBLISHING.md                # 发布到 GitHub / Greasy Fork 的步骤
├─ tools/                            # 真机调试工具（PowerShell，Windows）
└─ shots/                            # 截图
```

## 已知限制

1. 需要在浏览器里打开过 `chat.deepseek.com`，且浏览器处于运行状态。
2. "7 天过期"是社区观察到的行为，站点没有公开文档保证；脚本只能让会话保持活跃，不能复活已经失效的对话。
3. 静默方式依赖 `batch_update_pinned` 会刷新活跃时间这一行为；若将来服务端改动，脚本的复核会显示「已刷新 0 个」，此时切到「发消息」方式即可。
4. 只处理 `chat.deepseek.com` 网页端，不涉及 App / API。

## 许可

[MIT](LICENSE)。与 DeepSeek 官方无关，属第三方个人项目。

## 相关文档

- [CHANGELOG.md](CHANGELOG.md) — 每个版本改了什么
- [docs/PUBLISHING.md](docs/PUBLISHING.md) — 发到 GitHub / Greasy Fork 的步骤与文案
- [docs/REVERSE-NOTES.md](docs/REVERSE-NOTES.md) — 接口、字段与 PoW 记录（维护用）

## 致谢

- [XiDee233/deepseekpro](https://github.com/XiDee233/deepseekpro)：网页端私有接口清单、PoW 求解流程与 `userToken` 读取方式的重要参考。
- [cinebee111lagom/llm-prompt-queue](https://github.com/cinebee111lagom/llm-prompt-queue)：DeepSeek 页面自动化思路参考。
