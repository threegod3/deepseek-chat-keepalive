# DeepSeek 网页端接口记录（2026-11-28 实测）

来源：登录态下在页面上下文抓取 + 站点 bundle 里 grep `/api/v0/` 全量列表，并用真实账号逐条验证。

## 1. 鉴权

| 项 | 值 |
|---|---|
| Token 位置 | `localStorage.userToken` → JSON，取 `value` 或 `token` 字段（64 字符） |
| 请求头 | `Authorization: Bearer <token>` |
| 其他客户端头 | `X-App-Version: 2.0.0`、`x-client-platform: web`、`x-client-version: 2.0.0`、`x-client-locale`（如 `zh_CN`）、`x-client-timezone-offset`（`-new Date().getTimezoneOffset()*60`） |
| Cookie | 同源请求带 `credentials: include` 即可 |

只带 cookie 不带 `Authorization` → `{"code":40003,"msg":"INVALID_TOKEN"}`（HTTP 200）。

## 2. 关键接口

### 会话列表
`GET /api/v0/chat_session/fetch_page?count=50[&lte_cursor.updated_at=<ts>&lte_cursor.pinned=<bool>]`

返回：
```json
{"code":0,"data":{"biz_code":0,"biz_data":{"chat_sessions":[
  {"id":"<uuid>","title":"...","title_type":"WIP","model_type":"default","pinned":false,
   "updated_at":1795846559.443,"seq_id":218009470,"agent":"chat","version":0,
   "is_empty":false,"current_message_id":4,"inserted_at":1795846270.882}],
  "has_more":false}}}
```
* `updated_at` 为 **unix 秒（float）**，是「活跃时间」，也是 7 天过期判定最可能的依据。
* 分页游标 = 上一页最后一条的 `(updated_at, pinned)`。
* 空会话（`is_empty:true`，即没发过消息）不会出现在列表里。

### 会话创建
`POST /api/v0/chat_session/create`，body `{}` → `biz_data.chat_session`（同上字段）。响应里带 `ttl_seconds: 259200`。

### 会话删除
`POST /api/v0/chat_session/delete`，body `{"chat_session_id":"<uuid>"}` → HTTP 200 `code:0`。

### 置顶状态回写（**保活关键**）
`POST /api/v0/chat_session/batch_update_pinned`

```json
{"chat_session_ids":["<uuid>", "..."], "pinned": false}
```
返回：
```json
{"code":0,"data":{"biz_code":0,"biz_data":{
  "updated_chat_sessions":[{"id":"<uuid>","updated_at":1795846632.788}],
  "illegal_chat_session_ids":[],"ignored_chat_session_ids":[]}}}
```
* **不需要 PoW**。
* 用会话当前的 `pinned` 值原样回写，即可刷新 `updated_at`，且 `pinned` 不变、不产生消息、不消耗额度（已实测：`history_messages` 条数不变）。
* 支持批量（一次多个 id）；`updated_chat_sessions` 里逐条回新的 `updated_at`。

### 改标题（不刷新活跃时间）
`POST /api/v0/chat_session/update_title`，body `{"chat_session_id":"<uuid>","title":"..."}`
→ 返回里 `chat_session_updated_at` 仍是旧值。**不能**用来保活，但探测结论有价值（说明只有特定写路径才 bump 活跃时间）。

### 历史消息
`GET /api/v0/chat/history_messages?chat_session_id=<uuid>`

```json
{"code":0,"data":{"biz_code":0,"biz_data":{"chat_messages":[
  {"message_id":1,"parent_id":null,"status":"FINISHED","fragments":[...]},
  {"message_id":2,"parent_id":1,"status":"FINISHED","fragments":[...]}]}}}
```
* `message_id` 为 int，从 1 递增；`parent_id` 构成树。
* 发消息时 `parent_message_id` 取当前叶子（本脚本用 `max(message_id)`）。

