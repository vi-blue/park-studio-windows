// 零点烟花 v2 · 跨年广场 + 私密夜空（Cloudflare Workers 单文件版）
// 界面来自 Gemini 版（广场/私密房间双模式、canvas 烟花、能量条、贺卡导出），
// 数据全部走服务器 KV：留言跨手机同步，时间胶囊与私密房间留言零点前服务端不下发内容。
// 部署：粘贴本文件全部代码到 Cloudflare Worker，并绑定 KV，变量名必须是 MESSAGES。
// 可选环境变量 UNLOCK_AT（ISO 时间）仅供测试提前解锁，正式上线不要设置。

const DEFAULT_UNLOCK = '2026-12-31T16:00:00.000Z'; // 北京时间 2027-01-01 00:00
const SQUARE_ID = 'square';
const MAX_MESSAGES = 200;      // 私密房间上限
const MAX_SQUARE = 500;        // 广场上限
const TAGS = ['暴富金星', '浪漫粉樱', '晴空蔚蓝', '平安翡翠'];
const BLOCKED = ['刷单', '赌博', '博彩', '色情', '裸聊', '代开发票', '办证', '网贷', '兼职日结', '加我微信', '加微信赚钱', 'http://', 'https://', 'www.'];
const SQUARE_SEED = [
  { author: '星河', colorIdx: 0, tag: '暴富金星', text: '祝大家新的一年所求皆如愿，财源滚滚！', likes: 9, capsule: false },
  { author: '晚风', colorIdx: 3, tag: '平安翡翠', text: '愿身边每一个在意的人都健康平安、岁岁欢愉。', likes: 14, capsule: false },
  { author: '匿名好友', colorIdx: 1, tag: '浪漫粉樱', text: '零点见，准备好一起拆愿望了吗？', likes: 5, capsule: true },
  { author: '远行客', colorIdx: 2, tag: '晴空蔚蓝', text: '把遗憾留在昨天，去追下一场海边的日出。', likes: 7, capsule: false }
];

function unlockAt(env) {
  const t = env && env.UNLOCK_AT ? Date.parse(env.UNLOCK_AT) : Date.parse(DEFAULT_UNLOCK);
  return Number.isFinite(t) ? t : Date.parse(DEFAULT_UNLOCK);
}
function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}
function randId(len) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += chars[b % chars.length];
  return out;
}
function randOwnerCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += chars[b % chars.length];
  return out;
}
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function ownerCodeOk(room, code) {
  if (!room.ownerCodeHash || !code) return false;
  const c = String(code).trim();
  // 新码为 8 位大写，输入不分大小写；同时兼容 v1 的小写长码
  return (await sha256(c.toUpperCase())) === room.ownerCodeHash || (await sha256(c)) === room.ownerCodeHash;
}
function clean(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function hasBlocked(text) {
  const lower = text.toLowerCase();
  return BLOCKED.some(w => lower.includes(w));
}
async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}
async function listMessages(env, roomId) {
  const listed = await env.MESSAGES.list({ prefix: 'msg:' + roomId + ':', limit: 1000 });
  const items = [];
  for (const key of listed.keys) {
    const raw = await env.MESSAGES.get(key.name);
    if (!raw) continue;
    try { items.push(JSON.parse(raw)); } catch {}
  }
  items.sort((a, b) => (b.created || 0) - (a.created || 0)); // 新的在前
  return items;
}
async function rateLimit(env, request, action, limit) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const hour = new Date().toISOString().slice(0, 13);
  const key = 'rl:' + action + ':' + hour + ':' + ip;
  const current = parseInt((await env.MESSAGES.get(key)) || '0', 10);
  if (current >= limit) return false;
  await env.MESSAGES.put(key, String(current + 1), { expirationTtl: 7200 });
  return true;
}
// 取房间；广场是固定公共房间，首次访问自动建并写入种子留言
async function getRoom(env, id, now) {
  const raw = await env.MESSAGES.get('room:' + id);
  if (raw) return JSON.parse(raw);
  if (id !== SQUARE_ID) return null;
  const room = { id: SQUARE_ID, owner: '跨年广场', created: now, square: true };
  await env.MESSAGES.put('room:' + SQUARE_ID, JSON.stringify(room));
  for (let i = 0; i < SQUARE_SEED.length; i++) {
    const s = SQUARE_SEED[i];
    const msg = {
      id: randId(10), from: s.author, author: s.author, color: s.colorIdx, colorIdx: s.colorIdx,
      tag: s.tag, text: s.text, capsule: s.capsule, likes: s.likes, created: now - (SQUARE_SEED.length - i) * 1000
    };
    await env.MESSAGES.put('msg:' + SQUARE_ID + ':' + msg.id, JSON.stringify(msg));
  }
  return room;
}
// 对外留言形状：胶囊留言零点前不带 text（服务端保密，改手机时间也看不到）
function pubMessage(m, unlocked) {
  const capsule = m.capsule !== false; // v1 老留言没有 capsule 字段，按封存处理
  const locked = capsule && !unlocked;
  const pub = {
    id: m.id,
    from: m.from || m.author || '匿名',
    author: m.author || m.from || '匿名',
    color: m.colorIdx != null ? m.colorIdx : (m.color || 0),
    colorIdx: m.colorIdx != null ? m.colorIdx : (m.color || 0),
    tag: m.tag || TAGS[(m.colorIdx != null ? m.colorIdx : (m.color || 0)) % TAGS.length],
    capsule, locked,
    likes: m.likes || 0,
    created: m.created, createdAt: m.created
  };
  if (!locked) pub.text = m.text;
  return pub;
}

