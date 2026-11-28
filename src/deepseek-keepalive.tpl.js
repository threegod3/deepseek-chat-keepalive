// ==UserScript==
// @name         DeepSeek 长对话保活（7天防过期）
// @name:en      DeepSeek Long-Chat Keep-Alive
// @namespace    deepseek-keepalive
// @version      2.2.0
// @description  打开 DeepSeek 自动加载会话；默认手动模式，点按钮才保活。自动模式会把“即将满 7 天”的会话逐个（不并发）保活。支持勾选保活名单并保存，新会话默认加入名单。
// @description:en Keep DeepSeek conversations alive before the 7-day inactivity limit. Manual by default; auto mode refreshes only conversations about to expire, one by one (no concurrency). Supports a saved per-conversation allow-list.
// @author       YG
// @license      MIT
// @match        https://chat.deepseek.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        unsafeWindow
// ==/UserScript==

(function () {
  'use strict';

  const NS = 'dska2';
  const VERSION = '2.2.0';
  const DAY = 86400;
  const LIFE_DAYS = 7;            // 会话生命周期（天）

  const API = {
    fetchPage: '/api/v0/chat_session/fetch_page',
    pin: '/api/v0/chat_session/batch_update_pinned',
    history: '/api/v0/chat/history_messages',
    pow: '/api/v0/chat/create_pow_challenge',
    completion: '/api/v0/chat/completion',
    currentUser: '/api/v0/users/current',
  };

  // DeepSeekHashV1 求解器（构建时内联，来源：DeepSeek 网页端 chat.deepseek.com 的
  // sha3-wasm 模块，26 KB WebAssembly，仅用于在本地计算 PoW 答案）。
  // 以 base64 常量分块内联，避免额外网络请求与 @require 依赖；这是数据而非业务代码。
  const POW_WASM_B64 = [
    __POW_WASM_CHUNKS__
  ].join('');

  // ======================= 配置 =======================
  const DEFAULTS = {
    mode: 'manual',        // manual | auto
    action: 'touch',       // touch=静默刷新活跃时间 | message=真的发一条短消息
    lookaheadDays: 1,      // 自动模式：提前几天动手（7-1=6 天时触发）
    intervalMs: 2500,      // 每个会话之间的间隔（串行，防风控）
    autoDelaySec: 8,       // 自动模式：进页面后延迟多少秒开始
    listRefreshSec: 180,   // 列表静默增量刷新间隔（秒）；新建/切换对话还会立即触发一次
    hidden: false,         // 彻底隐藏面板（Alt+Shift+D 或油猴菜单可恢复）
    panelOpen: true,
    panelPos: null,        // {left, top}
  };

  const store = {
    get(k, d) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(`${NS}.${k}`, undefined);
          return v === undefined ? d : v;
        }
        const raw = localStorage.getItem(`${NS}.${k}`);
        return raw === null ? d : JSON.parse(raw);
      } catch (e) { return d; }
    },
    set(k, v) {
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(`${NS}.${k}`, v); return; }
        localStorage.setItem(`${NS}.${k}`, JSON.stringify(v));
      } catch (e) { /* ignore */ }
    },
  };

  const cfg = Object.assign({}, DEFAULTS, store.get('cfg', {}));
  if (cfg.mode !== 'auto') cfg.mode = 'manual';
  if (cfg.action !== 'message') cfg.action = 'touch';
  delete cfg.selection;   // v2.0 遗留字段，已迁到独立稀疏键

  // 名单只存“被取消勾选”的 id（稀疏集合）：默认勾选，新会话天然勾选，
  // 存储体积与会话总量无关，只与用户手动取消的数量有关。
  const unchecked = new Set(Array.isArray(store.get('sel', null)) ? store.get('sel', []) : []);
  (function migrateSelection() {
    const legacy = store.get('cfg', null);
    if (legacy && legacy.selection && typeof legacy.selection === 'object') {
      for (const [id, on] of Object.entries(legacy.selection)) if (on === false) unchecked.add(id);
      store.set('sel', Array.from(unchecked));
    }
  }());

  const saveCfg = () => store.set('cfg', cfg);
  const writeSelection = () => store.set('sel', Array.from(unchecked));

  // ======================= 状态 =======================
  const state = {
    sessions: [],
    loading: false,
    running: false,
    abort: false,
    dirty: false,          // 名单有未保存改动
    progress: { total: 0, done: 0, current: '' },
    notice: '',
    noticeAt: 0,
    warnMsg: '',
    warnAt: 0,
    noteTone: 'idle',      // idle | work | ok | warn | err
    logs: [],
    lastRunAt: store.get('lastRunAt', 0),
    lastSummary: store.get('lastSummary', ''),
  };

  function log(msg) {
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    state.logs.push(`[${t}] ${msg}`);
    if (state.logs.length > 150) state.logs.splice(0, state.logs.length - 150);
    paintLogs();
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ======================= 账号 / 请求 =======================
  function pageWin() {
    try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow; } catch (e) { /* ignore */ }
    return window;
  }

  function readToken() {
    const w = pageWin();
    let raw = null;
    try { raw = w.localStorage.getItem('userToken') || localStorage.getItem('userToken'); } catch (e) { /* ignore */ }
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      if (typeof p === 'string') return p || null;
      if (p && typeof p === 'object') return p.value || p.token || p.accessToken || null;
    } catch (e) { /* raw */ }
    return raw === 'null' ? null : raw;
  }

  function clientHeaders(extra) {
    const tok = readToken();
    if (!tok) throw new Error('未登录或登录态尚未就绪');
    const locale = (document.documentElement.lang || navigator.language || 'zh_CN').replace('-', '_');
    return Object.assign({
      Authorization: `Bearer ${tok}`,
      'X-App-Version': '2.0.0',
      'x-client-platform': 'web',
      'x-client-version': '2.0.0',
      'x-client-locale': locale,
      'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
    }, extra || {});
  }

  async function apiJson(path, opts) {
    const o = opts || {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(o.timeoutMs) || 20000);
    const init = {
      method: o.method || 'GET',
      credentials: 'include',
      signal: ctrl.signal,
      headers: clientHeaders(Object.assign(
        { accept: '*/*' },
        o.body !== undefined ? { 'content-type': 'application/json' } : {},
        o.headers || {}
      )),
    };
    if (o.body !== undefined) init.body = JSON.stringify(o.body);
    let res;
    let text;
    try {
      res = await fetch(path, init);
      text = await res.text();
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('请求超时（20s）');
      throw e;
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* keep text */ }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(text || '').slice(0, 160)}`);
    if (json && json.code && json.code !== 0) throw new Error(`code=${json.code} ${json.msg || ''}`);
    if (json && json.data && json.data.biz_code && json.data.biz_code !== 0) {
      throw new Error(`biz_code=${json.data.biz_code} ${json.data.biz_msg || ''}`);
    }
    return json;
  }

  // ======================= 会话列表 =======================
  function normalize(raw) {
    const up = Number(raw && raw.updated_at);
    return {
      id: raw && raw.id,
      title: (raw && raw.title) || '(无标题对话)',
      updatedAt: Number.isFinite(up) ? up : 0,
      pinned: !!(raw && raw.pinned),
      isEmpty: !!(raw && raw.is_empty),
    };
  }

  // 只取“7 天内”的会话：列表按活跃时间倒序，所以一旦整页都过期就停止翻页。
  // 会话总量再大，通常 1 页（50 条）就够；页数上限兜底，避免异常情况下狂翻。
  const MAX_PAGES = 8;
  async function listSessions() {
    const out = [];
    let cursor = null;
    let pages = 0;
    const cutoff = Date.now() / 1000 - LIFE_DAYS * DAY - 3600;   // 7 天 + 1 小时缓冲
    let truncated = false;
    while (pages < MAX_PAGES) {
      pages += 1;
      const q = new URLSearchParams({ count: '50' });
      if (cursor) {
        if (cursor.updatedAt) q.set('lte_cursor.updated_at', String(cursor.updatedAt));
        q.set('lte_cursor.pinned', String(cursor.pinned));
      }
      const j = await apiJson(`${API.fetchPage}?${q.toString()}`);
      const bd = (j && j.data && j.data.biz_data) || {};
      const arr = bd.chat_sessions || [];
      if (!arr.length) break;
      let freshInPage = 0;
      let pinnedInPage = 0;
      for (const raw of arr) {
        const s = normalize(raw);
        if (s.pinned) pinnedInPage += 1;
        if (s.updatedAt && s.updatedAt >= cutoff) { out.push(s); freshInPage += 1; }
      }
      if (!bd.has_more) break;
      // 整页都过期且没有置顶会话 → 后面的只会更旧，收工
      if (!freshInPage && !pinnedInPage) break;
      const last = normalize(arr[arr.length - 1]);
      if (!last.updatedAt) break;
      cursor = { updatedAt: last.updatedAt, pinned: last.pinned };
      if (pages >= MAX_PAGES) truncated = true;
    }
    return { sessions: out, pages, truncated };
  }

  async function fetchHistory(sessionId) {
    const j = await apiJson(`${API.history}?chat_session_id=${encodeURIComponent(sessionId)}`, {
      headers: { accept: 'application/json' },
    });
    const bd = (j && j.data && j.data.biz_data) || (j && j.data) || {};
    const msgs = bd.chat_messages || [];
    const ids = msgs.map((m) => Number(m.message_id)).filter((n) => Number.isFinite(n));
    return { count: msgs.length, lastId: ids.length ? Math.max.apply(null, ids) : null };
  }

  // ======================= 动作 A：静默刷新活跃时间（单条） =======================
  async function touchOne(session) {
    const j = await apiJson(API.pin, {
      method: 'POST',
      body: { chat_session_ids: [session.id], pinned: !!session.pinned },
    });
    const bd = (j && j.data && j.data.biz_data) || {};
    const hit = (bd.updated_chat_sessions || []).find((x) => x.id === session.id);
    if (hit) return { ok: true, updatedAt: Number(hit.updated_at) || null };
    if ((bd.illegal_chat_session_ids || []).includes(session.id)) throw new Error('服务端拒绝（illegal）');
    if ((bd.ignored_chat_session_ids || []).includes(session.id)) throw new Error('服务端忽略（ignored）');
    throw new Error('服务端未返回该会话');
  }

  // ======================= 动作 B：发一条短消息（单条，含 PoW） =======================
  let powPromise = null;
  function getPowExports() {
    if (!powPromise) {
      powPromise = (async () => {
        const bin = atob(POW_WASM_B64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const { instance } = await WebAssembly.instantiate(bytes, {});
        return instance.exports;
      })();
    }
    return powPromise;
  }

  async function solvePow(ch) {
    const ex = await getPowExports();
    const mem = ex.memory;
    const enc = new TextEncoder();
    const alloc = (str) => {
      const b = enc.encode(str);
      const p = ex.__wbindgen_export_0(b.length, 1);
      new Uint8Array(mem.buffer).set(b, p);
      return { p, len: b.length };
    };
    const ret = ex.__wbindgen_add_to_stack_pointer(-16);
    let status = 0;
    let answer = 0;
    try {
      const c = alloc(String(ch.challenge).toLowerCase());
      const p = alloc(`${ch.salt}_${ch.expire_at}_`);
      ex.wasm_solve(ret, c.p, c.len, p.p, p.len, Number(ch.difficulty));
      const dv = new DataView(mem.buffer);
      status = dv.getInt32(ret, true);
      answer = dv.getFloat64(ret + 8, true);
    } finally {
      ex.__wbindgen_add_to_stack_pointer(16);
    }
    if (status !== 1 || !Number.isFinite(answer)) throw new Error('PoW 求解失败（算法可能已更新）');
    return answer;
  }

  async function makePowHeader(targetPath) {
    const j = await apiJson(API.pow, { method: 'POST', body: { target_path: targetPath } });
    const ch = j && j.data && j.data.biz_data && j.data.biz_data.challenge;
    if (!ch) throw new Error('拿不到 PoW 挑战');
    const answer = await solvePow(ch);
    return btoa(JSON.stringify({
      algorithm: ch.algorithm,
      challenge: ch.challenge,
      salt: ch.salt,
      answer,
      signature: ch.signature,
      target_path: targetPath,
    }));
  }

  async function sendMessage(session) {
    const hist = await fetchHistory(session.id);
    const powHeader = await makePowHeader(API.completion);
    const ctrl = new AbortController();
    const guard = setTimeout(() => ctrl.abort(), 150000);
    let res;
    try {
      res = await fetch(API.completion, {
        method: 'POST',
        credentials: 'include',
        signal: ctrl.signal,
        headers: clientHeaders({
          'content-type': 'application/json',
          'X-DPP-Bypass-Hook': '1',
          'X-DS-PoW-Response': powHeader,
        }),
        body: JSON.stringify({
          chat_session_id: session.id,
          parent_message_id: hist.lastId,
          model_type: 'default',
          prompt: '1',
          ref_file_ids: [],
          thinking_enabled: false,
          search_enabled: false,
          action: null,
          preempt: false,
        }),
      });
    } catch (e) {
      clearTimeout(guard);
      if (e && e.name === 'AbortError') throw new Error('发消息超时');
      throw e;
    }
    try {
      return await drainCompletion(res);
    } finally {
      clearTimeout(guard);
    }
  }

  async function drainCompletion(res) {
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 140)}`);
    if (ctype.includes('application/json')) {
      const j = JSON.parse(await res.text());
      const code = (j && j.code) || (j && j.data && j.data.biz_code);
      if (code) throw new Error(`被拒 code=${code}`);
      return { ok: true };
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const deadline = Date.now() + 90000;
    try {
      while (Date.now() < deadline) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (/event:\s*close/.test(buf)) break;
        if (buf.length > 3000000) break;
      }
    } finally {
      try { await reader.cancel(); } catch (e) { /* ignore */ }
    }
    return { ok: true };
  }

  // ======================= 名单 =======================
  // 只记录“取消勾选”的 id（Set），默认全选、新会话天然勾选；存储量与总量无关。
  const isSelected = (id) => !unchecked.has(id);

  function setSelected(id, on) {
    if (on) unchecked.delete(id);
    else unchecked.add(id);
    state.dirty = true;
  }

  function saveSelection() {
    // 清掉已经不存在的会话 id，避免稀疏集合无限增长
    const alive = new Set(state.sessions.map((s) => s.id));
    let pruned = 0;
    for (const id of Array.from(unchecked)) {
      if (!alive.has(id)) { unchecked.delete(id); pruned += 1; }
    }
    writeSelection();
    state.dirty = false;
    const listIds = state.sessions.filter(inList).map((s) => s.id);
    const offInList = listIds.filter((id) => unchecked.has(id)).length;
    log(`名单已保存：7 天内共 ${listIds.length} 个，勾选 ${listIds.length - offInList} 个，取消 ${offInList} 个${pruned ? `，清理失效 ${pruned} 个` : ''}`);
    flash('名单已保存', 'ok');
    refreshListUI();
  }

  // ======================= 目标筛选 =======================
  const ageDays = (ts) => (ts ? (Date.now() / 1000 - ts) / DAY : Infinity);
  const triggerDays = () => Math.max(0, LIFE_DAYS - (Number(cfg.lookaheadDays) || 0));

  function inList(s) {           // 列表范围：7 天内的会话
    return s && !s.isEmpty && ageDays(s.updatedAt) < LIFE_DAYS;
  }
  function isDue(s) {            // 即将满 7 天
    const a = ageDays(s.updatedAt);
    return a >= triggerDays() && a < LIFE_DAYS;
  }

  // 手动：保活“名单内 7 天内的全部会话”
  // 自动：只保活“名单内、即将满 7 天”的会话
  function pickTargets(trigger) {
    const base = state.sessions.filter(inList).filter((s) => isSelected(s.id));
    const list = trigger === 'auto' ? base.filter(isDue) : base;
    return list.sort((a, b) => a.updatedAt - b.updatedAt);
  }

  function fmtAge(ts) {
    const a = ageDays(ts);
    if (!Number.isFinite(a)) return '未知';
    if (a < 1) return `${Math.max(1, Math.round(a * 24))} 小时`;
    return `${a.toFixed(1)} 天`;
  }

  // ======================= 保活主流程（严格串行） =======================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function run(trigger) {
    if (state.running) return;
    if (!readToken()) { flash('还没登录，稍后自动重试', 'warn'); return; }
    state.running = true;
    state.abort = false;
    state.noteTone = 'work';
    // 看门狗：任何意外都不允许永久卡在“运行中”
    const watchdog = setTimeout(() => {
      if (state.running) {
        log('看门狗触发：本次保活超时，已强制结束');
        state.abort = true;
      }
    }, 30 * 60000);

    try {
      // 每次开跑前先静默同步一次列表，保证“刚新建的会话”也在名单里
      state.noteTone = 'work';
      state.progress = { total: 0, done: 0, current: '同步会话列表…' };
      if (ui) render();
      await refreshList(true);
      const targets = pickTargets(trigger);
      state.progress = { total: targets.length, done: 0, current: '' };
      if (!targets.length) {
        const base = state.sessions.filter(inList).filter((s) => isSelected(s.id));
        if (!base.length) flash('没有可保活的会话（7 天内名单为空）', 'ok');
        else if (trigger === 'auto') flash(`自动模式：${base.length} 个所选会话都还没到“即将满 7 天”，暂不动作`, 'ok');
        else flash('没有可保活的会话', 'ok');
        return;
      }
      log(`${trigger === 'auto' ? '自动' : '手动'}保活开始：${targets.length} 个（方式：${cfg.action === 'message' ? '发短消息' : '静默刷新'}，串行间隔 ${(cfg.intervalMs / 1000).toFixed(1)}s）`);

      const okIds = [];
      const failIds = [];
      for (let i = 0; i < targets.length; i += 1) {
        if (state.abort) { log('已手动停止'); break; }
        const s = targets[i];
        state.progress = { total: targets.length, done: i, current: s.title };
        render();
        try {
          if (cfg.action === 'message') await sendMessage(s);
          else await touchOne(s);
          okIds.push(s.id);
          s.updatedAt = Date.now() / 1000;   // 本地乐观更新，避免重复处理
        } catch (e) {
          failIds.push(s.id);
          log(`× ${s.title} — ${String(e && e.message || e)}`);
        }
        state.progress = { total: targets.length, done: i + 1, current: s.title };
        render();
        if (i < targets.length - 1 && !state.abort) {
          await sleep(Number(cfg.intervalMs || 2500) + Math.floor(Math.random() * 600));
        }
      }

      state.lastRunAt = Date.now();
      store.set('lastRunAt', state.lastRunAt);
      if (trigger === 'auto') state.lastAutoAt = Date.now();
      const summary = `成功 ${okIds.length} 个${failIds.length ? `，失败 ${failIds.length} 个` : ''}`;
      state.lastSummary = summary;
      store.set('lastSummary', summary);
      log(`${trigger === 'auto' ? '自动' : '手动'}保活完成：${summary}`);
      flash(summary, failIds.length ? 'warn' : 'ok');
      await refreshList(true);
    } catch (e) {
      flash(`出错：${String(e && e.message || e)}`, 'err');
      log(`出错：${String(e && e.message || e)}`);
    } finally {
      clearTimeout(watchdog);
      state.running = false;
      state.progress.current = '';
      render();
    }
  }

  async function refreshList(silent) {
    if (state.loading) return;      // 防重入：静默刷新与手动刷新可能撞车
    state.loading = true;
    if (!silent) render();
    try {
      const res = await listSessions();
      const all = res.sessions;
      const prev = state.sessions;
      state.sessions = all;
      // 清理已不存在的会话 id（只清内存，保存名单时再落盘）
      const alive = new Set(all.map((s) => s.id));
      for (const id of Array.from(unchecked)) if (!alive.has(id)) unchecked.delete(id);

      if (silent) {
        // 静默：只在数量变化时留一行日志，不动 notice，不打断用户
        if (all.length !== prev.length) log(`会话列表已更新：${all.length} 个（7 天内）`);
      } else {
        log(`已加载 ${all.length} 个会话${res.pages > 1 ? `（翻页 ${res.pages} 次）` : ''}${res.truncated ? '，已达扫描上限' : ''}`);
        flash(`已加载 ${all.length} 个会话`, 'idle');
      }
    } catch (e) {
      if (!silent) flash(`读取会话失败：${String(e && e.message || e)}`, 'err');
    } finally {
      state.loading = false;
      listSig = '';
      if (!silent) render(); else refreshListUI();
    }
  }

  function flash(msg, tone) {
    state.notice = msg;
    state.noticeAt = Date.now();
    state.noteTone = tone || 'idle';
    render();
  }

  // 自动模式下给一个“活着”的倒计时：下一个会话还有多久进入保活窗口
  function autoStatusText() {
    const base = state.sessions.filter(inList).filter((s) => isSelected(s.id));
    if (!base.length) return '自动 · 名单内暂无 7 天内的会话';
    const upcoming = base
      .map((s) => ({ s, left: triggerDays() - ageDays(s.updatedAt) }))
      .sort((a, b) => a.left - b.left)[0];
    if (!upcoming) return '自动 · 待命中';
    if (upcoming.left <= 0) return '自动 · 已达条件，稍后自动开始';
    const hrs = upcoming.left * 24;
    const txt = hrs >= 1 ? `约 ${hrs.toFixed(1)} 小时后` : `约 ${Math.max(1, Math.round(hrs * 60))} 分钟后`;
    return `自动 · 下一个到期「${upcoming.s.title}」${txt}`;
  }

  // ======================= 面板 =======================
  let ui = null;
  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap {
  --blue: #2563eb;
  --blue-soft: rgba(37, 99, 235, .10);
  --ink: #12253f;
  --muted: #607a99;
  --glass: linear-gradient(155deg, rgba(255,255,255,.86), rgba(234,244,255,.72) 55%, rgba(226,238,255,.66));
  width: 356px;
  max-height: calc(100vh - 34px);
  display: flex;
  flex-direction: column;
  font: 12px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  color: var(--ink);
  background: var(--glass);
  border: 1px solid rgba(255,255,255,.9);
  border-radius: 20px;
  box-shadow: 0 18px 48px rgba(23,66,138,.20), 0 2px 10px rgba(23,66,138,.10), inset 0 1px 0 rgba(255,255,255,.95);
  backdrop-filter: blur(22px) saturate(170%);
  -webkit-backdrop-filter: blur(22px) saturate(170%);
  overflow: hidden;
  position: relative;
}
.wrap::before {
  content: ""; position: absolute; inset: -40% -20% auto -30%; height: 190px;
  background: radial-gradient(closest-side, rgba(96,165,250,.55), rgba(96,165,250,0) 72%);
  filter: blur(6px); pointer-events: none;
}
.wrap::after {
  content: ""; position: absolute; right: -30%; bottom: -55%; width: 240px; height: 240px;
  background: radial-gradient(closest-side, rgba(147,197,253,.5), rgba(147,197,253,0) 70%);
  pointer-events: none;
}
.hd { position: relative; display: flex; align-items: center; gap: 8px; padding: 11px 13px 9px; cursor: move; flex: 0 0 auto; }
.logo { width: 20px; height: 20px; border-radius: 7px; background: linear-gradient(150deg, #60a5fa, #2563eb);
  box-shadow: 0 4px 10px rgba(37,99,235,.35), inset 0 1px 0 rgba(255,255,255,.6); flex: 0 0 auto; }
.ttl { font-weight: 650; font-size: 12.5px; letter-spacing: .2px; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 0 3px rgba(56,189,248,.18); }
.dot.work { background: #f59e0b; box-shadow: 0 0 0 3px rgba(245,158,11,.18); animation: pulse 1.1s infinite; }
.dot.err { background: #ef4444; box-shadow: 0 0 0 3px rgba(239,68,68,.18); }
@keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
.hd .sp { flex: 1 1 auto; }
.mini { border: 0; background: transparent; color: var(--muted); font-size: 13px; cursor: pointer; padding: 2px 4px; border-radius: 6px; }
.mini:hover { background: rgba(37,99,235,.08); color: var(--blue); }
.bd { position: relative; padding: 0 13px 12px; flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; }
.bd.hide { display: none; }

.seg { position: relative; display: flex; padding: 3px; margin-bottom: 10px;
  background: rgba(255,255,255,.6); border: 1px solid rgba(37,99,235,.14); border-radius: 12px;
  box-shadow: inset 0 1px 2px rgba(23,66,138,.06); }
.seg .pill { position: absolute; top: 3px; bottom: 3px; width: calc(50% - 3px); border-radius: 9px;
  background: linear-gradient(160deg, #3b82f6, #2563eb); box-shadow: 0 4px 12px rgba(37,99,235,.32);
  transition: transform .22s cubic-bezier(.4,.2,.2,1); }
.seg.auto .pill { transform: translateX(100%); }
.seg button { position: relative; flex: 1 1 0; border: 0; background: transparent; font: inherit; font-weight: 600;
  color: var(--muted); padding: 6px 0; cursor: pointer; border-radius: 9px; }
.seg button.on { color: #fff; }
.seg.locked { opacity: .75; }
.seg.locked .pill { background: linear-gradient(160deg, #93b4f0, #7396e4); }
.seg button[disabled] { cursor: default; }

.cta { display: flex; gap: 8px; }
.btn { border: 1px solid rgba(37,99,235,.16); background: rgba(255,255,255,.72); color: var(--ink);
  font: inherit; font-weight: 600; padding: 8px 10px; border-radius: 12px; cursor: pointer; flex: 1 1 0;
  transition: transform .12s ease, box-shadow .2s ease, background .2s ease; }
.btn:hover { background: #fff; box-shadow: 0 6px 16px rgba(37,99,235,.15); }
.btn:active { transform: translateY(1px); }
.btn.primary { border: 0; color: #fff; background: linear-gradient(155deg, #4f8bff, #2563eb);
  box-shadow: 0 8px 20px rgba(37,99,235,.32), inset 0 1px 0 rgba(255,255,255,.35); }
.btn.primary:hover { box-shadow: 0 10px 24px rgba(37,99,235,.42), inset 0 1px 0 rgba(255,255,255,.4); }
.btn[disabled] { opacity: .55; cursor: default; box-shadow: none; }
.btn.stop { flex: 0 0 84px; border-color: rgba(239,68,68,.3); color: #dc2626; }

.note { margin: 9px 2px 8px; font-size: 11.5px; color: var(--muted); min-height: 16px; display: flex; align-items: center; gap: 6px; }
.note.ok { color: #0f766e; } .note.warn { color: #b45309; } .note.err { color: #b91c1c; } .note.work { color: var(--blue); }

.bar { height: 3px; border-radius: 3px; background: rgba(37,99,235,.12); overflow: hidden; margin: 0 2px 9px; }
.bar > i { display: block; height: 100%; width: 0; border-radius: 3px; background: linear-gradient(90deg, #60a5fa, #2563eb);
  transition: width .25s ease; }

.lhd { display: flex; align-items: center; gap: 6px; margin: 2px 0 6px; }
.lhd .lb { font-size: 11.5px; font-weight: 650; color: var(--ink); }
.lhd .cnt { font-size: 11px; color: var(--muted); }
.lhd .sp { flex: 1 1 auto; }
.link { border: 0; background: transparent; color: var(--blue); font: inherit; font-size: 11px; cursor: pointer; padding: 2px 4px; border-radius: 6px; }
.link:hover { background: var(--blue-soft); }
.link.save { font-weight: 650; }
.link.save.dirty { background: var(--blue-soft); }

.list { max-height: min(232px, 30vh); overflow: auto; border-radius: 12px; border: 1px solid rgba(37,99,235,.12);
  background: rgba(255,255,255,.5); }
.list .empty { padding: 16px 10px; text-align: center; color: var(--muted); font-size: 11.5px; }
.item { display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-bottom: 1px solid rgba(37,99,235,.08); cursor: pointer; overflow: hidden; }
.item:last-child { border-bottom: 0; }
.item:hover { background: rgba(37,99,235,.05); }
.cb { width: 15px; height: 15px; border-radius: 5px; border: 1.5px solid rgba(37,99,235,.35); flex: 0 0 auto;
  background: rgba(255,255,255,.9); position: relative; transition: all .15s ease; }
.item.on .cb { background: linear-gradient(160deg, #4f8bff, #2563eb); border-color: #2563eb; box-shadow: 0 2px 6px rgba(37,99,235,.35); }
.item.on .cb::after { content: ""; position: absolute; left: 4px; top: 1px; width: 4px; height: 8px;
  border: solid #fff; border-width: 0 1.8px 1.8px 0; transform: rotate(42deg); }
.nm { flex: 1 1 auto; min-width: 0; font-size: 11.5px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag { flex: 0 0 auto; font-size: 10px; padding: 1px 5px; border-radius: 999px; border: 1px solid transparent; }
.tag.due { color: #b45309; background: rgba(245,158,11,.14); border-color: rgba(245,158,11,.28); }
.tag.safe { color: #1d4ed8; background: rgba(37,99,235,.10); border-color: rgba(37,99,235,.18); }
.tag.pin { color: #6d28d9; background: rgba(139,92,246,.12); border-color: rgba(139,92,246,.24); }
.ag { flex: 0 0 auto; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }

details { margin-top: 9px; }
summary { cursor: pointer; color: var(--muted); font-size: 11px; outline: none; }
.set { display: grid; grid-template-columns: 1fr 92px; gap: 7px 8px; align-items: center; margin-top: 8px; }
.set label { color: var(--muted); font-size: 11px; }
.set input[type=number], .set select { width: 100%; background: rgba(255,255,255,.8); color: var(--ink);
  border: 1px solid rgba(37,99,235,.16); border-radius: 8px; padding: 4px 7px; font: inherit; font-size: 11px; }
.set input[type=checkbox] { justify-self: start; accent-color: #2563eb; }
.logs { max-height: 120px; overflow: auto; margin-top: 6px; padding: 7px 9px; border-radius: 10px;
  background: rgba(255,255,255,.55); border: 1px solid rgba(37,99,235,.12);
  color: var(--muted); font-size: 10.5px; white-space: pre-wrap; }
.foot { margin-top: 8px; display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 10.5px; }
`;

  function ensurePanel() {
    if (ui && ui.host && document.documentElement.contains(ui.host)) return ui;
    const host = document.createElement('div');
    host.id = 'ds-keepalive-host';
    host.style.cssText = 'position:fixed;z-index:2147483600;right:18px;bottom:18px;pointer-events:auto;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="wrap">
        <div class="hd" id="hd">
          <span class="logo"></span>
          <span class="ttl">DeepSeek 保活</span>
          <span class="dot" id="dot"></span>
          <span class="sp"></span>
          <button class="mini" id="hide" title="完全隐藏（Alt+Shift+D 恢复）">隐藏</button>
          <button class="mini" id="min" title="收起/展开">–</button>
        </div>
        <div class="bd" id="bd">
          <div class="seg" id="seg">
            <span class="pill"></span>
            <button id="mManual">手动</button>
            <button id="mAuto">自动</button>
          </div>
          <div class="cta">
            <button class="btn primary" id="run">立即保活</button>
            <button class="btn" id="refresh">刷新列表</button>
            <button class="btn stop" id="stop" style="display:none">停止</button>
          </div>
          <div class="note" id="note"></div>
          <div class="bar"><i id="bar"></i></div>
          <div class="lhd">
            <span class="lb">保活名单</span>
            <span class="cnt" id="cnt"></span>
            <span class="sp"></span>
            <button class="link" id="all">全选</button>
            <button class="link" id="none">全不选</button>
            <button class="link save" id="save">保存</button>
          </div>
          <div class="list" id="list"></div>
          <details id="setBox">
            <summary>设置</summary>
            <div class="set">
              <label>提前天数动手</label><input type="number" id="cLook" min="0" max="7" step="0.5">
              <label>保活方式</label>
              <select id="cAction">
                <option value="touch">静默刷新（不发消息）</option>
                <option value="message">发一条短消息</option>
              </select>
              <label>串行间隔(秒)</label><input type="number" id="cInt" min="1" max="60" step="0.5">
              <label>自动启动延迟(秒)</label><input type="number" id="cDelay" min="1" max="120">
              <label>列表刷新(秒)</label><input type="number" id="cList" min="30" max="600" step="10">
            </div>
            <div class="foot">手动＝保活名单内全部会话；自动＝只处理即将满 7 天的。静默方式不发消息、不耗额度。</div>
          </details>
          <details>
            <summary>运行日志</summary>
            <div class="logs" id="logs"></div>
          </details>
        </div>
      </div>`;
    document.documentElement.appendChild(host);

    const $ = (id) => root.getElementById(id);
    ui = { host, root, $ };

    // 折叠
    const toggleBody = () => {
      const hidden = $('bd').classList.toggle('hide');
      cfg.panelOpen = !hidden; saveCfg();
      $('min').textContent = hidden ? '+' : '–';
    };
    $('min').addEventListener('click', (e) => { e.stopPropagation(); toggleBody(); });
    $('hide').addEventListener('click', (e) => { e.stopPropagation(); setHidden(true); });
    if (!cfg.panelOpen) { $('bd').classList.add('hide'); $('min').textContent = '+'; }

    // 拖拽
    enableDrag(host, root.getElementById('hd'));

    // 模式
    $('mManual').addEventListener('click', () => setMode('manual'));
    $('mAuto').addEventListener('click', () => setMode('auto'));

    // 动作
    $('run').addEventListener('click', () => run('manual'));
    $('refresh').addEventListener('click', () => refreshList(false));
    $('stop').addEventListener('click', () => { state.abort = true; log('正在停止…'); render(); });
    $('all').addEventListener('click', () => {
      for (const s of state.sessions.filter(inList)) unchecked.delete(s.id);
      state.dirty = true;
      refreshListUI();
    });
    $('none').addEventListener('click', () => {
      for (const s of state.sessions.filter(inList)) unchecked.add(s.id);
      state.dirty = true;
      refreshListUI();
    });
    $('save').addEventListener('click', saveSelection);

    // 设置项
    const bindNum = (id, key, min, max) => {
      const el = $(id);
      el.value = cfg[key];
      el.addEventListener('change', () => {
        let v = Number(el.value);
        if (!Number.isFinite(v)) v = DEFAULTS[key];
        v = Math.min(max, Math.max(min, v));
        cfg[key] = v; el.value = v; saveCfg(); render();
      });
    };
    bindNum('cLook', 'lookaheadDays', 0, 7);
    bindNum('cDelay', 'autoDelaySec', 1, 120);
    bindNum('cList', 'listRefreshSec', 30, 600);

    // 间隔以“秒”展示，内部存毫秒
    const intEl = $('cInt');
    intEl.value = (Number(cfg.intervalMs) || 2500) / 1000;
    intEl.addEventListener('change', () => {
      const sec = Math.min(60, Math.max(1, Number(intEl.value) || 2.5));
      cfg.intervalMs = Math.round(sec * 1000);
      intEl.value = cfg.intervalMs / 1000;
      saveCfg();
    });
    const actEl = $('cAction');
    actEl.value = cfg.action;
    actEl.addEventListener('change', () => { cfg.action = actEl.value === 'message' ? 'message' : 'touch'; saveCfg(); render(); });

    // 列表点击（事件委托）：只切换这一行，避免重建整张列表
    $('list').addEventListener('click', (e) => {
      const item = e.target.closest('.item');
      if (!item) return;
      const id = item.getAttribute('data-id');
      if (!id) return;
      toggleRow(item, id);
    });

    render();
    return ui;
  }

  function enableDrag(host, handle) {
    let sx = 0; let sy = 0; let ox = 0; let oy = 0; let dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('.mini')) return;
      dragging = true;
      const r = host.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const nx = Math.max(4, Math.min(window.innerWidth - 80, ox + e.clientX - sx));
      const ny = Math.max(4, Math.min(window.innerHeight - 40, oy + e.clientY - sy));
      host.style.left = `${nx}px`; host.style.top = `${ny}px`;
      host.style.right = 'auto'; host.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      const r = host.getBoundingClientRect();
      cfg.panelPos = { left: r.left, top: r.top };
      saveCfg();
    });
    if (cfg.panelPos) {
      host.style.left = `${cfg.panelPos.left}px`;
      host.style.top = `${cfg.panelPos.top}px`;
      host.style.right = 'auto'; host.style.bottom = 'auto';
    }
  }

  function setMode(mode) {
    if (state.running) {
      state.warnMsg = '运行中不可切换模式，先点「停止」';
      state.warnAt = Date.now();
      log('保活运行中，已阻止切换模式');
      render();
      return;
    }
    if (cfg.mode === mode) return;
    cfg.mode = mode;
    saveCfg();
    log(`模式切换为${mode === 'auto' ? '自动' : '手动'}`);
    render();
    if (mode === 'auto') scheduleAuto(true);
    else scheduleAuto(false);
  }

  // 完全隐藏：面板从界面上彻底消失（页面与正常使用无差别）
  function setHidden(hide) {
    cfg.hidden = !!hide;
    saveCfg();
    applyHidden();
    log(cfg.hidden ? '面板已隐藏（Alt+Shift+D 或油猴菜单「显示面板」可恢复）' : '面板已恢复显示');
    if (cfg.hidden) toastOnce();
  }

  function applyHidden() {
    if (!ui || !ui.host) return;
    ui.host.style.display = cfg.hidden ? 'none' : '';
    if (!cfg.hidden) render();
  }

  let toasted = false;
  function toastOnce() {
    if (toasted) return;
    toasted = true;
    try {
      if (typeof GM_notification === 'function') {
        GM_notification({ title: 'DeepSeek 保活', text: '面板已隐藏，按 Alt+Shift+D 恢复', timeout: 4000 });
      } else {
        log('提示：按 Alt+Shift+D 恢复面板');
      }
    } catch (e) { /* ignore */ }
  }

  function bindHotkey() {
    // 始终以“最新实例”的切换函数挂在全局，且切换前以存储为准，避免多次注入后状态错位
    window.__dskaToggle = () => {
      let cur = !!cfg.hidden;
      try {
        const saved = store.get('cfg', null);
        if (saved && typeof saved === 'object' && 'hidden' in saved) cur = !!saved.hidden;
      } catch (e) { /* ignore */ }
      setHidden(!cur);
    };
    if (window.__dskaHotkey) return;
    window.__dskaHotkey = true;
    window.addEventListener('keydown', (e) => {
      if (!(e.altKey && e.shiftKey && (e.key === 'D' || e.key === 'd'))) return;
      e.preventDefault();
      try { if (typeof window.__dskaToggle === 'function') window.__dskaToggle(); } catch (err) { /* ignore */ }
    }, true);
  }

  function render() {
    if (!ui) return;
    const $ = ui.$;
    // 模式
    const seg = $('seg');
    seg.classList.toggle('auto', cfg.mode === 'auto');
    seg.classList.toggle('locked', state.running);
    $('mManual').classList.toggle('on', cfg.mode !== 'auto');
    $('mAuto').classList.toggle('on', cfg.mode === 'auto');
    $('mManual').disabled = state.running;
    $('mAuto').disabled = state.running;
    $('mManual').title = state.running ? '保活运行中，先停止再切换' : '';
    $('mAuto').title = state.running ? '保活运行中，先停止再切换' : '';
    // 状态点
    const dot = $('dot');
    dot.className = 'dot' + (state.running ? ' work' : (state.noteTone === 'err' ? ' err' : ''));

    // 按钮
    $('run').textContent = state.running ? '保活中…' : '立即保活';
    $('run').disabled = state.running;
    $('refresh').disabled = state.running || state.loading;
    $('stop').style.display = state.running ? '' : 'none';
    $('refresh').style.display = state.running ? 'none' : '';

    // 提示
    const note = $('note');
    let text = state.notice;
    const noticeFresh = state.noticeAt && Date.now() - state.noticeAt < 15000;
    if (state.running && state.progress.total) {
      text = `第 ${Math.min(state.progress.done + 1, state.progress.total)}/${state.progress.total} 个 · ${state.progress.current || '准备中'}`;
      if (state.warnAt && Date.now() - state.warnAt < 5000) text += `  ·  ${state.warnMsg}`;
    } else if (text && !noticeFresh) {
      text = '';
    }
    if (!text) {
      if (cfg.mode === 'auto') text = autoStatusText();
      else text = state.lastRunAt
        ? `手动模式 · 上次保活：${new Date(state.lastRunAt).toLocaleTimeString('zh-CN', { hour12: false })}（${state.lastSummary || '—'}）`
        : '手动模式 · 点「立即保活」开始';
    }
    note.textContent = text;
    note.className = 'note ' + (state.running ? 'work' : (state.noteTone || 'idle'));

    // 进度条
    const pct = state.progress.total ? Math.round((state.progress.done / state.progress.total) * 100) : 0;
    $('bar').style.width = `${state.running ? Math.max(4, pct) : 0}%`;

    // 列表
    refreshListUI();
    renderSettings();
    paintLogs();
  }

  // 只重绘“名单”区域（勾选变化、静默刷新列表时用，避免整面板重建）
  const MAX_RENDER = 300;
  let listSig = '';

  function refreshListUI() {
    if (!ui) return;
    const $ = ui.$;
    const list = state.sessions.filter(inList);
    const on = list.filter((s) => isSelected(s.id)).length;
    const dueCnt = list.filter((s) => isSelected(s.id) && isDue(s)).length;
    $('cnt').textContent = list.length
      ? `${on}/${list.length} 勾选 · ${dueCnt} 个即将到期`
      : '暂无 7 天内的会话';
    $('save').classList.toggle('dirty', state.dirty);
    $('save').textContent = state.dirty ? '保存*' : '保存';

    const listEl = $('list');
    const shown = list.slice(0, MAX_RENDER);
    const sig = shown.map((s) => `${s.id}|${Math.round(s.updatedAt)}`).join(',') + `#${state.dirty ? 1 : 0}`;
    if (sig === listSig) return;   // 内容没变就不重建，保住滚动位置、省开销
    listSig = sig;
    const keepScroll = listEl.scrollTop;
    if (!list.length) {
      listEl.innerHTML = `<div class="empty">${state.loading ? '正在读取会话…' : '7 天内没有会话'}</div>`;
      return;
    }
    const rows = shown.map((s) => {
      const sel = isSelected(s.id);
      const due = isDue(s);
      return `<div class="item${sel ? ' on' : ''}" data-id="${esc(s.id)}" title="${esc(s.title)}">`
        + '<span class="cb"></span>'
        + `<span class="nm">${esc(s.title)}</span>`
        + (s.pinned ? '<span class="tag pin">置顶</span>' : '')
        + `<span class="tag ${due ? 'due' : 'safe'}">${due ? '即将到期' : '安全'}</span>`
        + `<span class="ag">${fmtAge(s.updatedAt)}</span>`
        + '</div>';
    });
    if (list.length > MAX_RENDER) {
      rows.push(`<div class="empty">另有 ${list.length - MAX_RENDER} 个较早的会话未显示（仍按名单参与保活）</div>`);
    }
    listEl.innerHTML = rows.join('');
    listEl.scrollTop = keepScroll;
  }

  // 单行勾选的快速切换：只改这一行，不重建整个列表
  function toggleRow(item, id) {
    const on = !isSelected(id);
    setSelected(id, on);
    item.classList.toggle('on', on);
    const $ = ui.$;
    const list = state.sessions.filter(inList);
    const checked = list.filter((s) => isSelected(s.id)).length;
    const dueCnt = list.filter((s) => isSelected(s.id) && isDue(s)).length;
    $('cnt').textContent = `${checked}/${list.length} 勾选 · ${dueCnt} 个即将到期`;
    $('save').classList.toggle('dirty', true);
    $('save').textContent = '保存*';
    listSig = '';   // 下次全量渲染时重新计算签名
  }

  function renderSettings() {
    if (!ui) return;
    const $ = ui.$;
    $('cLook').value = cfg.lookaheadDays;
    $('cAction').value = cfg.action;
    $('cDelay').value = cfg.autoDelaySec;
    if ($('cList') && document.activeElement !== $('cList')) $('cList').value = cfg.listRefreshSec;
    const intEl = $('cInt');
    if (intEl && document.activeElement !== intEl) intEl.value = (Number(cfg.intervalMs) || 2500) / 1000;
  }

  function paintLogs() {
    if (!ui) return;
    const el = ui.$('logs');
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    el.textContent = state.logs.slice(-60).join('\n');
    if (atBottom) el.scrollTop = el.scrollHeight;
  }

  // ======================= 调度 =======================
  let autoTimer = null;
  let autoPoll = null;

  // 自动模式：只要“当前存在到期的勾选会话”就会做，做完这些会话不再到期 → 自然停止。
  // 10 分钟冷却只用于避免失败时反复轰炸。
  function autoDue() {
    return Date.now() - (state.lastAutoAt || 0) > 10 * 60000;
  }

  function autoAttempt() {
    if (cfg.mode !== 'auto' || state.running) return;
    if (!state.sessions.length) { refreshList(true); return; }
    if (!autoDue()) return;
    if (!pickTargets('auto').length) return;
    run('auto');
  }

  function scheduleAuto(immediate) {
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    if (autoPoll) { clearInterval(autoPoll); autoPoll = null; }
    if (cfg.mode !== 'auto') return;
    const delay = (immediate ? 2 : Math.max(3, Number(cfg.autoDelaySec) || 8)) * 1000;
    autoTimer = setTimeout(autoAttempt, delay);
    autoPoll = setInterval(autoAttempt, 60000);
  }

  function boot() {
    if (!/^chat\.deepseek\.com$/.test(location.hostname)) return;
    ensurePanel();
    bindHotkey();
    applyHidden();
    log(`已加载 v${VERSION}（${cfg.mode === 'auto' ? '自动' : '手动'}模式 · ${cfg.action === 'message' ? '发短消息' : '静默刷新'}）`);
    refreshList(false);
    scheduleAuto(false);
    scheduleListSync();
    // 每分钟刷新一次界面（活着/倒计时不静止）；后台标签页省点 CPU 就不重绘了
    setInterval(() => { if (!state.running && !document.hidden) render(); }, 60000);

    // 登录态晚到/切换账号时重试
    let tries = 0;
    const retry = setInterval(() => {
      tries += 1;
      if (readToken() && !state.sessions.length) refreshList(true);
      if (tries > 20 || state.sessions.length) clearInterval(retry);
    }, 3000);

    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('立即保活一次', () => run('manual'));
        GM_registerMenuCommand('切换 手动/自动', () => setMode(cfg.mode === 'auto' ? 'manual' : 'auto'));
        GM_registerMenuCommand(cfg.hidden ? '显示面板' : '彻底隐藏面板', () => {
          if (!ui || !ui.host) ensurePanel();
          setHidden(!cfg.hidden);
        });
        GM_registerMenuCommand('展开/收起面板', () => {
          if (!ui || !ui.host) ensurePanel();
          const hidden = ui.$('bd').classList.toggle('hide');
          cfg.panelOpen = !hidden;
          saveCfg();
        });
        GM_registerMenuCommand('重置设置', () => {
          Object.assign(cfg, DEFAULTS);
          saveCfg();
          store.set('sel', []);
          location.reload();
        });
      }
    } catch (e) { /* ignore */ }
  }

  // 列表增量同步：定时静默刷新 + SPA 路由变化（新建/切换会话）后延迟刷新，
  // 这样“新发起的聊天”会自己进名单，不需要手动点刷新。
  let listTimer = null;
  let lastHref = location.href;
  let urlDebounce = null;

  function scheduleListSync() {
    if (listTimer) clearInterval(listTimer);
    const sec = Math.max(30, Number(cfg.listRefreshSec) || 90);
    // 后台标签页也要同步（保活本来就该在后台跑），所以这里不判断 document.hidden
    listTimer = setInterval(() => {
      if (state.running || state.loading) return;
      refreshList(true);
    }, sec * 1000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !state.running && !state.loading) refreshList(true);
    });

    setInterval(() => {
      if (location.href === lastHref) return;
      lastHref = location.href;
      clearTimeout(urlDebounce);
      // 新建会话后标题要等模型回完才有，所以延迟一点再拉
      urlDebounce = setTimeout(() => {
        if (!state.running && !state.loading) refreshList(true);
      }, 4000);
    }, 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();