### PoW 挑战
`POST /api/v0/chat/create_pow_challenge`，body `{"target_path":"/api/v0/chat/completion"}`

```json
{"algorithm":"DeepSeekHashV1","challenge":"<64 hex>","salt":"<20 hex>",
 "signature":"<64 hex>","difficulty":144000,
 "expire_at":1795846834629,"expire_after":300000,
 "target_path":"/api/v0/chat/completion"}
```

### 发消息
`POST /api/v0/chat/completion`

请求头需带：
* `X-DS-PoW-Response: base64(JSON{algorithm,challenge,salt,answer,signature,target_path})`
* `X-DPP-Bypass-Hook: 1`（站点自己也会带）

body：
```json
{"chat_session_id":"<uuid>","parent_message_id":<int|null>,"model_type":"default",
 "prompt":"1","ref_file_ids":[],"thinking_enabled":false,"search_enabled":false,
 "action":null,"preempt":false}
```

* 不带 PoW 头 → HTTP 200 + `{"code":40300,"msg":"MISSING_HEADER"}`
* 正常 → `200 text/event-stream`，事件依次形如 `ready` / `update_session` / 若干无名增量 / `title` / `close`；读到 `event: close` 即本次生成结束（可以主动断开）。

## 3. PoW（DeepSeekHashV1）

* 站点把求解器编成 wasm 内嵌在懒加载的 JS chunk 里（不是独立 `.wasm` 资源），导出：
  `wasm_solve`, `wasm_deepseek_hash_v1`, `__wbindgen_add_to_stack_pointer`, `__wbindgen_export_0..2`, `memory`
* 调用约定：
  ```js
  const ret = ex.__wbindgen_add_to_stack_pointer(-16);
  const c = alloc(challenge.toLowerCase());   // 64 hex 字符，长度必须偶数
  const p = alloc(`${salt}_${expire_at}_`);   // 前缀
  ex.wasm_solve(ret, c.ptr, c.len, p.ptr, p.len, difficulty);
  const status = new DataView(ex.memory.buffer).getInt32(ret, true);   // 1 = 找到
  const answer = new DataView(ex.memory.buffer).getFloat64(ret + 8, true);
  ex.__wbindgen_add_to_stack_pointer(16);
  ```
* `difficulty` 同时是**搜索上界**（`144000` → 最多试 14.4 万次，实测 25ms 内出解）。
* 前缀固定 `${salt}_${expire_at}_`，挑战 5 分钟内有效（`expire_after: 300000`）。
* `wasm_deepseek_hash_v1` 的输出**不是**标准 `sha3-256`（同输入对比多组变体均不匹配），所以没走「纯 JS 复刻哈希」的路线，而是直接用站点 wasm —— 站点换算法时只要换 wasm 即可。

## 4. 其他抓到的接口（本项目未用）

`auth/ticket`、`chat/continue`、`chat/edit_message`、`chat/regenerate`、`chat/resume_stream`、`chat/status`、`chat/stop_stream`、`chat/message_feedback`、`chat/tts/*`、
`chat_session/delete_all`、`client/settings(/report)`、`client/span`、`download_export_history`、`export_all`、`file/fetch_files`、`file/upload_file`、`file/fork_file_task`、`index/prepare`、`index/query`、`share/*`、`users/*`、`telemetry`。

## 5. 结论：为什么默认走静默通道

| 方案 | 触发 | 刷新 `updated_at` | 消息污染 | 额度 | 需要 PoW |
|---|---|---|---|---|---|
| `batch_update_pinned` 原值回写 | 任意 | ✅ | 无 | 0 | ❌ |
| `completion` 发短消息 | 任意 | ✅ | +1 问 1 答 | 有 | ✅ |
| `update_title` | 任意 | ❌ | 无 | 0 | ❌ |
| 只读 `fetch_page` / `history_messages` | 任意 | ❌ | 无 | 0 | ❌ |