async function handleApi(request, env, url) {
  if (!env.MESSAGES) return json({ error: '服务器还没绑定 KV（变量名 MESSAGES），请先完成部署设置' }, 500);
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const now = Date.now();
  const unlock = unlockAt(env);
  const unlocked = now >= unlock;

  if (url.pathname === '/api/health') return json({ ok: true, now, unlockAt: unlock, unlocked });

  // POST /api/rooms  建私密房间（主人码服务端生成，只存哈希）
  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    if (!(await rateLimit(env, request, 'room', 20))) return json({ error: '建得太频繁了，稍后再试' }, 429);
    const body = await readJson(request);
    const owner = clean(body.owner, 12) || '房主';
    if (hasBlocked(owner)) return json({ error: '昵称里有不能用的词，换一个' }, 400);
    const id = randId(8);
    const ownerCode = randOwnerCode();
    const room = { id, owner, ownerCodeHash: await sha256(ownerCode), created: now };
    await env.MESSAGES.put('room:' + id, JSON.stringify(room));
    return json({ id, owner, ownerCode, unlockAt: unlock });
  }

  // GET /api/rooms/:id  读房间/广场（胶囊与私密留言零点前不返回内容）
  if (request.method === 'GET' && parts.length === 3 && parts[1] === 'rooms') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片夜空不存在，链接可能抄错了' }, 404);
    const messages = (await listMessages(env, room.id)).map(m => pubMessage(m, unlocked));
    return json({ id: room.id, owner: room.owner, square: !!room.square, created: room.created, unlocked, unlockAt: unlock, now, messages });
  }

  // POST /api/rooms/:id/messages  留言（私密房间一律封存到零点；广场尊重胶囊勾选）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片夜空不存在，链接可能抄错了' }, 404);
    if (!(await rateLimit(env, request, 'msg', 30))) return json({ error: '留言太频繁了，歇一会儿再来' }, 429);
    const body = await readJson(request);
    const author = clean(body.author != null ? body.author : body.from, 12) || '匿名旅人';
    const text = clean(body.text, 200);
    const rawColor = body.colorIdx != null ? body.colorIdx : body.color;
    const colorIdx = Number.isInteger(rawColor) && rawColor >= 0 && rawColor <= 3 ? rawColor : 0;
    const tag = TAGS.includes(body.tag) ? body.tag : TAGS[colorIdx];
    const capsule = room.square ? body.capsule === true : true;
    if (!text) return json({ error: '先写一句话再封存' }, 400);
    if (hasBlocked(author) || hasBlocked(text)) return json({ error: '内容里有不能用的词，改一下再发' }, 400);
    const existing = await listMessages(env, parts[2]);
    if (existing.length >= (room.square ? MAX_SQUARE : MAX_MESSAGES)) return json({ error: '这片夜空已经挂满了' }, 400);
    const msg = {
      id: randId(10), from: author, author, color: colorIdx, colorIdx, tag, text,
      capsule, likes: 0, created: now
    };
    await env.MESSAGES.put('msg:' + parts[2] + ':' + msg.id, JSON.stringify(msg));
    return json({ ok: true, message: pubMessage(msg, unlocked), count: existing.length + 1 });
  }

  // POST /api/rooms/:id/messages/:mid/like  点赞（存服务器）
  if (request.method === 'POST' && parts.length === 6 && parts[1] === 'rooms' && parts[3] === 'messages' && parts[5] === 'like') {
    if (!(await rateLimit(env, request, 'like', 120))) return json({ error: '点太快了，歇一会儿' }, 429);
    const key = 'msg:' + parts[2] + ':' + parts[4];
    const raw = await env.MESSAGES.get(key);
    if (!raw) return json({ error: '这条留言不存在' }, 404);
    const msg = JSON.parse(raw);
    msg.likes = (msg.likes || 0) + 1;
    await env.MESSAGES.put(key, JSON.stringify(msg));
    return json({ ok: true, likes: msg.likes });
  }

  // POST /api/rooms/:id/owner/verify  换设备用主人码找回管理
  if (request.method === 'POST' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'owner' && parts[4] === 'verify') {
    if (!(await rateLimit(env, request, 'verify', 30))) return json({ error: '试太多次了，稍后再试' }, 429);
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片夜空不存在' }, 404);
    const body = await readJson(request);
    if (!(await ownerCodeOk(room, body.code))) return json({ ok: false, error: '主人码不对' }, 403);
    return json({ ok: true });
  }

  // DELETE /api/rooms/:id/messages/:mid  主人删留言（带主人码；广场无主人，不可删）
  if (request.method === 'DELETE' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片夜空不存在' }, 404);
    const code = request.headers.get('x-owner-code') || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有夜空主人能删留言' }, 403);
    await env.MESSAGES.delete('msg:' + parts[2] + ':' + parts[4]);
    return json({ ok: true });
  }

  return json({ error: '接口不存在' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url);
    return new Response(HTML, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }
    });
  }
};

const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>零点烟花 · 跨年广场与私密夜空</title>
  <style>
    :root {
      --bg-top: #040714;
      --bg-mid: #0e1736;
      --bg-bot: #191838;
      --glass: rgba(13, 20, 44, 0.72);
      --border: rgba(255, 255, 255, 0.14);
      --text: #f8fafc;
      --muted: #94a3b8;
      --gold: #fbbf24;
      --pink: #f472b6;
      --bottom-offset: 14px;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }

    body {
      min-height: 100vh;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      color: var(--text);
      background: radial-gradient(circle at 50% 18%, #1d2b5e 0%, var(--bg-mid) 52%, var(--bg-top) 100%);
      user-select: none;
    }

    canvas#sky {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 1;
      cursor: crosshair;
      touch-action: none;
    }

    #stage-layer {
      position: fixed;
      inset: 0;
      z-index: 2;
      pointer-events: none;
    }

    .burst-caption {
      position: fixed;
      z-index: 3;
      transform: translate(-50%, -50%) scale(0.92);
      max-width: 240px;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(10, 16, 36, 0.78);
      border: 1px solid var(--burst-color, rgba(251, 191, 36, 0.6));
      box-shadow: 0 0 22px var(--burst-color, rgba(251, 191, 36, 0.35));
      color: #fffbeb;
      font-size: 12px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      opacity: 0;
      animation: burstFlash 2.2s ease forwards;
    }

    @keyframes burstFlash {
      0% { opacity: 0; transform: translate(-50%, -35%) scale(0.85); }
      18% { opacity: 1; transform: translate(-50%, -55%) scale(1.03); }
      75% { opacity: 0.95; transform: translate(-50%, -72%) scale(1); }
      100% { opacity: 0; transform: translate(-50%, -95%) scale(0.95); }
    }

    .wish-bubble {
      position: absolute;
      bottom: -90px;
      max-width: 220px;
      padding: 9px 12px;
      border-radius: 15px;
      background: rgba(255, 248, 224, 0.14);
      backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 224, 130, 0.36);
      box-shadow: 0 0 18px rgba(251, 191, 36, 0.2);
      font-size: 13px;
      line-height: 1.42;
      color: #fffbeb;
      pointer-events: auto;
      cursor: pointer;
      animation: riseUp var(--dur, 18s) linear forwards;
      transition: transform 0.2s ease, background 0.2s ease;
    }

    .wish-bubble:hover {
      background: rgba(255, 248, 224, 0.24);
      transform: scale(1.04);
    }

    .wish-bubble.locked {
      border-style: dashed;
      border-color: rgba(165, 243, 252, 0.55);
      background: rgba(14, 116, 144, 0.22);
      box-shadow: 0 0 18px rgba(34, 211, 238, 0.22);
    }

    .wish-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
      font-size: 11px;
      color: #fde68a;
    }

    .wish-foot {
      margin-top: 5px;
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #cbd5e1;
    }

    @keyframes riseUp {
      0% { transform: translate3d(0, 0, 0) rotate(-1.5deg); opacity: 0; }
      10% { opacity: 0.96; }
      90% { opacity: 0.9; }
      100% { transform: translate3d(var(--drift, 36px), -116vh, 0) rotate(2deg); opacity: 0; }
    }

    .topbar {
      position: fixed;
      top: 12px;
      left: 12px;
      right: 12px;
      z-index: 12;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      pointer-events: none;
    }

    .group-pill {
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 999px;
      background: var(--glass);
      backdrop-filter: blur(12px);
      border: 1px solid var(--border);
      font-size: 12px;
    }

    .mode-switch {
      display: inline-flex;
      background: rgba(2, 6, 23, 0.55);
      border-radius: 999px;
      padding: 2px;
    }

    .mode-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      cursor: pointer;
    }

    .mode-btn.active {
      background: linear-gradient(135deg, #f59e0b, #ec4899);
      color: #fff;
      font-weight: 600;
    }

    .energy-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 110px;
    }

    .energy-bar {
      flex: 1;
      height: 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
      overflow: hidden;
    }

    .energy-fill {
      height: 100%;
      width: 35%;
      background: linear-gradient(90deg, #fbbf24, #f472b6);
      transition: width 0.35s ease;
    }

    .room-board {
      position: fixed;
      top: 64px;
      left: 12px;
      width: min(310px, calc(100% - 24px));
      max-height: 36vh;
      overflow-y: auto;
      z-index: 10;
      display: none;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 16px;
      background: var(--glass);
      backdrop-filter: blur(14px);
      border: 1px solid var(--border);
    }

    .room-board.show { display: flex; }

    .room-item {
      padding: 8px 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 12px;
      cursor: pointer;
    }

    .room-item:hover { border-color: rgba(251, 191, 36, 0.5); }

    .launcher-dock {
      position: fixed;
      left: 50%;
      bottom: calc(var(--bottom-offset) + 106px);
      transform: translateX(-50%);
      z-index: 11;
      display: flex;
      gap: 10px;
      pointer-events: none;
      transition: opacity 0.2s ease, transform 0.2s ease;
    }

    body.keyboard-open .launcher-dock {
      opacity: 0;
      transform: translate(-50%, 16px);
      pointer-events: none;
    }

    .slot {
      width: 138px;
      padding: 7px 10px;
      border-radius: 14px;
      background: rgba(10, 16, 36, 0.75);
      backdrop-filter: blur(10px);
      border: 1px dashed rgba(255, 255, 255, 0.22);
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      color: var(--muted);
      transition: all 0.25s ease;
    }

    .slot.loaded {
      border-style: solid;
      border-color: var(--slot-color, var(--gold));
      box-shadow: 0 0 16px rgba(251, 191, 36, 0.25);
      color: var(--text);
    }

    .slot.igniting {
      animation: shake 0.12s infinite;
      box-shadow: 0 0 24px var(--slot-color, var(--gold));
    }

    @keyframes shake {
      0%, 100% { transform: translate(0, 0); }
      50% { transform: translate(1.5px, -1.5px); }
    }

    .warhead {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--slot-color, var(--gold));
      box-shadow: 0 0 10px var(--slot-color, var(--gold));
      flex-shrink: 0;
      position: relative;
    }

    .slot.igniting .warhead::after {
      content: "✦";
      position: absolute;
      top: -12px;
      left: 2px;
      font-size: 12px;
      color: #fef08a;
      animation: sparkPop 0.25s infinite alternate;
    }

    @keyframes sparkPop {
      from { transform: scale(0.85) rotate(-10deg); }
      to { transform: scale(1.35) rotate(15deg); }
    }

    .slot-label {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .composer {
      position: fixed;
      left: 50%;
      bottom: var(--bottom-offset);
      transform: translateX(-50%);
      z-index: 12;
      width: min(740px, calc(100% - 20px));
      padding: 10px 12px;
      border-radius: 18px;
      background: var(--glass);
      backdrop-filter: blur(14px);
      border: 1px solid var(--border);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
      transition: bottom 0.16s ease;
    }

    body.keyboard-open .composer .subrow {
      display: none;
    }

    .row {
      display: flex;
      gap: 7px;
      flex-wrap: wrap;
      align-items: center;
    }

    input, select, button {
      font: inherit;
      color: var(--text);
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(2, 6, 23, 0.62);
      padding: 7px 10px;
      font-size: 13px;
      outline: none;
    }

    input#authorInput { width: 96px; }
    input#msgInput { flex: 1 1 175px; }

    button {
      cursor: pointer;
      background: rgba(255, 255, 255, 0.09);
      transition: background 0.15s ease, transform 0.1s ease;
    }

    button:hover { background: rgba(255, 255, 255, 0.18); }
    button:active { transform: scale(0.98); }

    button.primary {
      background: linear-gradient(135deg, #f59e0b, #ec4899);
      border: none;
      font-weight: 600;
    }

    .subrow {
      margin-top: 7px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11px;
      color: var(--muted);
    }

    .check-inline {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
    }

    .toast {
      position: fixed;
      top: 64px;
      right: 12px;
      z-index: 20;
      padding: 8px 13px;
      border-radius: 12px;
      background: rgba(15, 23, 42, 0.88);
      border: 1px solid rgba(251, 191, 36, 0.4);
      font-size: 12px;
      opacity: 0;
      transform: translateY(-6px);
      transition: all 0.2s ease;
      pointer-events: none;
    }
    .toast.show { opacity: 1; transform: translateY(0); }

    .modal-bg {
      position: fixed;
      inset: 0;
      z-index: 30;
      background: rgba(2, 6, 23, 0.72);
      backdrop-filter: blur(5px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-bg.open { display: flex; }

    .modal-box {
      width: min(420px, 100%);
      padding: 20px;
      border-radius: 20px;
      background: #0f172a;
      border: 1px solid rgba(251, 191, 36, 0.35);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }

    .modal-box h3 { font-size: 16px; margin-bottom: 6px; }
    .modal-box p { font-size: 14px; line-height: 1.65; margin: 12px 0 16px; word-break: break-word; }
    .modal-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
  </style>
</head>
<body>
  <script>
    const APP_CONFIG = {
      unlockTimestamp: Date.parse('2026-12-31T16:00:00.000Z'), // 2027-01-01 00:00 北京时间，写死不按年份算
      realtimeEnabled: false
    };
  </script>

  <canvas id="sky"></canvas>
  <div id="stage-layer"></div>

  <div class="topbar">
    <div class="group-pill">
      <div class="mode-switch">
        <button class="mode-btn active" id="tabSquare">🎆 跨年广场</button>
        <button class="mode-btn" id="tabRoom">🔒 私密房间</button>
      </div>
      <span id="roomBadge" style="color:#fde68a; display:none;"></span>
      <button id="createRoomBtn" style="padding:4px 9px; font-size:11px;">建我的房间</button>
    </div>

    <div class="group-pill">
      <span>⏳ <strong id="countdown">--:--:--</strong></span>
      <div class="energy-wrap" title="全员能量满格触发齐放">
        <span>⚡</span>
        <div class="energy-bar"><div class="energy-fill" id="energyFill"></div></div>
        <span id="energyPct">35%</span>
      </div>
      <button id="milestoneBtn" style="padding:4px 8px; font-size:11px;">里程碑</button>
      <button id="ownerBtn" style="padding:4px 8px; font-size:11px;">主人码</button>
      <button id="soundBtn" style="padding:4px 8px; font-size:11px;">🔊</button>
    </div>
  </div>

  <aside class="room-board" id="roomBoard"></aside>
  <div class="toast" id="toast"></div>

  <div class="launcher-dock" id="launcherDock">
    <div class="slot" id="slot0"><span class="warhead"></span><span class="slot-label">槽位 1 待装填</span></div>
    <div class="slot" id="slot1"><span class="warhead"></span><span class="slot-label">槽位 2 待装填</span></div>
  </div>

  <form class="composer" id="wishForm">
    <div class="row">
      <input id="authorInput" type="text" maxlength="12" placeholder="署名(可空)" />
      <select id="colorSelect" title="烟花颜色与挂饰风格">
        <option value="0" data-hex="#fbbf24" data-tag="暴富金星">🟡 暴富金星</option>
        <option value="1" data-hex="#f472b6" data-tag="浪漫粉樱">🩷 浪漫粉樱</option>
        <option value="2" data-hex="#38bdf8" data-tag="晴空蔚蓝">🩵 晴空蔚蓝</option>
        <option value="3" data-hex="#34d399" data-tag="平安翡翠">💚 平安翡翠</option>
      </select>
      <input id="msgInput" type="text" maxlength="120" placeholder="写下跨年祝福，装填进发射架并点燃升空..." required />
      <button type="button" id="inspireBtn" title="随机祝福">🎲</button>
      <button type="submit" class="primary">装填并点燃</button>
    </div>
    <div class="subrow">
      <label class="check-inline">
        <input type="checkbox" id="capsuleCheck" />
        <span>封存到零点解锁（时间胶囊）</span>
      </label>
      <span id="chargeText">💡 点击或长按夜空发射烟花</span>
    </div>
  </form>

  <div class="modal-bg" id="modalBg">
    <div class="modal-box" id="modalBox"></div>
  </div>

  <script>
  const PALETTES = [
    ['#fbbf24', '#f97316', '#fef08a'],
    ['#f472b6', '#e879f9', '#fbcfe8'],
    ['#38bdf8', '#818cf8', '#bae6fd'],
    ['#34d399', '#a3e635', '#d1fae5']
  ];
  const SHAPES = ['peony', 'ring', 'willow'];

  const formInputs = document.querySelectorAll('#wishForm input, #wishForm select');
  formInputs.forEach(el => {
    el.addEventListener('focus', () => document.body.classList.add('keyboard-open'));
    el.addEventListener('blur', () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || !active.closest('#wishForm')) {
          document.body.classList.remove('keyboard-open');
        }
      }, 120);
    });
  });

  if (window.visualViewport) {
    const syncViewport = () => {
      const vv = window.visualViewport;
      const occluded = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--bottom-offset', \`\${Math.max(14, occluded + 12)}px\`);
    };
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
  }

  const params = new URLSearchParams(location.search);
  let currentRoom = params.get('room') ? params.get('room').trim() : null;

  // ===== 数据层（v2）：留言/点赞/主人码全部走服务器 KV，跨手机同步 =====
  let wishesCache = [];
  let roomOwnerName = '';
  let serverUnlocked = false;
  function scopeId() { return currentRoom || 'square'; }
  function getCurrentScopeKey() { return scopeId(); }
  function storedOwnerCode() { return currentRoom ? localStorage.getItem('ny_owner_code_' + currentRoom) : null; }
  function isCurrentUserOwner() { return Boolean(currentRoom && storedOwnerCode()); }
  function loadWishes() { return wishesCache; }
  function saveWishes() { /* 服务器为准，本地不存留言 */ }
  async function api(path, opts) {
    const r = await fetch(path, opts);
    let d = {};
    try { d = await r.json(); } catch {}
    if (!r.ok) throw new Error(d.error || '请求失败，检查一下网络');
    return d;
  }
  async function fetchWishes() {
    try {
      const d = await api('/api/rooms/' + encodeURIComponent(scopeId()));
      roomOwnerName = d.owner || '';
      serverUnlocked = !!d.unlocked;
      wishesCache = (d.messages || []).map(m => ({
        id: m.id, author: m.author || m.from || '匿名',
        colorIdx: (m.colorIdx != null ? m.colorIdx : m.color) || 0,
        tag: m.tag || '', text: m.text || '', capsule: !!m.capsule, locked: !!m.locked,
        likes: m.likes || 0, createdAt: m.createdAt || m.created || 0
      }));
    } catch (e) { showToast(e.message); }
    return wishesCache;
  }
  function syncCapsuleUI() {
    const cap = document.getElementById('capsuleCheck');
    if (currentRoom) { cap.checked = true; cap.disabled = true; }
    else { cap.disabled = false; cap.checked = false; }
  }
  async function enterScope(launch) {
    syncCapsuleUI();
    await fetchWishes();
    renderRoomBoard();
    if (launch) {
      wishesCache.slice(0, 4).forEach((w, idx) => {
        setTimeout(() => {
          launchFirework(0.18 + idx * 0.21, 0.2 + (idx % 2) * 0.11, 1.25, w.colorIdx, SHAPES[idx % SHAPES.length], w);
        }, idx * 450);
      });
    }
  }

  let soundOn = true;
  let audioCtx = null;
  function playFuse() {
    if (!soundOn) return;
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1400, now);
    osc.frequency.exponentialRampToValueAtTime(2600, now + 0.45);
    gain.gain.setValueAtTime(0.03, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(now); osc.stop(now + 0.45);
  }

  function playBoom(power = 1) {
    if (!soundOn) return;
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const len = Math.floor(audioCtx.sampleRate * 0.35);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(550 * Math.min(power, 1.5), now);
    filter.frequency.exponentialRampToValueAtTime(90, now + 0.35);
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(Math.min(0.25 * power, 0.42), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    src.connect(filter); filter.connect(gain); gain.connect(audioCtx.destination);
    src.start(now);
  }

  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
  }

  const canvas = document.getElementById('sky');
  const ctx = canvas.getContext('2d');
  let W, H;
  function resize() {
    W = canvas.width = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  const stars = Array.from({ length: 85 }, () => ({
    x: Math.random(), y: Math.random() * 0.72,
    r: Math.random() * 1.3 + 0.4, phase: Math.random() * Math.PI * 2
  }));
  const rockets = [];
  const particles = [];

  class Rocket {
    constructor(tx, ty, power = 1, colorIdx = 0, shape = 'peony', wish = null) {
      this.x = W * (0.2 + Math.random() * 0.6);
      this.y = H;
      this.tx = tx;
      this.ty = ty;
      this.power = power;
      this.colorIdx = colorIdx % PALETTES.length;
      this.shape = shape;
      this.wish = wish;
      const dist = Math.hypot(tx - this.x, ty - this.y);
      const frames = Math.max(26, Math.min(48, dist / 14));
      this.vx = (tx - this.x) / frames;
      this.vy = (ty - this.y) / frames;
    }
    update() {
      this.x += this.vx;
      this.y += this.vy;
      this.vy += 0.025;
      particles.push({
        x: this.x, y: this.y,
        vx: (Math.random() - 0.5) * 0.8, vy: Math.random() * 0.8 + 0.4,
        alpha: 0.7, decay: 0.045, color: '#fef08a', size: 1.6, gravity: 0.01
      });
      if (this.y <= this.ty || this.vy >= 0) {
        explode(this.x, this.y, this.colorIdx, this.shape, this.power);
        if (this.wish) {
          showBurstCaption(this.x, this.y, this.wish);
          renderWishBubble(this.wish, this.x);
        }
        return false;
      }
      return true;
    }
    draw() {
      ctx.beginPath();
      ctx.arc(this.x, this.y, 2.6 * this.power, 0, Math.PI * 2);
      ctx.fillStyle = PALETTES[this.colorIdx][2];
      ctx.fill();
    }
  }

  function explode(x, y, colorIdx, shape, power) {
    playBoom(power);
    const pal = PALETTES[colorIdx % PALETTES.length];
    const count = Math.floor((shape === 'willow' ? 72 : 52) * Math.min(power, 1.8));
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.14;
      let speed = (Math.random() * 3.6 + 1.4) * power;
      let gravity = 0.055;
      let decay = 0.013 + Math.random() * 0.008;
      if (shape === 'ring') speed = 3.1 * power + (i % 2 === 0 ? 0.35 : -0.2);
      if (shape === 'willow') { speed = (Math.random() * 2.4 + 1.1) * power; gravity = 0.095; decay = 0.009; }
      particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        alpha: 1, decay,
        color: pal[i % pal.length],
        size: (Math.random() * 2.1 + 1.2) * Math.min(power, 1.5),
        gravity
      });
    }
  }

  function launchFirework(nx, ny, power = 1, colorIdx = null, shape = null, wish = null) {
    const cIdx = colorIdx !== null ? colorIdx : Math.floor(Math.random() * PALETTES.length);
    const sh = shape || SHAPES[Math.floor(Math.random() * SHAPES.length)];
    rockets.push(new Rocket(nx * W, ny * H, power, cIdx, sh, wish));
  }

  let energy = 35;
  const energyFill = document.getElementById('energyFill');
  const energyPct = document.getElementById('energyPct');

  function addEnergy(delta) {
    energy += delta;
    if (energy >= 100) {
      energy = 20;
      showToast('✨ 全员能量满格！触发盛大烟花齐放！');
      for (let i = 0; i < 12; i++) {
        setTimeout(() => {
          launchFirework(0.15 + Math.random() * 0.7, 0.16 + Math.random() * 0.3, 1.45);
        }, i * 160);
      }
    }
    energyFill.style.width = \`\${energy}%\`;
    energyPct.textContent = \`\${Math.round(energy)}%\`;
  }

  let pressStart = 0;
  let pressNorm = null;
  const chargeText = document.getElementById('chargeText');

  canvas.addEventListener('pointerdown', (e) => {
    pressStart = performance.now();
    pressNorm = { nx: e.clientX / W, ny: e.clientY / H };
  });

  window.addEventListener('pointerup', () => {
    if (!pressNorm) return;
    const held = Math.min((performance.now() - pressStart) / 650, 1.2);
    const power = 1 + held * 0.85;
    launchFirework(pressNorm.nx, pressNorm.ny, power);
    addEnergy(4 * power);
    pressNorm = null;
    chargeText.textContent = '💡 点击或长按夜空发射烟花';
  });

  function loop(now = 0) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(6, 10, 26, 0.22)';
    ctx.fillRect(0, 0, W, H);

    if (pressNorm) {
      const held = Math.min((performance.now() - pressStart) / 650, 1.2);
      chargeText.textContent = \`⚡ 蓄力倍率 \${(1 + held * 0.85).toFixed(1)}x\`;
    }

    for (const s of stars) {
      const tw = 0.35 + 0.65 * Math.sin(now * 0.002 + s.phase);
      ctx.beginPath();
      ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
      ctx.fillStyle = \`rgba(255,255,255,\${tw.toFixed(2)})\`;
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'lighter';
    for (let i = rockets.length - 1; i >= 0; i--) {
      rockets[i].draw();
      if (!rockets[i].update()) rockets.splice(i, 1);
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + p.gravity;
      p.x += p.vx; p.y += p.vy; p.alpha -= p.decay;
      if (p.alpha <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(p.alpha, 0);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  const stageLayer = document.getElementById('stage-layer');
  function isCapsuleLocked(wish) {
    if (typeof wish.locked === 'boolean') return wish.locked; // 服务器判定，改手机时间无效
    return Boolean(wish.capsule && Date.now() < APP_CONFIG.unlockTimestamp);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }

  function showBurstCaption(x, y, wish) {
    const cap = document.createElement('div');
    cap.className = 'burst-caption';
    const hex = PALETTES[wish.colorIdx % PALETTES.length][0];
    cap.style.setProperty('--burst-color', hex);
    const clampedX = Math.max(120, Math.min(W - 120, x));
    const clampedY = Math.max(90, Math.min(H * 0.55, y));
    cap.style.left = \`\${clampedX}px\`;
    cap.style.top = \`\${clampedY}px\`;
    const label = isCapsuleLocked(wish)
      ? \`🔒 \${wish.tag} · 零点解锁\`
      : \`✦ \${wish.author || '匿名'}：\${wish.text}\`;
    cap.textContent = label;
    document.body.appendChild(cap);
    setTimeout(() => cap.remove(), 2250);
  }

  function renderWishBubble(wish, anchorX = null) {
    const locked = isCapsuleLocked(wish);
    const el = document.createElement('div');
    el.className = 'wish-bubble' + (locked ? ' locked' : '');
    const leftPx = anchorX ? Math.max(16, Math.min(W - 230, anchorX - 90)) : (8 + Math.random() * 76) * W / 100;
    el.style.left = \`\${leftPx}px\`;
    el.style.setProperty('--drift', \`\${(Math.random() - 0.5) * 130}px\`);
    el.style.setProperty('--dur', \`\${16 + Math.random() * 7}s\`);

    const bodyText = locked ? '🔒 零点解锁的时间胶囊，戳开看看悬念' : escapeHtml(wish.text);
    el.innerHTML = \`
      <div class="wish-meta">
        <span>#\${escapeHtml(wish.tag)}</span>
        <span>\${escapeHtml(wish.author || '匿名')}</span>
      </div>
      <div>\${bodyText}</div>
      <div class="wish-foot">
        <span>✦ \${wish.likes || 0}</span>
        <span>\${currentRoom ? '私密房间' : '跨年广场'}</span>
      </div>
    \`;
    el.addEventListener('click', () => openWishModal(wish.id));
    el.addEventListener('animationend', () => el.remove());
    stageLayer.appendChild(el);
  }

  const slotEls = [document.getElementById('slot0'), document.getElementById('slot1')];
  let slotCursor = 0;

  function launchWishWithIgnition(wish) {
    const slot = slotEls[slotCursor % slotEls.length];
    slotCursor++;
    const hex = PALETTES[wish.colorIdx % PALETTES.length][0];
    slot.style.setProperty('--slot-color', hex);
    slot.classList.add('loaded');
    slot.querySelector('.slot-label').textContent = \`\${wish.author || '匿名'}：\${wish.text}\`;

    setTimeout(() => {
      slot.classList.add('igniting');
      slot.querySelector('.slot-label').textContent = '🔥 引线点燃中...';
      playFuse();
    }, 280);

    setTimeout(() => {
      slot.classList.remove('loaded', 'igniting');
      slot.querySelector('.slot-label').textContent = \`槽位 \${((slotCursor - 1) % 2) + 1} 待装填\`;
      const nx = 0.22 + Math.random() * 0.56;
      const ny = 0.18 + Math.random() * 0.26;
      launchFirework(nx, ny, 1.35, wish.colorIdx, SHAPES[wish.colorIdx % SHAPES.length], wish);
      addEnergy(8);
    }, 820);
  }

  const inspirations = [
    '新的一年，愿所有努力都有回响，所求皆如愿！',
    '把烦恼留在去年，带着风和自由奔向下一程。',
    '希望身边爱的人都健康平安，一起看更多烟花。',
    '今年也要勇敢一点，去想去的地方，见想见的人。'
  ];
  document.getElementById('inspireBtn').addEventListener('click', () => {
    document.getElementById('msgInput').value = inspirations[Math.floor(Math.random() * inspirations.length)];
  });

  document.getElementById('wishForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const author = document.getElementById('authorInput').value.trim() || '匿名旅人';
    const sel = document.getElementById('colorSelect');
    const colorIdx = Number(sel.value);
    const tag = sel.options[sel.selectedIndex].dataset.tag;
    const text = document.getElementById('msgInput').value.trim();
    const capsule = currentRoom ? true : document.getElementById('capsuleCheck').checked;
    if (!text) return;
    try {
      const d = await api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ author, colorIdx, tag, text, capsule })
      });
      const wish = { id: d.message.id, author, colorIdx, tag, text,
        capsule: d.message.capsule, locked: d.message.locked, likes: 0, createdAt: d.message.createdAt };
      await fetchWishes();
      renderRoomBoard();
      launchWishWithIgnition(wish);
      document.getElementById('msgInput').value = '';
      if (!currentRoom) document.getElementById('capsuleCheck').checked = false;
      document.body.classList.remove('keyboard-open');
      if (currentRoom) showToast('已封存进烟花，零点一起打开');
    } catch (err) { showToast(err.message); }
  });

  const modalBg = document.getElementById('modalBg');
  const modalBox = document.getElementById('modalBox');
  function closeModal() { modalBg.classList.remove('open'); }
  modalBg.addEventListener('click', (e) => { if (e.target === modalBg) closeModal(); });

  function openWishModal(wishId) {
    const scopeKey = getCurrentScopeKey();
    const list = loadWishes(scopeKey);
    const wish = list.find(w => w.id === wishId);
    if (!wish) return;
    const locked = isCapsuleLocked(wish);
    const canDelete = isCurrentUserOwner();

    modalBox.innerHTML = \`
      <div style="font-size:12px; color:#fde68a;">#\${escapeHtml(wish.tag)} · \${escapeHtml(wish.author || '匿名旅人')}</div>
      <p>\${locked ? '🔒 这是一封零点时间胶囊，跨年零点后才会解锁真实内容。' : escapeHtml(wish.text)}</p>
      <div class="modal-actions">
        <button id="likeBtn">✦ 点赞 (\${wish.likes || 0})</button>
        <button id="replyFwBtn">放烟花回应</button>
        \${locked ? '' : '<button class="primary" id="exportCardBtn">导出贺卡 PNG</button>'}
        \${canDelete ? '<button id="delWishBtn" style="color:#fda4af;">删除</button>' : ''}
        <button id="closeBtn">关闭</button>
      </div>
    \`;
    modalBg.classList.add('open');

    modalBox.querySelector('#closeBtn').onclick = closeModal;
    modalBox.querySelector('#likeBtn').onclick = async () => {
      try {
        const d = await api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages/' + wish.id + '/like', { method: 'POST' });
        wish.likes = d.likes;
        const c = wishesCache.find(w => w.id === wish.id);
        if (c) c.likes = d.likes;
        addEnergy(3);
        renderRoomBoard();
        openWishModal(wishId);
      } catch (err) { showToast(err.message); }
    };
    modalBox.querySelector('#replyFwBtn').onclick = () => {
      launchFirework(0.25 + Math.random() * 0.5, 0.22 + Math.random() * 0.25, 1.35, wish.colorIdx);
      closeModal();
    };
    const expBtn = modalBox.querySelector('#exportCardBtn');
    if (expBtn) expBtn.onclick = () => exportCardPng(wish);
    const delBtn = modalBox.querySelector('#delWishBtn');
    if (delBtn) delBtn.onclick = async () => {
      try {
        await api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages/' + wishId, {
          method: 'DELETE', headers: { 'x-owner-code': storedOwnerCode() || '' }
        });
        await fetchWishes();
        renderRoomBoard();
        showToast('已删除该条留言');
        closeModal();
      } catch (err) { showToast(err.message); }
    };
  }

  function exportCardPng(wish) {
    const w = 1080, h = 1440;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#040714');
    grad.addColorStop(0.55, '#131d42');
    grad.addColorStop(1, '#1e1b4b');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    for (let i = 0; i < 110; i++) {
      g.fillStyle = \`rgba(255,255,255,\${Math.random() * 0.8})\`;
      g.beginPath();
      g.arc(Math.random() * w, Math.random() * h * 0.75, Math.random() * 2.2, 0, Math.PI * 2);
      g.fill();
    }

    const hex = PALETTES[wish.colorIdx % PALETTES.length][0];
    g.strokeStyle = hex;
    g.lineWidth = 3;
    for (let i = 0; i < 32; i++) {
      const a = (Math.PI * 2 * i) / 32;
      g.beginPath();
      g.moveTo(820 + Math.cos(a) * 35, 310 + Math.sin(a) * 35);
      g.lineTo(820 + Math.cos(a) * 155, 310 + Math.sin(a) * 155);
      g.stroke();
    }

    g.fillStyle = 'rgba(15, 23, 42, 0.78)';
    g.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    g.beginPath();
    g.roundRect(100, 480, w - 200, 620, 36);
    g.fill(); g.stroke();

    g.fillStyle = '#fde68a';
    g.font = 'bold 34px "PingFang SC", sans-serif';
    g.fillText(\`# \${wish.tag}\`, 160, 575);

    g.fillStyle = '#f8fafc';
    g.font = '44px "PingFang SC", sans-serif';
    const maxWidth = w - 320;
    const maxLines = 5;
    const lines = [];
    let line = '';
    for (const ch of String(wish.text || '')) {
      if (g.measureText(line + ch).width > maxWidth) {
        lines.push(line);
        line = ch;
        if (lines.length === maxLines) break;
      } else {
        line += ch;
      }
    }
    if (lines.length < maxLines && line) {
      lines.push(line);
    } else if (lines.length === maxLines) {
      let last = lines[maxLines - 1];
      while (last.length > 1 && g.measureText(last + '…').width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = last + '…';
    }

    let y = 675;
    for (const l of lines) {
      g.fillText(l, 160, y);
      y += 68;
    }

    g.fillStyle = '#cbd5e1';
    g.font = '32px "PingFang SC", sans-serif';
    g.textAlign = 'right';
    g.fillText(\`—— \${wish.author || '匿名旅人'}\`, w - 160, 1030);

    g.textAlign = 'center';
    g.fillStyle = '#94a3b8';
    g.font = '28px "PingFang SC", sans-serif';
    g.fillText(currentRoom ? \`私密夜空 · \${currentRoom}\` : '零点烟花 · 跨年广场', w / 2, 1260);

    const a = document.createElement('a');
    a.download = \`跨年贺卡-\${wish.author || '祝福'}.png\`;
    a.href = c.toDataURL('image/png');
    a.click();
    showToast('已生成贺卡，手机端如未自动存图可长按下载');
  }

  document.getElementById('milestoneBtn').onclick = () => {
    const count = loadWishes(getCurrentScopeKey()).length;
    const m3 = count >= 3 ? '✅' : '⬜';
    const m7 = count >= 7 ? '✅' : '⬜';
    const m12 = count >= 12 ? '✅' : '⬜';
    modalBox.innerHTML = \`
      <h3>夜空收集里程碑（当前 \${count} 条）</h3>
      <p>
        \${m3} <strong>3 份祝福</strong>：彩灯点亮<br/>
        \${m7} <strong>7 份祝福</strong>：夜空飘雪氛围<br/>
        \${m12} <strong>12 份祝福</strong>：满天星光齐放
      </p>
      <div class="modal-actions">
        <button class="primary" id="msOkBtn">知道了</button>
      </div>
    \`;
    modalBg.classList.add('open');
    modalBox.querySelector('#msOkBtn').onclick = closeModal;
  };

  document.getElementById('ownerBtn').onclick = () => {
    if (!currentRoom) {
      modalBox.innerHTML = \`
        <h3>主人码</h3>
        <p>跨年广场是公共的，没有主人。点「建我的房间」建一片自己的私密夜空，建房时会生成专属主人码，换手机输码就能找回管理（删留言）。</p>
        <div class="modal-actions"><button class="primary" id="ownerCloseBtn">知道了</button></div>\`;
      modalBg.classList.add('open');
      modalBox.querySelector('#ownerCloseBtn').onclick = closeModal;
      return;
    }
    const code = storedOwnerCode();
    modalBox.innerHTML = \`
      <h3>夜空主人码（换设备找回管理）</h3>
      <p>
        房间：\${escapeHtml(currentRoom)}\${roomOwnerName ? ' · ' + escapeHtml(roomOwnerName) + ' 的夜空' : ''}<br/>
        管理状态：\${code ? '已激活（可删除留言）' : '未激活'}\${code ? '<br/>本机主人码：<strong>' + escapeHtml(code) + '</strong>' : ''}
      </p>
      <div class="row" style="margin-bottom:12px;">
        <input id="recoverCodeInput" type="text" maxlength="16" placeholder="输入主人码找回权限" style="flex:1;" />
        <button id="recoverBtn">找回</button>
      </div>
      <div class="modal-actions">
        \${code ? '<button id="copyCodeBtn">复制主人码</button>' : ''}
        <button id="ownerCloseBtn">关闭</button>
      </div>
    \`;
    modalBg.classList.add('open');
    modalBox.querySelector('#ownerCloseBtn').onclick = closeModal;
    const copyBtn = modalBox.querySelector('#copyCodeBtn');
    if (copyBtn) copyBtn.onclick = () => { navigator.clipboard?.writeText(code); showToast('主人码已复制'); };
    modalBox.querySelector('#recoverBtn').onclick = async () => {
      const val = modalBox.querySelector('#recoverCodeInput').value.trim().toUpperCase();
      if (!val) return;
      try {
        await api('/api/rooms/' + encodeURIComponent(currentRoom) + '/owner/verify', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: val })
        });
        localStorage.setItem('ny_owner_code_' + currentRoom, val);
        showToast('已找回夜空主人管理权限');
        closeModal();
      } catch (err) { showToast(err.message); }
    };
  };

  const roomBoard = document.getElementById('roomBoard');
  const roomBadge = document.getElementById('roomBadge');
  const tabSquare = document.getElementById('tabSquare');
  const tabRoom = document.getElementById('tabRoom');

  function renderRoomBoard() {
    if (!currentRoom) {
      roomBoard.classList.remove('show');
      roomBadge.style.display = 'none';
      tabSquare.classList.add('active');
      tabRoom.classList.remove('active');
      return;
    }
    tabRoom.classList.add('active');
    tabSquare.classList.remove('active');
    roomBadge.style.display = 'inline';
    roomBadge.textContent = '房间：' + (roomOwnerName ? roomOwnerName + ' 的夜空 · ' : '') + currentRoom;
    roomBoard.classList.add('show');

    const list = loadWishes();
    roomBoard.innerHTML = \`<div style="font-size:12px; color:#fde68a; font-weight:600;">本房间全部留言（\${list.length}）</div>\` +
      list.map(w => {
        const locked = isCapsuleLocked(w);
        return \`<div class="room-item" data-id="\${w.id}">
          <div style="color:#cbd5e1; margin-bottom:2px;">\${escapeHtml(w.author || '匿名')} · #\${escapeHtml(w.tag)} · ✦ \${w.likes || 0}</div>
          <div>\${locked ? '🔒 零点解锁时间胶囊' : escapeHtml(w.text)}</div>
        </div>\`;
      }).join('');
    roomBoard.querySelectorAll('.room-item').forEach(item => {
      item.onclick = () => openWishModal(item.dataset.id);
    });
  }

  tabSquare.onclick = () => {
    currentRoom = null;
    history.replaceState(null, '', location.pathname);
    enterScope(true);
    showToast('已切回跨年广场');
  };

  tabRoom.onclick = () => {
    if (!currentRoom) {
      const last = localStorage.getItem('ny_last_room');
      if (last) {
        currentRoom = last;
        history.replaceState(null, '', '?room=' + encodeURIComponent(currentRoom));
      } else {
        showToast('你还没有私密房间，点「建我的房间」建一片');
        return;
      }
    }
    enterScope(true);
    showToast('私密房间的留言全部封存，零点一起打开');
  };

  document.getElementById('createRoomBtn').onclick = async () => {
    const owner = document.getElementById('authorInput').value.trim() || '房主';
    try {
      const d = await api('/api/rooms', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ owner })
      });
      currentRoom = d.id;
      localStorage.setItem('ny_owner_code_' + d.id, d.ownerCode);
      localStorage.setItem('ny_last_room', d.id);
      history.replaceState(null, '', '?room=' + encodeURIComponent(d.id));
      navigator.clipboard?.writeText(location.href);
      await enterScope(false);
      modalBox.innerHTML = \`
        <h3>你的私密夜空建好了</h3>
        <p>把链接发给朋友，他们的留言会封存进烟花，2027 年 1 月 1 日零点一起打开。<br/><br/>
        主人码：<strong>\${escapeHtml(d.ownerCode)}</strong><br/>
        截图或复制保存好，换手机靠它找回管理，丢了找不回。</p>
        <div class="modal-actions">
          <button class="primary" id="copyLinkBtn">复制房间链接</button>
          <button id="copyOwnerBtn">复制主人码</button>
          <button id="createCloseBtn">开始</button>
        </div>\`;
      modalBg.classList.add('open');
      modalBox.querySelector('#createCloseBtn').onclick = closeModal;
      modalBox.querySelector('#copyLinkBtn').onclick = () => { navigator.clipboard?.writeText(location.href); showToast('链接已复制，发给朋友吧'); };
      modalBox.querySelector('#copyOwnerBtn').onclick = () => { navigator.clipboard?.writeText(d.ownerCode); showToast('主人码已复制'); };
    } catch (err) { showToast(err.message); }
  };

  document.getElementById('soundBtn').onclick = (e) => {
    soundOn = !soundOn;
    e.currentTarget.textContent = soundOn ? '🔊' : '🔇';
  };

  const cdEl = document.getElementById('countdown');
  function tickCountdown() {
    const diff = Math.max(0, APP_CONFIG.unlockTimestamp - Date.now());
    const d = Math.floor(diff / 86400000);
    const h = String(Math.floor((diff % 86400000) / 3600000)).padStart(2, '0');
    const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
    const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
    cdEl.textContent = d > 0 ? \`\${d}天 \${h}:\${m}:\${s}\` : \`\${h}:\${m}:\${s}\`;
  }
  tickCountdown();
  setInterval(tickCountdown, 1000);

  if (currentRoom) localStorage.setItem('ny_last_room', currentRoom);
  enterScope(true);
  setInterval(async () => { await fetchWishes(); renderRoomBoard(); }, 30000);
</script>
</body>
</html>`;
