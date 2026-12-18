// 零点烟花 v3.6 · 极简互动版：每屏一个主要动作，大按钮大字（Cloudflare Workers 单文件版）
// v3.6：邀请海报重做为 1080x1920 竖版（胶囊条/大标题/锁条/场景挂饰/底部奶白卡）。
// v3.5：默认海报邀请存相册、声音+震动反馈、广场只留最新 10 条且全部锁到零点、
// 「我的天空」为默认入口、跨年小窝+6 位房门号串门（老房间自动补门牌）。
// 数据全部走服务器 KV：留言跨手机同步，所有留言零点前服务端不下发内容。
// 部署：粘贴本文件全部代码到 Cloudflare Worker，并绑定 KV，变量名必须是 MESSAGES。
// 可选环境变量 UNLOCK_AT（ISO 时间）仅供测试提前解锁，正式上线不要设置。

const DEFAULT_UNLOCK = '2026-12-31T16:00:00.000Z'; // 北京时间 2027-01-01 00:00
const SQUARE_ID = 'square';
const MAX_MESSAGES = 200;      // 我的天空留言上限
const MAX_SQUARE = 500;        // 广场存储上限（防 KV 被撑爆）；接口只返回最新 10 条
const SQUARE_SHOW = 10;        // 广场只展示最新 10 条，新留言挤掉最旧展示
const NEST_STYLES = ['warm', 'pink', 'blue', 'green']; // 小窝灯光风格
const MAX_PHOTO_BYTES = 200 * 1024; // 单张照片上限 200KB（前端先压缩）
const MAX_PHOTOS_PER_ROOM = 50;     // 每片天空照片数上限，防 KV 被撑爆
const TAGS = ['暴富金星', '浪漫粉樱', '晴空蔚蓝', '平安翡翠'];
const BLOCKED = ['刷单', '赌博', '博彩', '色情', '裸聊', '代开发票', '办证', '网贷', '兼职日结', '加我微信', '加微信赚钱', 'http://', 'https://', 'www.'];
const SQUARE_SEED = [
  { author: '星河', colorIdx: 0, tag: '暴富金星', text: '祝大家新的一年所求皆如愿，财源滚滚！', likes: 9, capsule: true },
  { author: '晚风', colorIdx: 3, tag: '平安翡翠', text: '愿身边每一个在意的人都健康平安、岁岁欢愉。', likes: 14, capsule: true },
  { author: '匿名好友', colorIdx: 1, tag: '浪漫粉樱', text: '零点见，准备好一起拆愿望了吗？', likes: 5, capsule: true },
  { author: '远行客', colorIdx: 2, tag: '晴空蔚蓝', text: '把遗憾留在昨天，去追下一场海边的日出。', likes: 7, capsule: true }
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
function randDoorCode() {
  // 6 位房门号：数字+字母混排、避开易混字符，好记好输
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += chars[b % chars.length];
  return out;
}
function normalizeDoorCode(code) {
  return String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}
// 给房间分配唯一房门号并写索引 door:<code> -> roomId（KV 无事务，靠生成后查索引重试）
async function assignDoorCode(env, room) {
  for (let i = 0; i < 20; i++) {
    const code = randDoorCode();
    const taken = await env.MESSAGES.get('door:' + code);
    if (taken && taken !== room.id) continue;
    room.doorCode = code;
    await env.MESSAGES.put('door:' + code, room.id);
    return code;
  }
  return null;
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
// 照片校验：只收 jpeg/png/webp 的 data URL，解码后不超过 200KB。返回 null=没照片，false=不合格
function validPhoto(photo) {
  if (photo == null || photo === '') return null;
  if (typeof photo !== 'string') return false;
  const m = photo.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return false;
  const b64 = m[2];
  if (b64.length % 4 !== 0) return false;
  const pad = b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0);
  const bytes = (b64.length / 4) * 3 - pad;
  if (bytes <= 0 || bytes > MAX_PHOTO_BYTES) return false;
  return photo;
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
  if (raw) {
    const room = JSON.parse(raw);
    if (!room.square) {
      // 老房间自动补房门号与小窝风格，补完写回
      let dirty = false;
      if (!room.doorCode) { await assignDoorCode(env, room); dirty = true; }
      else if (!(await env.MESSAGES.get('door:' + room.doorCode))) {
        await env.MESSAGES.put('door:' + room.doorCode, room.id);
      }
      if (!NEST_STYLES.includes(room.nestStyle)) { room.nestStyle = 'warm'; dirty = true; }
      if (dirty) await env.MESSAGES.put('room:' + id, JSON.stringify(room));
    }
    return room;
  }
  if (id !== SQUARE_ID) return null;
  const room = { id: SQUARE_ID, owner: '广场', created: now, square: true };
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
function pubMessage(m, unlocked, forceCapsule) {
  // 广场留言一律封存到零点（forceCapsule）；老留言没有 capsule 字段也按封存处理
  const capsule = forceCapsule ? true : m.capsule !== false;
  const locked = capsule && !unlocked;
  const pub = {
    id: m.id,
    from: m.from || m.author || '匿名好友',
    author: m.author || m.from || '匿名好友',
    color: m.colorIdx != null ? m.colorIdx : (m.color || 0),
    colorIdx: m.colorIdx != null ? m.colorIdx : (m.color || 0),
    tag: m.tag || TAGS[(m.colorIdx != null ? m.colorIdx : (m.color || 0)) % TAGS.length],
    capsule, locked,
    hasPhoto: !!m.photo,
    likes: m.likes || 0,
    created: m.created, createdAt: m.created
  };
  if (!locked) pub.text = m.text;
  // 照片一律封存到零点：未解锁时绝不下发 photo 数据，只告诉前端「有照片」
  if (unlocked && m.photo) pub.photo = m.photo;
  return pub;
}

async function handleApi(request, env, url) {
  if (!env.MESSAGES) return json({ error: '服务器还没绑定 KV（变量名 MESSAGES），请先完成部署设置' }, 500);
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const now = Date.now();
  const unlock = unlockAt(env);
  const unlocked = now >= unlock;

  if (url.pathname === '/api/health') return json({ ok: true, now, unlockAt: unlock, unlocked });

  // POST /api/rooms  建我的天空（主人码服务端生成只存哈希；同时生成房门号与小窝）
  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    if (!(await rateLimit(env, request, 'room', 20))) return json({ error: '建得太频繁了，稍后再试' }, 429);
    const body = await readJson(request);
    const owner = clean(body.owner, 12) || '房主';
    if (hasBlocked(owner)) return json({ error: '昵称里有不能用的词，换一个' }, 400);
    const id = randId(8);
    const ownerCode = randOwnerCode();
    const room = { id, owner, ownerCodeHash: await sha256(ownerCode), created: now, nestStyle: 'warm' };
    await assignDoorCode(env, room);
    await env.MESSAGES.put('room:' + id, JSON.stringify(room));
    return json({ id, owner, ownerCode, doorCode: room.doorCode, nestStyle: room.nestStyle, unlockAt: unlock });
  }

  // GET /api/door/:code  按房门号串门（限频防枚举）
  if (request.method === 'GET' && parts.length === 3 && parts[1] === 'door') {
    if (!(await rateLimit(env, request, 'door', 20))) return json({ error: '输太多次了，歇一会儿再串门' }, 429);
    const code = normalizeDoorCode(parts[2]);
    if (code.length !== 6) return json({ error: '房门号是 6 位，再核对一下' }, 400);
    const roomId = await env.MESSAGES.get('door:' + code);
    if (!roomId) return json({ error: '没找到这个房门号，再核对一下' }, 404);
    const room = await getRoom(env, roomId, now);
    if (!room || room.square) return json({ error: '没找到这个房门号，再核对一下' }, 404);
    return json({ id: room.id, owner: room.owner, doorCode: room.doorCode, nestStyle: room.nestStyle || 'warm' });
  }

  // POST /api/rooms/:id/nest  改小窝风格（主人码校验）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'nest') {
    const room = await getRoom(env, parts[2], now);
    if (!room || room.square) return json({ error: '这片天空不存在' }, 404);
    const body = await readJson(request);
    const code = request.headers.get('x-owner-code') || body.code || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有天空主人能布置小窝' }, 403);
    if (!NEST_STYLES.includes(body.style)) return json({ error: '没有这种小窝风格' }, 400);
    room.nestStyle = body.style;
    await env.MESSAGES.put('room:' + room.id, JSON.stringify(room));
    return json({ ok: true, nestStyle: room.nestStyle, doorCode: room.doorCode });
  }

  // GET /api/rooms/:id  读天空/广场（所有留言零点前不返回内容；广场只给最新 10 条）
  if (request.method === 'GET' && parts.length === 3 && parts[1] === 'rooms') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片天空不存在，链接可能抄错了' }, 404);
    const all = await listMessages(env, room.id); // 新的在前
    // 广场只保留展示最新 10 条：数据可保留在 KV，接口只给 10 条，新留言挤掉最旧展示
    const shown = room.square ? all.slice(0, SQUARE_SHOW) : all;
    const messages = shown.map(m => pubMessage(m, unlocked, !!room.square));
    const count = messages.length;
    const nextMilestone = [3, 7, 12].find(t => count < t) || null;
    return json({ id: room.id, owner: room.owner, square: !!room.square, created: room.created, unlocked, unlockAt: unlock, now, count, totalCount: all.length, doorCode: room.square ? null : (room.doorCode || null), nestStyle: room.square ? null : (room.nestStyle || 'warm'), nextMilestone, remainingToMilestone: nextMilestone ? nextMilestone - count : 0, messages });
  }

  // POST /api/rooms/:id/messages  留言（我的天空与广场一律封存到零点，不公开）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片天空不存在，链接可能抄错了' }, 404);
    if (!(await rateLimit(env, request, 'msg', 30))) return json({ error: '留言太频繁了，歇一会儿再来' }, 429);
    const body = await readJson(request);
    const author = clean(body.author != null ? body.author : body.from, 12) || '匿名好友';
    const text = clean(body.text, 200);
    const rawColor = body.colorIdx != null ? body.colorIdx : body.color;
    const colorIdx = Number.isInteger(rawColor) && rawColor >= 0 && rawColor <= 3 ? rawColor : 0;
    const tag = TAGS.includes(body.tag) ? body.tag : TAGS[colorIdx];
    const capsule = true; // 广场也全部锁住不公开，取消即时公开与胶囊勾选
    if (!text) return json({ error: '先写一句话再封存' }, 400);
    const photo = validPhoto(body.photo);
    if (photo === false) return json({ error: '照片太大了或格式不对，换一张小一点的' }, 400);
    if (hasBlocked(author) || hasBlocked(text)) return json({ error: '内容里有不能用的词，改一下再发' }, 400);
    const existing = await listMessages(env, parts[2]);
    if (existing.length >= (room.square ? MAX_SQUARE : MAX_MESSAGES)) return json({ error: '这片天空已经挂满了' }, 400);
    if (photo && existing.filter(m => m.photo).length >= MAX_PHOTOS_PER_ROOM) return json({ error: '这片天空的照片已经挂满了，不带照片也能留言' }, 400);
    const msg = {
      id: randId(10), from: author, author, color: colorIdx, colorIdx, tag, text,
      capsule, likes: 0, created: now
    };
    if (photo) msg.photo = photo;
    await env.MESSAGES.put('msg:' + parts[2] + ':' + msg.id, JSON.stringify(msg));
    return json({ ok: true, message: pubMessage(msg, unlocked, !!room.square), count: room.square ? Math.min(SQUARE_SHOW, existing.length + 1) : existing.length + 1 });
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
    if (!room) return json({ error: '这片天空不存在' }, 404);
    const body = await readJson(request);
    if (!(await ownerCodeOk(room, body.code))) return json({ ok: false, error: '主人码不对' }, 403);
    return json({ ok: true });
  }

  // DELETE /api/rooms/:id/messages/:mid  主人删留言（带主人码；广场无主人，不可删）
  if (request.method === 'DELETE' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这片天空不存在' }, 404);
    const code = request.headers.get('x-owner-code') || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有天空主人能删留言' }, 403);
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
<html lang="zh-CN" style="background:#040714">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>零点烟花 · 我的天空</title>
  <meta name="description" content="建一片天空，让朋友把话留在这里。留言封存，零点前只能看到谁来过。1月1日零点，一起打开。" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="零点烟花" />
  <meta property="og:title" content="零点烟花 · 朋友的话，零点一起打开" />
  <meta property="og:description" content="来我的天空留一句话吧。零点前我只能看到你来过，写了什么，零点才能看到。微信里点继续访问就能打开。" />
  <meta property="og:url" content="https://go.lingdian2027.top/" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="零点烟花 · 朋友的话，零点一起打开" />
  <meta name="twitter:description" content="来我的天空留一句话吧。零点前只能看到谁来过，零点一起打开。" />
  <script>
  // 微信兼容兜底（ES5）：主脚本报错/旧内核不支持新语法时不白屏
  window.__bootOk=false;
  window.__showBootError=function(msg){
    var el=document.getElementById('bootFallback');
    if(el){el.style.display='block';
      var m=document.getElementById('bootErrorMsg');
      if(m&&msg)m.textContent='页面脚本出错：'+String(msg).slice(0,120);}
  };
  window.onerror=function(msg){ if(!window.__bootOk)window.__showBootError(msg); };
  setTimeout(function(){ if(!window.__bootOk)window.__showBootError('加载超时，可能是微信内置浏览器不兼容'); },6000);
  function __copyLinkFallback(){
    var t=location.href,ta=document.createElement('textarea');
    ta.value=t;ta.style.position='fixed';ta.style.opacity='0';
    document.body.appendChild(ta);ta.select();
    try{document.execCommand('copy');alert('链接已复制，粘贴到浏览器打开');}
    catch(e){prompt('长按复制链接，到浏览器打开',t);}
    document.body.removeChild(ta);
  }
  </script>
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

    .input-wrap { position: relative; display: inline-flex; }
    .input-wrap.author-wrap { flex: 0 0 auto; }
    .input-wrap.msg-wrap { flex: 1 1 175px; }
    input#authorInput { width: 96px; padding-right: 34px; }
    input#msgInput { flex: 1; width: 100%; padding-right: 52px; }
    .char-count {
      position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
      font-size: 10px; color: var(--muted); pointer-events: none;
      font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .char-count.warn { color: #fbbf24; }
    .char-count.full { color: #fb7185; font-weight: 600; }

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

    /* ===== v3 个人天空主页 ===== */
    #snowLayer, #cityLights { position: fixed; inset: 0; z-index: 1; pointer-events: none; opacity: 0; transition: opacity 1s ease; }
    body.ms-snow #snowLayer { opacity: 1; }
    body.ms-lights #cityLights { opacity: 1; }
    .snowflake { position: absolute; top: -4vh; color: #fff; animation: snowfall linear infinite; }
    @keyframes snowfall { to { transform: translate3d(var(--sway, 20px), 108vh, 0) rotate(300deg); } }
    #cityLights { top: auto; height: 15vh;
      background:
        radial-gradient(circle at 8% 72%, #fde68a 0 2px, transparent 3px),
        radial-gradient(circle at 18% 58%, #fbbf24 0 2px, transparent 3px),
        radial-gradient(circle at 31% 76%, #fde68a 0 2px, transparent 3px),
        radial-gradient(circle at 46% 62%, #fca5a5 0 2px, transparent 3px),
        radial-gradient(circle at 58% 74%, #fde68a 0 2px, transparent 3px),
        radial-gradient(circle at 71% 56%, #93c5fd 0 2px, transparent 3px),
        radial-gradient(circle at 84% 70%, #fde68a 0 2px, transparent 3px),
        radial-gradient(circle at 94% 60%, #fbbf24 0 2px, transparent 3px),
        linear-gradient(to top, rgba(2,6,23,0.92) 0 38%, transparent 39%),
        repeating-linear-gradient(90deg, rgba(2,6,23,0.85) 0 34px, transparent 34px 52px);
      background-size: 100% 100%,100% 100%,100% 100%,100% 100%,100% 100%,100% 100%,100% 100%,100% 100%,100% 100%,100% 62%;
      background-position: bottom; background-repeat: no-repeat;
      filter: drop-shadow(0 0 12px rgba(251,191,36,0.35)); }
    #bigFwBadge { position: fixed; top: 15vh; right: 5vw; z-index: 2; pointer-events: none; display: none;
      font-size: 11px; color: #fef08a; padding: 5px 10px; border-radius: 999px;
      border: 1px solid rgba(251,191,36,0.6); background: rgba(69,26,3,0.55); box-shadow: 0 0 24px rgba(251,191,36,0.5);
      animation: badgePulse 1.6s ease-in-out infinite alternate; }
    body.ms-bigfw #bigFwBadge { display: block; }
    @keyframes badgePulse { from { transform: scale(1); } to { transform: scale(1.07); } }

    #profileHero { position: fixed; top: 58px; left: 50%; transform: translateX(-50%); z-index: 6;
      width: min(560px, calc(100% - 24px)); text-align: center; pointer-events: none; }
    #profileHero h1 { font-size: clamp(26px, 7vw, 40px); letter-spacing: 1px; text-shadow: 0 2px 24px rgba(0,0,0,0.8); }
    #heroCountdown { margin-top: 6px; font-size: 14px; color: #fde68a; text-shadow: 0 1px 10px rgba(0,0,0,0.9); }
    #heroCount { margin-top: 8px; display: inline-block; padding: 4px 14px; border-radius: 999px;
      background: rgba(13,20,44,0.72); border: 1px solid rgba(251,191,36,0.45); font-size: 13px; }
    #heroMilestone { margin-top: 7px; font-size: 12px; color: #cbd5e1; text-shadow: 0 1px 8px rgba(0,0,0,0.9); }
    #homeCreate { margin-top: 16px; pointer-events: auto; display: none; flex-direction: column; gap: 10px; align-items: center; }
    body.view-home #homeCreate { display: flex; }
    #homeCreate input { width: min(320px, 86vw); text-align: center; font-size: 16px; padding: 12px; border-radius: 14px; }
    #homeCreateBtn { width: min(320px, 86vw); padding: 14px; font-size: 17px; border-radius: 14px; }
    #squareEntry { background: transparent; border: none; color: #94a3b8; font-size: 13px; text-decoration: underline; }

    #ornamentLayer { position: fixed; inset: 0; z-index: 4; pointer-events: none; }
    .ornament { position: absolute; transform: translate(-50%, -50%); pointer-events: auto; cursor: pointer;
      display: flex; flex-direction: column; align-items: center; gap: 2px; background: none; border: none; padding: 4px; }
    .ornament .orb { width: 17px; height: 17px; border-radius: 50%;
      background: radial-gradient(circle at 35% 32%, #fff 0 18%, var(--orb) 46%, rgba(0,0,0,0.35) 100%);
      box-shadow: 0 0 16px var(--orb), 0 0 34px var(--orb); animation: orbTwinkle 2.4s ease-in-out infinite alternate; }
    @keyframes orbTwinkle { from { transform: scale(0.9); } to { transform: scale(1.14); } }
    .ornament .who { font-size: 11px; color: #fffbeb; padding: 1px 7px; border-radius: 999px;
      background: rgba(10,16,36,0.66); border: 1px solid rgba(255,255,255,0.16); white-space: nowrap; max-width: 96px;
      overflow: hidden; text-overflow: ellipsis; }
    #emptySky { position: fixed; top: 46vh; left: 50%; transform: translateX(-50%); z-index: 4; display: none;
      color: #cbd5e1; font-size: 14px; text-align: center; text-shadow: 0 1px 10px rgba(0,0,0,0.9); pointer-events: none; width: 90vw; }

    #bottomPanel { position: fixed; left: 50%; bottom: var(--bottom-offset); transform: translateX(-50%); z-index: 11;
      width: min(560px, calc(100% - 20px)); display: none; flex-direction: column; gap: 10px; }
    body.view-room #bottomPanel, body.view-home #bottomPanel { display: flex; }
    body.composer-open #bottomPanel { display: none; }
    .steps { display: flex; justify-content: space-between; gap: 6px; padding: 9px 12px; border-radius: 14px;
      background: var(--glass); backdrop-filter: blur(12px); border: 1px solid var(--border); font-size: 11px; color: var(--muted); text-align: center; }
    .steps b { display: block; color: var(--text); font-size: 12px; margin-bottom: 2px; }
    .dual-btns { display: flex; gap: 10px; }
    .dual-btns button { flex: 1; padding: 14px 6px; font-size: 15px; border-radius: 14px; font-weight: 600; }
    #inviteBtn { background: rgba(255,255,255,0.13); }
    body.view-room .composer, body.view-home .composer { display: none; }
    body.composer-open .composer { display: block; }
    body.view-home .launcher-dock, body.view-room .launcher-dock { display: none; }
    body.view-room .room-board { display: none !important; }
    .poster-img { width: 100%; border-radius: 14px; margin: 10px 0; }
    #bootFallback { position: fixed; inset: 0; z-index: 99; display: none; background: #040714; color: #f8fafc;
      padding: 18vh 28px 0; text-align: center; font-size: 15px; line-height: 1.7; }
    #bootFallback h2 { font-size: 26px; margin-bottom: 12px; }
    #bootFallback button { margin-top: 20px; padding: 13px 26px; font-size: 16px; border-radius: 14px; border: none;
      background: linear-gradient(135deg, #f59e0b, #ec4899); color: #fff; font-weight: 600; }
    #bootErrorMsg { color: #94a3b8; font-size: 12px; margin-top: 14px; word-break: break-all; }

    /* ===== v3.3 极简：每屏一个主要动作 ===== */
    .topbar { display: none; top: 52px; }
    body.more-open .topbar { display: flex; }
    #moreBtn { position: fixed; top: 12px; right: 12px; z-index: 13; padding: 6px 12px;
      border-radius: 999px; background: rgba(13,20,44,0.55); border: 1px solid var(--border);
      color: var(--muted); font-size: 12px; }
    #profileHero { top: 9vh; }
    #profileHero h1 { font-size: clamp(32px, 9vw, 46px); }
    #heroCountdown { font-size: 16px; }
    #heroCount { font-size: 15px; padding: 6px 18px; }
    #heroMilestone { font-size: 14px; }
    #homeCreate { margin-top: 26px; gap: 14px; }
    #homeCreate input { width: min(340px, 88vw); font-size: 19px; padding: 17px; border-radius: 16px; }
    #homeCreateBtn { width: min(340px, 88vw); padding: 19px; font-size: 21px; border-radius: 16px; font-weight: 700; }
    #homeHint { font-size: 15px; color: #e2e8f0; text-shadow: 0 1px 10px rgba(0,0,0,0.9); }
    #squareEntry { font-size: 12px; opacity: 0.75; }
    .steps { display: none; }
    .dual-btns { flex-direction: column; gap: 8px; }
    .dual-btns button { width: 100%; border-radius: 16px; }
    .dual-btns button.main-action { padding: 19px 6px; font-size: 21px; font-weight: 700; }
    .dual-btns button.sub-action { padding: 11px 6px; font-size: 15px; font-weight: 400;
      background: rgba(255,255,255,0.08); }
    #posterSmall { background: none; border: none; color: var(--muted); font-size: 13px;
      text-decoration: underline; padding: 4px; display: none; }
    body.is-owner #posterSmall { display: block; }
    body.view-room .room-board { display: none !important; top: auto; bottom: 190px; max-height: 34vh; }
    body.view-room.who-open .room-board { display: flex !important; }
    .composer { padding: 16px; border-radius: 20px; }
    .composer .row { flex-direction: column; align-items: stretch; gap: 10px; }
    .input-wrap.msg-wrap, .input-wrap.author-wrap { flex: none; width: 100%; }
    textarea#msgInput { width: 100%; min-height: 96px; font-size: 19px; line-height: 1.5;
      padding: 14px 56px 14px 14px; border-radius: 14px; resize: none; font-family: inherit;
      color: var(--text); border: 1px solid var(--border); background: rgba(2,6,23,0.62); outline: none; }
    input#authorInput { width: 100%; font-size: 16px; padding: 13px 48px 13px 14px; border-radius: 14px; }
    .char-count { font-size: 13px; right: 12px; }
    textarea#msgInput + .char-count { top: auto; bottom: 12px; transform: none; }
    #submitBtn { width: 100%; padding: 18px; font-size: 21px; font-weight: 700; border-radius: 16px; }
    #composerTitle { font-size: 19px; font-weight: 700; margin-bottom: 12px; }
    .composer-tools { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .small-link { background: none; border: none; color: var(--muted); font-size: 13px;
      text-decoration: underline; padding: 4px 2px; }
    #colorSelect { display: none; font-size: 15px; padding: 10px; }
    #colorSelect.show { display: block; }
    .modal-box h3 { font-size: 22px; }
    .modal-box p { font-size: 16px; }
    .modal-actions { flex-direction: column; align-items: stretch; }
    .modal-actions button { padding: 15px; font-size: 17px; border-radius: 14px; }
    .modal-actions button.primary { font-size: 19px; font-weight: 700; padding: 18px; }
    .modal-actions button.plain { background: none; border: none; color: var(--muted);
      font-size: 14px; text-decoration: underline; padding: 6px; }

    /* ===== v3.4：骨架屏 / 网络提示 / 照片 ===== */
    #skeleton { position: fixed; left: 50%; top: 34vh; transform: translateX(-50%); z-index: 5;
      text-align: center; color: #cbd5e1; font-size: 15px; pointer-events: none; }
    #skeleton .sk-bar { width: 180px; height: 14px; margin: 12px auto; border-radius: 999px;
      background: linear-gradient(90deg, rgba(255,255,255,0.08), rgba(255,255,255,0.28), rgba(255,255,255,0.08));
      background-size: 200% 100%; animation: skPulse 1.2s ease-in-out infinite; }
    #skeleton .sk-bar.short { width: 110px; }
    @keyframes skPulse { from { background-position: 120% 0; } to { background-position: -80% 0; } }
    #netError { position: fixed; left: 50%; bottom: 170px; transform: translateX(-50%); z-index: 14;
      display: none; width: min(420px, calc(100% - 32px)); text-align: center; padding: 14px 16px;
      border-radius: 16px; background: rgba(69,10,10,0.88); border: 1px solid rgba(248,113,113,0.55);
      font-size: 15px; line-height: 1.6; }
    #netError button { margin-top: 10px; width: 100%; padding: 13px; font-size: 17px; font-weight: 700;
      border-radius: 12px; border: none; background: linear-gradient(135deg, #f59e0b, #ec4899); color: #fff; }
    #photoRow { display: flex; align-items: center; gap: 10px; }
    #photoPreview { display: none; width: 54px; height: 54px; object-fit: cover; border-radius: 12px;
      border: 1px solid var(--border); }
    #photoRemove { display: none; }
    .wish-photo { width: 100%; max-height: 46vh; object-fit: contain; border-radius: 14px; margin: 10px 0; }
    .room-item img { width: 100%; max-height: 180px; object-fit: cover; border-radius: 10px; margin-top: 6px; }

    /* ===== v3.5：跨年小窝 / 房门号 / 声音开关 / 海报邀请 ===== */
    #soundToggleBtn { position: fixed; top: 12px; right: 76px; z-index: 13; padding: 6px 12px;
      border-radius: 999px; background: rgba(13,20,44,0.55); border: 1px solid var(--border);
      color: var(--muted); font-size: 12px; }
    body.view-square #bottomPanel { display: flex; }
    body.view-square #nest { display: none; }
    #nest { --nest-light: #fbbf24; --nest-wall: #3b2f4a; --nest-roof: #7c2d3e;
      display: flex; flex-direction: column; align-items: center; gap: 4px;
      padding: 6px 10px 8px; border-radius: 16px;
      background: rgba(10,16,36,0.55); border: 1px solid var(--border); backdrop-filter: blur(10px); }
    #nest[data-style="pink"] { --nest-light: #f472b6; --nest-wall: #4a2f42; --nest-roof: #8a2d5e; }
    #nest[data-style="blue"] { --nest-light: #38bdf8; --nest-wall: #24344f; --nest-roof: #1e3a5f; }
    #nest[data-style="green"] { --nest-light: #34d399; --nest-wall: #234038; --nest-roof: #14532d; }
    #nestSvg { width: min(210px, 56vw); height: auto; display: block; }
    #nestSvg .nest-wall { fill: var(--nest-wall); }
    #nestSvg .nest-roof { fill: var(--nest-roof); }
    #nestSvg .nest-light { fill: var(--nest-light); filter: drop-shadow(0 0 6px var(--nest-light)); }
    #nestSvg .nest-door { fill: #1f2937; stroke: var(--nest-light); stroke-width: 1.5; }
    #nestSvg .nest-smoke { fill: rgba(226,232,240,0.55); animation: nestSmoke 3s ease-in-out infinite alternate; }
    @keyframes nestSmoke { from { transform: translateY(0); opacity: 0.5; } to { transform: translateY(-5px); opacity: 0.9; } }
    #nestInfo { display: flex; align-items: center; gap: 10px; font-size: 14px; }
    #doorPlate { font-size: 19px; font-weight: 800; letter-spacing: 3px; color: #fde68a;
      padding: 3px 12px; border-radius: 10px; border: 1px solid rgba(251,191,36,0.55);
      background: rgba(69,26,3,0.55); font-variant-numeric: tabular-nums; }
    #nestStyles { display: none; gap: 6px; }
    body.is-owner #nestStyles { display: flex; }
    #nestStyles button { padding: 6px 10px; font-size: 12px; border-radius: 999px; }
    #nestStyles button.active { border-color: var(--gold); color: #fde68a; }
    #visitRow { display: flex; gap: 6px; width: 100%; }
    #doorInput { flex: 1; text-align: center; font-size: 16px; letter-spacing: 3px;
      text-transform: uppercase; padding: 10px; border-radius: 12px; min-width: 0; }
    #visitBtn { padding: 10px 18px; font-size: 15px; font-weight: 700; border-radius: 12px; }
    #savePosterBtn { width: 100%; padding: 18px; font-size: 20px; font-weight: 800; border-radius: 16px; }
    .poster-hint { text-align: center; font-size: 14px; color: #fde68a; margin: 4px 0 10px; }
  </style>
</head>
<body class="view-home" style="background:#040714;color:#f8fafc">
  <div id="bootFallback">
    <h2>零点烟花</h2>
    <p>朋友的话封存进烟花，2027 年 1 月 1 日零点一起打开。</p>
    <p>当前浏览器没能正常打开页面，复制链接到手机浏览器试试。</p>
    <button onclick="__copyLinkFallback()">复制链接到浏览器打开</button>
    <div id="bootErrorMsg"></div>
  </div>
  <noscript><div style="position:fixed;inset:0;z-index:100;background:#040714;color:#f8fafc;padding:18vh 28px;text-align:center">零点烟花需要开启 JavaScript 才能打开，请复制链接到浏览器访问。</div></noscript>
  <script>
    const APP_CONFIG = {
      unlockTimestamp: Date.parse('2026-12-31T16:00:00.000Z'), // 2027-01-01 00:00 北京时间，写死不按年份算
      realtimeEnabled: false
    };
  </script>

  <canvas id="sky"></canvas>
  <div id="skeleton"><div>正在打开天空…</div><div class="sk-bar"></div><div class="sk-bar short"></div></div>
  <div id="netError"><div id="netErrorMsg">网络不太好，没打开。</div><button id="netRetryBtn">再试一次</button></div>
  <div id="snowLayer"></div>
  <div id="cityLights"></div>
  <div id="bigFwBadge">🎆 12 个朋友集齐了，零点有大烟花</div>
  <div id="ornamentLayer"></div>
  <div id="emptySky">还没有人来<br/>发海报邀请朋友，或告诉他们你的房门号</div>
  <header id="profileHero">
    <h1 id="heroTitle">零点烟花</h1>
    <div id="heroCountdown">1月1日 00:00 一起绽放</div>
    <div><span id="heroCount">已收到 0 枚烟花</span></div>
    <div id="heroMilestone"></div>
    <div id="homeCreate">
      <div id="homeHint">朋友给你留的话，零点一起打开</div>
      <input id="homeNameInput" type="text" maxlength="12" placeholder="你的名字" />
      <button id="homeCreateBtn" class="primary">建我的天空</button>
      <button id="squareEntry">去广场看看</button>
    </div>
  </header>
  <div id="bottomPanel">
    <div id="nest" data-style="warm">
      <svg id="nestSvg" viewBox="0 0 220 118" aria-label="跨年小窝">
        <circle class="nest-smoke" cx="168" cy="14" r="6"></circle>
        <circle class="nest-smoke" cx="176" cy="6" r="4"></circle>
        <rect x="158" y="22" width="14" height="26" fill="#475569"></rect>
        <polygon class="nest-roof" points="28,58 110,14 192,58"></polygon>
        <rect class="nest-wall" x="46" y="56" width="128" height="52" rx="4"></rect>
        <rect class="nest-light" x="60" y="68" width="24" height="22" rx="3"></rect>
        <rect class="nest-light" x="136" y="68" width="24" height="22" rx="3"></rect>
        <rect class="nest-door" x="99" y="72" width="24" height="36" rx="3"></rect>
        <circle class="nest-light" cx="118" cy="91" r="2.4"></circle>
        <rect x="64" y="96" width="18" height="6" rx="3" fill="#94a3b8"></rect>
        <rect x="140" y="96" width="18" height="6" rx="3" fill="#94a3b8"></rect>
        <ellipse cx="110" cy="112" rx="96" ry="7" fill="rgba(226,232,240,0.85)"></ellipse>
      </svg>
      <div id="nestInfo"><span id="nestTitle">跨年小窝</span><span id="doorPlate">房门号 ------</span></div>
      <div id="nestStyles">
        <button type="button" data-style="warm">暖黄灯</button>
        <button type="button" data-style="pink">粉色灯</button>
        <button type="button" data-style="blue">蓝色灯</button>
        <button type="button" data-style="green">绿色灯</button>
      </div>
      <div id="visitRow">
        <input id="doorInput" type="text" maxlength="6" placeholder="输入朋友房门号" autocomplete="off" />
        <button id="visitBtn" class="primary">串门</button>
      </div>
    </div>
    <div class="dual-btns" id="dualBtns">
      <button id="giveBtn" class="primary main-action">给 TA 留一句话</button>
      <button id="inviteBtn" class="sub-action">邀请朋友</button>
      <button id="whoBtn" class="sub-action" style="display:none;">看谁来过</button>
      <button id="posterSmall">复制邀请链接</button>
    </div>
  </div>

  <div id="stage-layer"></div>

  <button id="soundToggleBtn">🔊 声音</button>
  <button id="moreBtn">更多</button>
  <div class="topbar">
    <div class="group-pill">
      <div class="mode-switch">
        <button class="mode-btn active" id="tabSquare">广场</button>
        <button class="mode-btn" id="tabRoom">我的天空</button>
      </div>
      <span id="roomBadge" style="color:#fde68a; display:none;"></span>
      <button id="createRoomBtn" style="padding:4px 9px; font-size:11px;">建我的天空</button>
    </div>

    <div class="group-pill">
      <span>⏳ <strong id="countdown">--:--:--</strong></span>
      <div class="energy-wrap" title="全员能量满格触发齐放">
        <span>⚡</span>
        <div class="energy-bar"><div class="energy-fill" id="energyFill"></div></div>
        <span id="energyPct">35%</span>
      </div>
      <button id="milestoneBtn" style="padding:4px 8px; font-size:11px;">还差几个</button>
      <button id="ownerBtn" style="padding:4px 8px; font-size:11px;">主人码</button>
      <button id="soundBtn" style="padding:4px 8px; font-size:11px;">🔊</button>
    </div>
  </div>

  <aside class="room-board" id="roomBoard"></aside>
  <div class="toast" id="toast"></div>

  <div class="launcher-dock" id="launcherDock">
    <div class="slot" id="slot0"><span class="warhead"></span><span class="slot-label">等一句话</span></div>
    <div class="slot" id="slot1"><span class="warhead"></span><span class="slot-label">等一句话</span></div>
  </div>

  <form class="composer" id="wishForm">
    <div id="composerTitle">留一句话</div>
    <div class="row">
      <span class="input-wrap msg-wrap"><textarea id="msgInput" maxlength="120" placeholder="写一句话，零点 TA 才能看到" required></textarea><span class="char-count" id="msgCount">0/120</span></span>
      <span class="input-wrap author-wrap"><input id="authorInput" type="text" maxlength="12" placeholder="你的名字（不写也行）" /><span class="char-count" id="authorCount">0/12</span></span>
      <button type="submit" class="primary" id="submitBtn">挂上去</button>
    </div>
    <div id="photoRow">
      <button type="button" class="small-link" id="photoBtn">加一张照片（可不加，零点一起打开）</button>
      <img id="photoPreview" alt="照片预览" />
      <button type="button" class="small-link" id="photoRemove">不要这张了</button>
      <input type="file" id="photoInput" accept="image/*" style="display:none;" />
    </div>
    <div class="subrow">
      <label class="check-inline" id="capsuleLabel">
        <input type="checkbox" id="capsuleCheck" />
        <span>零点再打开</span>
      </label>
      <span class="composer-tools">
        <button type="button" class="small-link" id="inspireBtn">没想好？帮我想一句</button>
        <button type="button" class="small-link" id="colorToggle">换个颜色</button>
        <select id="colorSelect" title="烟花颜色">
          <option value="0" data-hex="#fbbf24" data-tag="暴富金星">🟡 金色</option>
          <option value="1" data-hex="#f472b6" data-tag="浪漫粉樱">🩷 粉色</option>
          <option value="2" data-hex="#38bdf8" data-tag="晴空蔚蓝">🩵 蓝色</option>
          <option value="3" data-hex="#34d399" data-tag="平安翡翠">💚 绿色</option>
        </select>
      </span>
      <span id="chargeText" style="display:none;"></span>
    </div>
  </form>

  <div class="modal-bg" id="modalBg">
    <div class="modal-box" id="modalBox"></div>
  </div>

  <script>
  // ===== 微信兼容层 =====
  function lsGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
  function lsSet(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }
  function safeReplaceState(u){ try{ history.replaceState(null,'',u); }catch(e){} }
  function roundRectPath(g,x,y,w,h,r){
    if(g.roundRect){ g.beginPath(); g.roundRect(x,y,w,h,r); return; }
    r=Math.min(r,w/2,h/2); g.beginPath();
    g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r);
    g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath();
  }
  function copyFallback(t,okMsg){
    var ta=document.createElement('textarea'); ta.value=t;
    ta.style.position='fixed'; ta.style.opacity='0';
    document.body.appendChild(ta); ta.select();
    var ok=false; try{ ok=document.execCommand('copy'); }catch(e){}
    document.body.removeChild(ta);
    showToast(ok?okMsg:'复制失败，长按链接手动复制');
    return ok;
  }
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
        if (!active || !(active.closest ? active.closest('#wishForm') : null)) {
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

  function queryParam(name){
    try{ return new URLSearchParams(location.search).get(name); }
    catch(e){
      var m=location.search.match(new RegExp('[?&]'+name+'=([^&]*)'));
      return m?decodeURIComponent(m[1]):null;
    }
  }
  // 默认进「我的天空」：链接带 room 进对方天空；没带就进自己上次建的天空；没建过先建
  let currentRoom = queryParam('room') ? queryParam('room').trim() : lsGet('ny_last_room');

  // ===== 数据层（v2）：留言/点赞/主人码全部走服务器 KV，跨手机同步 =====
  let wishesCache = [];
  let roomOwnerName = '';
  let roomCount = 0;
  let roomDoorCode = '';
  let roomNestStyle = 'warm';
  let viewMode = currentRoom ? 'room' : 'home'; // home=建我的天空 room=天空主页 square=广场（次要入口）
  let serverUnlocked = false;
  function scopeId() { return currentRoom || 'square'; }
  function getCurrentScopeKey() { return scopeId(); }
  function storedOwnerCode() { return currentRoom ? lsGet('ny_owner_code_' + currentRoom) : null; }
  function isCurrentUserOwner() { return Boolean(currentRoom && storedOwnerCode()); }
  function loadWishes() { return wishesCache; }
  function saveWishes() { /* 服务器为准，本地不存留言 */ }
  async function apiOnce(path, opts) {
    opts = opts || {};
    let timer = null;
    const o = {};
    for (const k in opts) o[k] = opts[k];
    if (window.AbortController) {
      const ctrl = new AbortController();
      o.signal = ctrl.signal;
      timer = setTimeout(() => ctrl.abort(), 10000);
    }
    let r;
    try {
      r = await Promise.race([
        fetch(path, o),
        new Promise((_, rej) => setTimeout(() => rej(new Error('网络超时，检查一下再试')), 12000))
      ]);
    } finally { if (timer) clearTimeout(timer); }
    let d = {};
    try { d = await r.json(); } catch (e) {}
    if (!r.ok) { const err = new Error(d.error || '请求失败，检查一下网络'); err.status = r.status; throw err; }
    return d;
  }
  async function api(path, opts) {
    // 只读请求失败自动重试一次；留言/建房不自动重试，免得重复挂两遍
    const method = ((opts && opts.method) || 'GET').toUpperCase();
    try { return await apiOnce(path, opts); }
    catch (e) {
      if (method !== 'GET' || (e.status && e.status < 500)) throw e;
      await new Promise(res => setTimeout(res, 800));
      return apiOnce(path, opts);
    }
  }
  function hideSkeleton() { const sk = document.getElementById('skeleton'); if (sk) sk.style.display = 'none'; }
  function showNetError(msg) {
    const box = document.getElementById('netError');
    document.getElementById('netErrorMsg').textContent = msg || '网络不太好，没打开。';
    box.style.display = 'block';
  }
  function hideNetError() { document.getElementById('netError').style.display = 'none'; }
  async function fetchWishes() {
    try {
      const d = await api('/api/rooms/' + encodeURIComponent(scopeId()));
      roomOwnerName = d.owner || '';
      roomDoorCode = d.doorCode || '';
      roomNestStyle = d.nestStyle || 'warm';
      roomCount = (d.count != null ? d.count : (d.messages || []).length);
      serverUnlocked = !!d.unlocked;
      wishesCache = (d.messages || []).map(m => ({
        id: m.id, author: m.author || m.from || '匿名',
        colorIdx: (m.colorIdx != null ? m.colorIdx : m.color) || 0,
        tag: m.tag || '', text: m.text || '', capsule: !!m.capsule, locked: !!m.locked,
        likes: m.likes || 0, createdAt: m.createdAt || m.created || 0,
        hasPhoto: !!m.hasPhoto, photo: m.photo || ''
      }));
      hideNetError();
    } catch (e) { showNetError('网络不太好，天空没打开。点下面再试一次。'); }
    hideSkeleton();
    return wishesCache;
  }
  function syncCapsuleUI() {
    const cap = document.getElementById('capsuleCheck');
    const label = document.getElementById('capsuleLabel');
    // 广场也全部锁住不公开：不出现胶囊勾选，一律零点打开
    cap.checked = true; cap.disabled = true; label.style.display = 'none';
    // 颜色默认随机选好，不用用户选
    const sel = document.getElementById('colorSelect');
    sel.value = String(Math.floor(Math.random() * 4));
  }
  async function enterScope(launch) {
    syncCapsuleUI();
    renderProfile();
    renderRoomBoard();
    await fetchWishes();
    renderRoomBoard();
    renderProfile();
    if (launch) {
      wishesCache.slice(0, 4).forEach((w, idx) => {
        setTimeout(() => {
          launchFirework(0.18 + idx * 0.21, 0.2 + (idx % 2) * 0.11, 1.25, w.colorIdx, SHAPES[idx % SHAPES.length], w);
        }, idx * 450);
      });
    }
  }


  // ===== v3 个人天空主页 =====
  function daysLeft() { return Math.max(0, Math.ceil((APP_CONFIG.unlockTimestamp - Date.now()) / 86400000)); }
  function milestoneText(count) {
    if (count >= 12) return '🎆 12 个朋友集齐了，零点有大烟花';
    if (count >= 7) return '❄️ 正在飘雪，再来 ' + (12 - count) + ' 个朋友，零点有大烟花';
    if (count >= 3) return '🏙️ 灯亮了，再来 ' + (7 - count) + ' 个朋友就飘雪';
    return '再来 ' + (3 - count) + ' 个朋友，灯就亮了';
  }
  function hashPos(id, idx) {
    let h = 0; const str = String(id || idx);
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    const cols = 5, col = idx % cols, row = Math.floor(idx / cols);
    const x = 12 + col * 19 + (h % 9) - 4;
    const y = 30 + (row % 4) * 11 + ((h >> 4) % 6);
    return { x: Math.max(7, Math.min(93, x)), y: Math.max(27, Math.min(66, y)) };
  }
  function renderOrnaments() {
    const layer = document.getElementById('ornamentLayer');
    layer.innerHTML = '';
    if (viewMode === 'home') { document.getElementById('emptySky').style.display = 'none'; return; }
    document.getElementById('emptySky').style.display = wishesCache.length ? 'none' : 'block';
    wishesCache.slice(0, 40).forEach((w, idx) => {
      const pos = hashPos(w.id, idx);
      const el = document.createElement('button');
      el.className = 'ornament';
      el.style.left = pos.x + 'vw'; el.style.top = pos.y + 'vh';
      el.style.setProperty('--orb', PALETTES[w.colorIdx % PALETTES.length][0]);
      const who = document.createElement('span'); who.className = 'who';
      who.textContent = (w.author || '匿名好友') + (w.hasPhoto ? ' 📷' : '');
      const orb = document.createElement('span'); orb.className = 'orb';
      orb.style.animationDelay = (idx % 7) * 0.3 + 's';
      el.appendChild(orb); el.appendChild(who);
      el.onclick = () => openWishModal(w.id);
      layer.appendChild(el);
    });
  }
  function renderProfile() {
    document.body.classList.remove('view-home', 'view-room', 'view-square');
    document.body.classList.add('view-' + viewMode);
    const title = document.getElementById('heroTitle');
    const cd = document.getElementById('heroCountdown');
    const cnt = document.getElementById('heroCount');
    const ms = document.getElementById('heroMilestone');
    const d = daysLeft();
    cd.textContent = serverUnlocked ? '🎆 零点到了，话都打开了'
      : '1月1日零点打开 · 还有 ' + d + ' 天';
    const giveBtn = document.getElementById('giveBtn');
    const inviteBtn = document.getElementById('inviteBtn');
    const whoBtn = document.getElementById('whoBtn');
    const owner = viewMode === 'room' && isCurrentUserOwner();
    document.body.classList.toggle('is-owner', owner);
    if (viewMode === 'home') {
      title.textContent = '我的天空';
      cnt.textContent = '朋友给你留的话，零点一起打开';
      ms.textContent = '';
      document.getElementById('dualBtns').style.display = 'none';
    } else if (viewMode === 'room') {
      title.textContent = (roomOwnerName || 'TA') + ' 的天空';
      cnt.textContent = roomCount ? '已经有 ' + roomCount + ' 个朋友来过' : '还没有人来过';
      ms.textContent = milestoneText(roomCount);
      document.getElementById('dualBtns').style.display = 'flex';
      if (owner) {
        // 房主：主按钮邀请朋友，次按钮看谁来过
        inviteBtn.textContent = '邀请朋友';
        inviteBtn.className = 'primary main-action';
        inviteBtn.style.order = '1';
        whoBtn.style.display = ''; whoBtn.style.order = '2';
        giveBtn.textContent = '我也留一句话';
        giveBtn.className = 'sub-action'; giveBtn.style.order = '3';
      } else {
        // 访客：主按钮留一句话
        giveBtn.textContent = '给 ' + (roomOwnerName || 'TA') + ' 留一句话';
        giveBtn.className = 'primary main-action';
        giveBtn.style.order = '1';
        inviteBtn.textContent = '我也要一片天空';
        inviteBtn.className = 'sub-action'; inviteBtn.style.order = '2';
        whoBtn.style.display = 'none';
      }
    } else {
      title.textContent = '广场';
      cnt.textContent = '广场只留最新 10 句，全部锁住，零点一起打开';
      ms.textContent = milestoneText(roomCount);
      document.getElementById('dualBtns').style.display = 'flex';
      giveBtn.textContent = '留一句话';
      giveBtn.className = 'primary main-action'; giveBtn.style.order = '1';
      inviteBtn.textContent = '建我的天空';
      inviteBtn.className = 'sub-action'; inviteBtn.style.order = '2';
      whoBtn.style.display = 'none';
    }
    renderNest(owner);
    document.body.classList.toggle('ms-lights', viewMode === 'room' && roomCount >= 3);
    document.body.classList.toggle('ms-snow', viewMode === 'room' && roomCount >= 7);
    document.body.classList.toggle('ms-bigfw', viewMode === 'room' && roomCount >= 12);
    renderOrnaments();
  }
  function renderNest(owner) {
    const nest = document.getElementById('nest');
    if (!nest) return;
    nest.dataset.style = roomNestStyle || 'warm';
    document.getElementById('nestTitle').textContent =
      viewMode === 'home' ? '你的跨年小窝'
      : owner ? '我的跨年小窝' : (roomOwnerName || 'TA') + ' 的跨年小窝';
    document.getElementById('doorPlate').textContent =
      roomDoorCode ? '房门号 ' + roomDoorCode : '建好天空就有房门号';
    nest.querySelectorAll('#nestStyles button').forEach(b => {
      b.classList.toggle('active', b.dataset.style === (roomNestStyle || 'warm'));
    });
  }
  (function makeSnow() {
    const layer = document.getElementById('snowLayer');
    for (let i = 0; i < 60; i++) {
      const f = document.createElement('span');
      f.className = 'snowflake'; f.textContent = '❄';
      f.style.left = Math.random() * 100 + 'vw';
      f.style.fontSize = (8 + Math.random() * 12) + 'px';
      f.style.opacity = 0.35 + Math.random() * 0.6;
      f.style.setProperty('--sway', (Math.random() * 70 - 35) + 'px');
      f.style.animationDuration = (7 + Math.random() * 8) + 's';
      f.style.animationDelay = (-Math.random() * 10) + 's';
      layer.appendChild(f);
    }
  })();
  const SHARE_ORIGIN = 'https://go.lingdian2027.top';
  function roomLink() { return SHARE_ORIGIN + '/?room=' + encodeURIComponent(currentRoom); }
  function inviteText() {
    return '来我的天空留一句话吧，零点前我只能看到你来过，写了什么零点才能看到。' +
      (roomDoorCode ? '我的房门号是 ' + roomDoorCode + '，也可以输房门号来串门。' : '') +
      '微信里点继续访问就能打开：' + roomLink();
  }
  async function copyText(t, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(t); showToast(okMsg); return true; }
      catch (e) {}
    }
    return copyFallback(t, okMsg);
  }
  // ===== v3.6 邀请海报（1080x1920 竖版，离屏 canvas 一次绘制）=====
  // 版式：顶部胶囊条 / 两行大标题 / 锁条 / 场景插画+留言挂饰 / 底部奶白卡
  function posterSeedRand(seed) {
    let s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  function posterCapsule(g, cx, y, text, font, fg, bg, stroke) {
    g.font = font;
    const tw = g.measureText(text).width;
    const w = tw + 72, h = 68;
    g.fillStyle = bg; roundRectPath(g, cx - w / 2, y, w, h, h / 2); g.fill();
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; roundRectPath(g, cx - w / 2, y, w, h, h / 2); g.stroke(); }
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, cx, y + h / 2 + 2);
    g.textBaseline = 'alphabetic';
    return w;
  }
  function posterFirework(g, x, y, r, color, color2) {
    g.lineCap = 'round';
    for (let i = 0; i < 24; i++) {
      const a = Math.PI * 2 * i / 24;
      g.strokeStyle = i % 2 ? color : color2; g.lineWidth = 5;
      g.beginPath();
      g.moveTo(x + Math.cos(a) * r * 0.28, y + Math.sin(a) * r * 0.28);
      g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      g.stroke();
      g.fillStyle = i % 2 ? color2 : color;
      g.beginPath(); g.arc(x + Math.cos(a) * r * 1.08, y + Math.sin(a) * r * 1.08, 5, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#fff7d6';
    g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fill();
  }
  function posterPine(g, x, baseY, s, flip) {
    // 雪松：三层三角树冠+积雪边+树干，flip 控制朝向微倾
    g.save(); g.translate(x, baseY); g.scale(flip * s, s);
    g.fillStyle = '#5b3a29'; g.fillRect(-12, -46, 24, 46);
    const layers = [[150, -70], [118, -190], [82, -300]];
    layers.forEach(function (L) {
      const hw = L[0], topY = L[1] - 150;
      g.fillStyle = '#1d3a5f';
      g.beginPath(); g.moveTo(0, topY); g.lineTo(hw, L[1]); g.lineTo(-hw, L[1]); g.closePath(); g.fill();
      g.fillStyle = '#2c5282';
      g.beginPath(); g.moveTo(0, topY); g.lineTo(hw * 0.62, L[1] - 8); g.lineTo(-hw * 0.62, L[1] - 8); g.closePath(); g.fill();
      // 积雪：沿树冠下沿画一串白圆
      g.fillStyle = '#eef4fb';
      for (let i = -3; i <= 3; i++) {
        g.beginPath(); g.arc(i * hw / 3.4, L[1] - 4 - Math.abs(i) * 6, hw * 0.17, 0, Math.PI * 2); g.fill();
      }
    });
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(0, -452, 20, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  function posterLantern(g, x, y, s) {
    g.save(); g.translate(x, y); g.scale(s, s);
    const glow = g.createRadialGradient(0, 0, 4, 0, 0, 70);
    glow.addColorStop(0, 'rgba(253,224,130,0.85)'); glow.addColorStop(1, 'rgba(253,224,130,0)');
    g.fillStyle = glow; g.beginPath(); g.arc(0, 0, 70, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#3f2d20'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(0, -64); g.lineTo(0, -34); g.stroke();
    g.fillStyle = '#f6c453'; roundRectPath(g, -26, -34, 52, 68, 14); g.fill();
    g.strokeStyle = '#b45309'; g.lineWidth = 4; roundRectPath(g, -26, -34, 52, 68, 14); g.stroke();
    g.fillStyle = '#92400e'; g.fillRect(-16, -42, 32, 10); g.fillRect(-16, 32, 32, 10);
    g.strokeStyle = '#dc2626'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(0, 42); g.lineTo(0, 66); g.stroke();
    g.restore();
  }
  function posterHouse(g, cx, baseY) {
    // 跨年小窝：雪地小屋，屋顶积雪、暖窗、烟囱冒烟、门牌
    g.save(); g.translate(cx, baseY);
    // 雪地
    g.fillStyle = '#e8eef7';
    g.beginPath(); g.ellipse(0, 6, 430, 64, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f6f9fd';
    g.beginPath(); g.ellipse(-60, -6, 330, 48, 0, 0, Math.PI * 2); g.fill();
    // 烟囱+烟
    g.fillStyle = '#8a5a44'; g.fillRect(128, -318, 52, 96);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    [[162, -348, 22], [186, -392, 30], [222, -442, 40]].forEach(function (p) {
      g.beginPath(); g.arc(p[0], p[1], p[2], 0, Math.PI * 2); g.fill();
    });
    // 墙体
    g.fillStyle = '#f3e2c7'; roundRectPath(g, -215, -232, 430, 232, 18); g.fill();
    g.strokeStyle = '#c9a877'; g.lineWidth = 4; roundRectPath(g, -215, -232, 430, 232, 18); g.stroke();
    // 屋顶+积雪
    g.fillStyle = '#b84a39';
    g.beginPath(); g.moveTo(-268, -218); g.lineTo(0, -372); g.lineTo(268, -218); g.closePath(); g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(-268, -218); g.lineTo(0, -372); g.lineTo(268, -218);
    g.lineTo(216, -218); g.lineTo(0, -330); g.lineTo(-216, -218);
    g.closePath(); g.fill();
    for (let i = -4; i <= 4; i++) {
      g.beginPath(); g.arc(i * 58, -216 + Math.abs(i) * 2, 30, 0, Math.PI * 2); g.fill();
    }
    // 暖窗（两扇，十字窗棂）
    [-128, 128].forEach(function (wx) {
      const glow = g.createRadialGradient(wx, -140, 6, wx, -140, 110);
      glow.addColorStop(0, 'rgba(253,224,130,0.75)'); glow.addColorStop(1, 'rgba(253,224,130,0)');
      g.fillStyle = glow; g.beginPath(); g.arc(wx, -140, 110, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fcd34d'; roundRectPath(g, wx - 52, -192, 104, 104, 14); g.fill();
      g.strokeStyle = '#92400e'; g.lineWidth = 6; roundRectPath(g, wx - 52, -192, 104, 104, 14); g.stroke();
      g.beginPath();
      g.moveTo(wx, -192); g.lineTo(wx, -88);
      g.moveTo(wx - 52, -140); g.lineTo(wx + 52, -140);
      g.stroke();
    });
    // 门+门牌房门号
    g.fillStyle = '#7c4a2d'; roundRectPath(g, -46, -168, 92, 168, 40); g.fill();
    g.strokeStyle = '#5b3a29'; g.lineWidth = 5; roundRectPath(g, -46, -168, 92, 168, 40); g.stroke();
    g.fillStyle = '#fbbf24'; g.beginPath(); g.arc(28, -84, 8, 0, Math.PI * 2); g.fill();
    if (roomDoorCode) {
      g.fillStyle = '#fff8e7'; roundRectPath(g, -86, -232, 172, 46, 23); g.fill();
      g.strokeStyle = '#c9a877'; g.lineWidth = 3; roundRectPath(g, -86, -232, 172, 46, 23); g.stroke();
      g.fillStyle = '#7c4a2d'; g.font = 'bold 30px "PingFang SC", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(roomDoorCode, 0, -208);
      g.textBaseline = 'alphabetic';
    }
    g.restore();
  }
  function posterOrnamentIcon(g, kind, x, y, s, color) {
    // 留言挂饰小图标（萌系简笔）：烟花/信封/星星/雪花/灯笼/千纸鹤
    g.save(); g.translate(x, y); g.scale(s, s);
    g.lineCap = 'round'; g.lineJoin = 'round';
    if (kind === 0) { // 烟花
      for (let i = 0; i < 12; i++) {
        const a = Math.PI * 2 * i / 12;
        g.strokeStyle = color; g.lineWidth = 7;
        g.beginPath();
        g.moveTo(Math.cos(a) * 14, Math.sin(a) * 14);
        g.lineTo(Math.cos(a) * 44, Math.sin(a) * 44);
        g.stroke();
        g.fillStyle = '#fde68a';
        g.beginPath(); g.arc(Math.cos(a) * 52, Math.sin(a) * 52, 6, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(0, 0, 11, 0, Math.PI * 2); g.fill();
    } else if (kind === 1) { // 信封
      g.fillStyle = '#fff8e7'; roundRectPath(g, -52, -38, 104, 76, 14); g.fill();
      g.strokeStyle = color; g.lineWidth = 6; roundRectPath(g, -52, -38, 104, 76, 14); g.stroke();
      g.beginPath(); g.moveTo(-52, -30); g.lineTo(0, 12); g.lineTo(52, -30); g.stroke();
      g.fillStyle = '#f472b6';
      g.beginPath();
      g.moveTo(0, 26);
      g.bezierCurveTo(-22, 8, -12, -8, 0, 2);
      g.bezierCurveTo(12, -8, 22, 8, 0, 26);
      g.fill();
    } else if (kind === 2) { // 星星
      g.fillStyle = '#fcd34d'; g.strokeStyle = '#d97706'; g.lineWidth = 5;
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + Math.PI * i / 5;
        const r = i % 2 ? 26 : 56;
        const px = Math.cos(a) * r, py = Math.sin(a) * r;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#92400e';
      g.beginPath(); g.arc(-13, -4, 5, 0, Math.PI * 2); g.arc(13, -4, 5, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#92400e'; g.lineWidth = 4;
      g.beginPath(); g.arc(0, 6, 11, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    } else if (kind === 3) { // 雪花
      g.strokeStyle = '#bae6fd'; g.lineWidth = 8;
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * i / 3;
        g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a) * 50, Math.sin(a) * 50); g.stroke();
        const bx = Math.cos(a) * 34, by = Math.sin(a) * 34;
        [0.7, -0.7].forEach(function (d) {
          g.lineWidth = 6;
          g.beginPath(); g.moveTo(bx, by);
          g.lineTo(bx + Math.cos(a + d) * 20, by + Math.sin(a + d) * 20);
          g.stroke();
        });
      }
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(0, 0, 10, 0, Math.PI * 2); g.fill();
    } else if (kind === 4) { // 灯笼
      g.strokeStyle = '#fde68a'; g.lineWidth = 5;
      g.beginPath(); g.moveTo(0, -58); g.lineTo(0, -40); g.stroke();
      g.fillStyle = color;
      g.beginPath(); g.ellipse(0, 0, 44, 40, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 4;
      [-24, 0, 24].forEach(function (ox) {
        g.beginPath(); g.ellipse(ox * 0.4, 0, Math.abs(ox) + 8, 40, 0, 0, Math.PI * 2); g.stroke();
      });
      g.fillStyle = '#fbbf24'; g.fillRect(-18, -48, 36, 10); g.fillRect(-18, 38, 36, 10);
      g.strokeStyle = '#dc2626'; g.lineWidth = 5;
      g.beginPath(); g.moveTo(0, 48); g.lineTo(0, 68); g.stroke();
    } else { // 千纸鹤
      g.fillStyle = '#fbcfe8'; g.strokeStyle = '#db2777'; g.lineWidth = 4;
      g.beginPath(); g.moveTo(-56, 18); g.lineTo(0, -8); g.lineTo(-14, 34); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#f9a8d4';
      g.beginPath(); g.moveTo(56, -30); g.lineTo(6, -2); g.lineTo(30, 30); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#fdf2f8';
      g.beginPath(); g.moveTo(-14, 34); g.lineTo(0, -8); g.lineTo(30, 30); g.lineTo(2, 44); g.closePath(); g.fill(); g.stroke();
      g.beginPath(); g.moveTo(30, 30); g.lineTo(58, 8); g.lineTo(44, 34); g.closePath(); g.fill(); g.stroke();
    }
    g.restore();
  }
  function posterNameTag(g, x, y, name) {
    const label = String(name || '匿名好友').slice(0, 6);
    g.font = 'bold 32px "PingFang SC", sans-serif';
    const w = Math.max(96, g.measureText(label).width + 44);
    g.fillStyle = '#fff8e7'; roundRectPath(g, x - w / 2, y, w, 52, 26); g.fill();
    g.strokeStyle = '#e7c98a'; g.lineWidth = 3; roundRectPath(g, x - w / 2, y, w, 52, 26); g.stroke();
    g.fillStyle = '#6b4f2a'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x, y + 28);
    g.textBaseline = 'alphabetic';
  }
  function drawPoster() {
    return new Promise((resolve) => {
      const w = 1080, h = 1920, c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      const owner = (roomOwnerName || '我').slice(0, 10);
      const serif = '"Songti SC", "STSong", "SimSun", serif';
      const sans = '"PingFang SC", "Microsoft YaHei", sans-serif';
      // 背景：深蓝天空渐变
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#0a1638'); grad.addColorStop(0.45, '#16265c');
      grad.addColorStop(0.78, '#27407e'); grad.addColorStop(1, '#3b5a9e');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      // 星星（固定种子，每次生成一致）
      const rand = posterSeedRand(20270101);
      for (let i = 0; i < 220; i++) {
        g.fillStyle = 'rgba(255,255,255,' + (0.25 + rand() * 0.7) + ')';
        g.beginPath(); g.arc(rand() * w, rand() * h * 0.72, 1 + rand() * 2.6, 0, Math.PI * 2); g.fill();
      }
      // 大月亮（左上，标题之后）
      const moonGlow = g.createRadialGradient(196, 356, 40, 196, 356, 300);
      moonGlow.addColorStop(0, 'rgba(240,246,255,0.5)'); moonGlow.addColorStop(1, 'rgba(240,246,255,0)');
      g.fillStyle = moonGlow; g.beginPath(); g.arc(196, 356, 300, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#e9eff9'; g.beginPath(); g.arc(196, 356, 148, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(190,205,230,0.5)';
      [[150, 310, 26], [238, 392, 34], [182, 428, 18]].forEach(function (p) {
        g.beginPath(); g.arc(p[0], p[1], p[2], 0, Math.PI * 2); g.fill();
      });
      // 顶部胶囊条：头像字圆圈 + XX 的天空
      g.font = 'bold 40px ' + sans;
      const capText = owner + ' 的天空';
      const capW = g.measureText(capText).width + 150;
      g.fillStyle = 'rgba(10,22,56,0.55)';
      roundRectPath(g, w / 2 - capW / 2, 56, capW, 84, 42); g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 2;
      roundRectPath(g, w / 2 - capW / 2, 56, capW, 84, 42); g.stroke();
      g.fillStyle = '#b7e4c7';
      g.beginPath(); g.arc(w / 2 - capW / 2 + 56, 98, 34, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#14532d'; g.font = 'bold 38px ' + sans;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(owner.slice(0, 1), w / 2 - capW / 2 + 56, 100);
      g.fillStyle = '#f8fafc'; g.font = 'bold 40px ' + sans; g.textAlign = 'left';
      g.fillText(capText, w / 2 - capW / 2 + 108, 100);
      g.textBaseline = 'alphabetic';
      // 大标题两行（衬线粗体，第二行关键词金色大字）
      g.textAlign = 'center';
      g.fillStyle = '#fdf6e3'; g.font = 'bold 96px ' + serif;
      g.fillText('来给我的天空', w / 2, 300);
      const seg = [['挂一朵', '#fdf6e3', 118], ['烟花', '#fbbf24', 150], ['吧', '#fdf6e3', 118]];
      let totalW = 0;
      seg.forEach(function (s) { g.font = 'bold ' + s[2] + 'px ' + serif; totalW += g.measureText(s[0]).width; });
      let sx = w / 2 - totalW / 2;
      g.textAlign = 'left';
      seg.forEach(function (s) {
        g.font = 'bold ' + s[2] + 'px ' + serif; g.fillStyle = s[1];
        g.fillText(s[0], sx, 452);
        sx += g.measureText(s[0]).width;
      });
      // 锁条胶囊
      posterCapsule(g, w / 2, 506, '🔒 1月1日零点一起拆开', 'bold 40px ' + sans,
        '#f8fafc', 'rgba(10,22,56,0.55)', 'rgba(255,255,255,0.4)');
      // 场景烟花
      posterFirework(g, 150, 700, 92, '#f472b6', '#fbbf24');
      posterFirework(g, 932, 660, 104, '#38bdf8', '#a78bfa');
      posterFirework(g, 856, 940, 70, '#34d399', '#fde68a');
      posterFirework(g, 196, 1010, 62, '#fbbf24', '#f472b6');
      // 两侧雪松+灯笼
      posterPine(g, 66, 1560, 1.05, 1);
      posterPine(g, 1014, 1560, 1.05, -1);
      posterLantern(g, 150, 1180, 0.9);
      posterLantern(g, 930, 1180, 0.9);
      // 留言挂饰：最多 8 个（图标+署名牌），空位虚线 +
      const shown = wishesCache.slice(0, 8);
      const slots = [
        [300, 726], [540, 690], [780, 726],
        [220, 952], [450, 986], [660, 986], [880, 952],
        [540, 1186]
      ];
      const iconCols = ['#f472b6', '#38bdf8', '#fbbf24', '#34d399'];
      slots.forEach(function (pt, i) {
        // 挂绳
        g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 3;
        g.setLineDash([2, 8]);
        g.beginPath(); g.moveTo(pt[0], pt[1] - 108); g.lineTo(pt[0], pt[1] - 58); g.stroke();
        g.setLineDash([]);
        if (i < shown.length) {
          const wish = shown[i];
          posterOrnamentIcon(g, i % 6, pt[0], pt[1], 1,
            iconCols[(wish.colorIdx || 0) % iconCols.length]);
          posterNameTag(g, pt[0], pt[1] + 66, wish.author);
        } else if (i === shown.length) {
          g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 4;
          g.setLineDash([12, 10]);
          g.beginPath(); g.arc(pt[0], pt[1], 54, 0, Math.PI * 2); g.stroke();
          g.setLineDash([]);
          g.fillStyle = 'rgba(255,255,255,0.9)';
          g.font = 'bold 64px ' + sans; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText('+', pt[0], pt[1] + 2);
          g.textBaseline = 'alphabetic';
          posterNameTag(g, pt[0], pt[1] + 66, '等你来');
        }
      });
      // 跨年小窝（天空下面）
      posterHouse(g, w / 2, 1566);
      // 底部奶白圆角卡：左二维码，右大字+小字+房门号
      const cardY = 1596, cardH = 288;
      g.fillStyle = '#fdf8ec';
      roundRectPath(g, 36, cardY, w - 72, cardH, 48); g.fill();
      const link = roomLink();
      const finish = (qrOk) => {
        if (qrOk) {
          g.fillStyle = '#ffffff';
          roundRectPath(g, 72, cardY + 30, 228, 228, 28); g.fill();
        } else {
          g.fillStyle = '#6b4f2a'; g.font = 'bold 30px ' + sans; g.textAlign = 'center';
          g.fillText('打开链接', 186, cardY + 96);
          g.fillText('给我挂朵烟花', 186, cardY + 142);
          g.font = '24px monospace'; g.fillStyle = '#8a6d3b';
          g.fillText('go.lingdian2027.top', 186, cardY + 196);
        }
        g.textAlign = 'left';
        g.fillStyle = '#4a3520'; g.font = 'bold 56px ' + sans;
        g.fillText('长按识别，给我挂朵烟花', 344, cardY + 104);
        g.fillStyle = '#8a6d3b'; g.font = '34px ' + sans;
        g.fillText('零点烟花 · 留言先保密，零点才能拆开', 344, cardY + 168);
        g.fillStyle = '#b45309'; g.font = 'bold 38px ' + sans;
        g.fillText(roomDoorCode ? '房门号 ' + roomDoorCode + ' · 输号也能串门' : '已经有 ' + roomCount + ' 个朋友来过',
          344, cardY + 232);
        resolve(c.toDataURL('image/png'));
      };
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        g.drawImage(img, 84, cardY + 42, 204, 204);
        finish(true);
      };
      img.onerror = () => finish(false);
      img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=310x310&margin=0&data=' + encodeURIComponent(link);
    });
  }
  async function openInvite() {
    if (!currentRoom) { showToast('先建一片自己的天空再邀请朋友'); return; }
    // 默认海报邀请：先出海报图，大按钮保存到相册，复制链接降为次要小字
    modalBox.innerHTML = '<h3>邀请朋友</h3>' +
      '<div id="posterSlot"><p style="color:#94a3b8;">海报生成中…</p></div>' +
      '<div class="poster-hint">微信里长按图片，就能保存到相册</div>' +
      '<div class="modal-actions"><button class="primary" id="savePosterBtn">保存到相册</button>' +
      '<button class="plain" id="copyInviteBtn">复制邀请链接</button>' +
      '<button class="plain" id="inviteCloseBtn">关闭</button></div>';
    modalBg.classList.add('open');
    modalBox.querySelector('#inviteCloseBtn').onclick = closeModal;
    modalBox.querySelector('#copyInviteBtn').onclick = () => copyText(inviteText(), '邀请话和链接复制好了，发给朋友吧');
    const dataUrl = await drawPoster();
    const slot = modalBox.querySelector('#posterSlot');
    if (slot) slot.innerHTML = '<img class="poster-img" src="' + dataUrl + '" alt="邀请海报" />';
    const dl = modalBox.querySelector('#savePosterBtn');
    if (dl) dl.onclick = () => {
      const a = document.createElement('a');
      a.download = '零点天空-' + (roomOwnerName || '邀请') + '.png';
      a.href = dataUrl; a.click();
      showToast('图片已保存；微信里没反应就长按图片保存到相册');
    };
  }
  async function createMySky(ownerName) {
    const owner = (ownerName || '').trim() || '房主';
    const d = await api('/api/rooms', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner })
    });
    currentRoom = d.id; viewMode = 'room';
    roomDoorCode = d.doorCode || '';
    roomNestStyle = d.nestStyle || 'warm';
    lsSet('ny_owner_code_' + d.id, d.ownerCode);
    lsSet('ny_last_room', d.id);
    safeReplaceState('?room=' + encodeURIComponent(d.id));
    document.body.classList.remove('composer-open');
    await enterScope(false);
    modalBox.innerHTML = '<h3>建好了</h3>' +
      '<p>你的房门号：<strong style="font-size:26px;letter-spacing:3px;">' + escapeHtml(d.doorCode || '') + '</strong><br/>' +
      '朋友输这个号就能来串门。<br/><br/>' +
      '主人码：<strong>' + escapeHtml(d.ownerCode) + '</strong><br/>截图存好。换手机要用它，丢了找不回。</p>' +
      '<div class="modal-actions"><button class="primary" id="posterBtn2">发海报邀请朋友</button>' +
      '<button id="copyOwnerBtn">复制主人码</button>' +
      '<button class="plain" id="copyLinkBtn">复制邀请链接</button>' +
      '<button class="plain" id="createCloseBtn">先看看我的天空</button></div>';
    modalBg.classList.add('open');
    modalBox.querySelector('#createCloseBtn').onclick = closeModal;
    modalBox.querySelector('#copyLinkBtn').onclick = () => copyText(inviteText(), '邀请话和链接复制好了，发给朋友吧');
    modalBox.querySelector('#copyOwnerBtn').onclick = () => copyText(d.ownerCode, '主人码已复制');
    modalBox.querySelector('#posterBtn2').onclick = openInvite;
    return d;
  }

  // 声音+按键反馈：默认开，首次交互后才出声（浏览器策略）；右上角小字开关，记住选择
  let soundOn = lsGet('ny_sound') !== 'off';
  let audioCtx = null;
  let audioUnlocked = false;
  function ensureAudio() {
    if (!soundOn) return null;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { audioCtx = audioCtx || new AC(); } catch (e) { return null; }
    if (audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (e) {} }
    return audioCtx;
  }
  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) {}
  }
  function playTone(freq, dur, delay, vol) {
    const ac = ensureAudio();
    if (!ac || !audioUnlocked) return;
    try {
      const t = ac.currentTime + (delay || 0);
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(vol || 0.05, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain); gain.connect(ac.destination);
      osc.start(t); osc.stop(t + dur);
    } catch (e) {}
  }
  function feedback(kind) {
    if (kind === 'celebrate') {
      buzz([30, 40, 60]);
      playTone(660, 0.18, 0, 0.06); playTone(880, 0.22, 0.12, 0.06); playTone(1320, 0.3, 0.24, 0.05);
    } else if (kind === 'firework') {
      buzz(15);
    } else {
      buzz(10);
      playTone(880, 0.07, 0, 0.035);
    }
  }
  function syncSoundBtns() {
    const t = document.getElementById('soundToggleBtn');
    if (t) t.textContent = soundOn ? '🔊 声音' : '🔇 静音';
    const b = document.getElementById('soundBtn');
    if (b) b.textContent = soundOn ? '🔊' : '🔇';
  }
  function toggleSound() {
    soundOn = !soundOn;
    lsSet('ny_sound', soundOn ? 'on' : 'off');
    syncSoundBtns();
    if (soundOn) { audioUnlocked = true; feedback('tap'); }
    showToast(soundOn ? '声音开了' : '静音了');
  }
  // 首次交互解锁音频；所有大按钮点击都有轻音效+短震动
  document.addEventListener('pointerdown', () => {
    if (!audioUnlocked) { audioUnlocked = true; ensureAudio(); }
  }, true);
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('button') &&
        !t.closest('#soundToggleBtn') && !t.closest('#soundBtn')) feedback('tap');
  }, true);
  function playFuse() {
    if (!soundOn || !audioUnlocked) return;
    if (!ensureAudio()) return;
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
    if (!soundOn || !audioUnlocked) return;
    if (!ensureAudio()) return;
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
  // 点天空任意处放一朵小烟花（按钮/输入框/弹窗上不放，免得误触）
  let lastTapFw = 0;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('button, input, textarea, select, a, .composer, .modal-bg, .topbar, #netError, #nest, #bottomPanel')) return;
    const nowMs = performance.now();
    if (nowMs - lastTapFw < 160 || particles.length > 420) return; // 轻量限流，不卡
    lastTapFw = nowMs;
    feedback('firework');
    explode(e.clientX, e.clientY, Math.floor(Math.random() * PALETTES.length), 'peony', 0.55);
  });
  function celebrateFireworks(colorIdx) {
    for (let i = 0; i < 5; i++) {
      setTimeout(() => {
        launchFirework(0.18 + Math.random() * 0.64, 0.16 + Math.random() * 0.26, 1.3,
          colorIdx != null ? colorIdx : null);
      }, i * 220);
    }
  }

  let energy = 35;
  const energyFill = document.getElementById('energyFill');
  const energyPct = document.getElementById('energyPct');

  function addEnergy(delta) {
    energy += delta;
    if (energy >= 100) {
      energy = 20;
      showToast('🎆 烟花齐放');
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
    
  });

  function loop(now = 0) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(6, 10, 26, 0.22)';
    ctx.fillRect(0, 0, W, H);

    if (pressNorm) {
      const held = Math.min((performance.now() - pressStart) / 650, 1.2);
      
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
      ? \`🔒 零点打开\`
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

    const bodyText = locked ? '🔒 零点打开' : escapeHtml(wish.text);
    el.innerHTML = \`
      <div class="wish-meta">
        <span>#\${escapeHtml(wish.tag)}</span>
        <span>\${escapeHtml(wish.author || '匿名')}</span>
      </div>
      <div>\${bodyText}</div>
      <div class="wish-foot">
        <span>✦ \${wish.likes || 0}</span>
        <span>\${currentRoom ? '零点打开' : '广场'}</span>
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
      slot.querySelector('.slot-label').textContent = '点火中…';
      playFuse();
    }, 280);

    setTimeout(() => {
      slot.classList.remove('loaded', 'igniting');
      slot.querySelector('.slot-label').textContent = \`槽位 \${((slotCursor - 1) % 2) + 1} 等一句话\`;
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
  // 字数计数：留言 120 / 署名 12，接近上限变黄、到上限变红
  function bindCharCount(inputId, countId, max, warnAt) {
    const input = document.getElementById(inputId);
    const counter = document.getElementById(countId);
    if (!input || !counter) return function () {};
    function update() {
      const n = input.value.length;
      counter.textContent = n + '/' + max;
      counter.classList.toggle('full', n >= max);
      counter.classList.toggle('warn', n >= warnAt && n < max);
    }
    input.addEventListener('input', update);
    update();
    return update;
  }
  const updateMsgCount = bindCharCount('msgInput', 'msgCount', 120, 100);
  const updateAuthorCount = bindCharCount('authorInput', 'authorCount', 12, 10);

  // 照片：选图后前端压缩到 200KB 以内再发，零点前服务器不下发
  let pendingPhoto = '';
  function setPendingPhoto(dataUrl) {
    pendingPhoto = dataUrl || '';
    const img = document.getElementById('photoPreview');
    const rm = document.getElementById('photoRemove');
    const btn = document.getElementById('photoBtn');
    if (pendingPhoto) {
      img.src = pendingPhoto; img.style.display = 'block';
      rm.style.display = 'block'; btn.textContent = '换一张照片';
    } else {
      img.removeAttribute('src'); img.style.display = 'none';
      rm.style.display = 'none'; btn.textContent = '加一张照片（可不加，零点一起打开）';
    }
  }
  function compressPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          let w = img.naturalWidth, h = img.naturalHeight;
          const maxSide = 1280;
          if (Math.max(w, h) > maxSide) {
            const k = maxSide / Math.max(w, h);
            w = Math.round(w * k); h = Math.round(h * k);
          }
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          let q = 0.82;
          let out = c.toDataURL('image/jpeg', q);
          while (out.length > 270000 && q > 0.35) {
            q -= 0.12;
            out = c.toDataURL('image/jpeg', q);
          }
          URL.revokeObjectURL(url);
          if (out.length > 273000) reject(new Error('这张照片太大了，换一张小一点的'));
          else resolve(out);
        } catch (e) { URL.revokeObjectURL(url); reject(new Error('这张照片读不出来，换一张试试')); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('这张照片读不出来，换一张试试')); };
      img.src = url;
    });
  }
  document.getElementById('photoBtn').addEventListener('click', () => {
    document.getElementById('photoInput').click();
  });
  document.getElementById('photoRemove').addEventListener('click', () => setPendingPhoto(''));
  document.getElementById('photoInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    showToast('照片处理中…');
    try {
      const dataUrl = await compressPhoto(file);
      setPendingPhoto(dataUrl);
      showToast('照片选好了，零点一起打开');
    } catch (err) { showToast(err.message); }
  });

  document.getElementById('inspireBtn').addEventListener('click', () => {
    document.getElementById('msgInput').value = inspirations[Math.floor(Math.random() * inspirations.length)];
    updateMsgCount();
  });

  document.getElementById('wishForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const author = document.getElementById('authorInput').value.trim() || '匿名好友';
    const sel = document.getElementById('colorSelect');
    const colorIdx = Number(sel.value);
    const tag = sel.options[sel.selectedIndex].dataset.tag;
    const text = document.getElementById('msgInput').value.trim();
    const capsule = true; // 我的天空和广场都全部锁住，零点打开
    if (!text) return;
    try {
      const payload = { author, colorIdx, tag, text, capsule };
      if (pendingPhoto) payload.photo = pendingPhoto;
      const d = await api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const wish = { id: d.message.id, author, colorIdx, tag, text,
        capsule: d.message.capsule, locked: d.message.locked, likes: 0, createdAt: d.message.createdAt };
      await fetchWishes();
      renderRoomBoard();
      launchWishWithIgnition(wish);
      celebrateFireworks(colorIdx);
      feedback('celebrate');
      setPendingPhoto('');
      document.getElementById('msgInput').value = '';
      updateMsgCount();
      document.getElementById('capsuleCheck').checked = true;
      document.body.classList.remove('keyboard-open', 'composer-open');
      renderProfile();
      if (currentRoom && !isCurrentUserOwner()) {
        modalBox.innerHTML = '<h3>🎆 挂好了</h3><p>你的话已经挂在 ' + escapeHtml(roomOwnerName || 'TA') +
          ' 的天空里，零点 TA 才能看到。</p>' +
          '<div class="modal-actions"><button class="primary" id="mySkyBtn">我也要一片天空</button>' +
          '<button id="againBtn">再留一句</button><button class="plain" id="doneBtn">就这样</button></div>';
        modalBg.classList.add('open');
        modalBox.querySelector('#doneBtn').onclick = closeModal;
        modalBox.querySelector('#againBtn').onclick = () => { closeModal(); document.body.classList.add('composer-open'); document.getElementById('msgInput').focus(); };
        modalBox.querySelector('#mySkyBtn').onclick = async () => {
          try { await createMySky(author === '匿名好友' ? '' : author); }
          catch (err) { showToast(err.message); }
        };
      } else if (currentRoom) showToast('挂好了，零点打开');
    } catch (err) { showToast(err.message + '，写好的还在，再点一次挂上去'); }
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
      <p>\${locked ? '🔒 这句话零点才能看到。' : escapeHtml(wish.text)}</p>
      \${wish.photo ? '<img class="wish-photo" src="' + wish.photo + '" alt="留言照片" />'
        : (wish.hasPhoto ? '<p>📷 还带了一张照片，零点一起打开。</p>' : '')}
      <div class="modal-actions">
        <button id="likeBtn">✦ 点赞 (\${wish.likes || 0})</button>
        <button id="replyFwBtn">放个烟花</button>
        \${locked ? '' : '<button class="primary" id="exportCardBtn">存成图片</button>'}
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
        renderRoomBoard(); renderProfile();
        showToast('删掉了');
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
    roundRectPath(g, 100, 480, w - 200, 620, 36);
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
    g.fillText(currentRoom ? (roomOwnerName || 'TA') + ' 的天空' : '零点烟花 · 广场', w / 2, 1260);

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
      <h3>已经有 \${count} 个朋友来过</h3>
      <p>
        \${m3} <strong>3 个朋友</strong>：灯亮<br/>
        \${m7} <strong>7 个朋友</strong>：飘雪<br/>
        \${m12} <strong>12 个朋友</strong>：零点大烟花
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
        <p>广场是大家的，没有主人。建一片自己的天空，就有主人码，换手机输码能找回。</p>
        <div class="modal-actions"><button class="primary" id="ownerCloseBtn">知道了</button></div>\`;
      modalBg.classList.add('open');
      modalBox.querySelector('#ownerCloseBtn').onclick = closeModal;
      return;
    }
    const code = storedOwnerCode();
    modalBox.innerHTML = \`
      <h3>主人码</h3>
      <p>
        \${roomOwnerName ? escapeHtml(roomOwnerName) + ' 的天空<br/>' : ''}
        \${code ? '这台手机能删留言' : '这台手机还不能删留言'}\${code ? '<br/>本机主人码：<strong>' + escapeHtml(code) + '</strong>' : ''}
      </p>
      <div class="row" style="margin-bottom:12px;">
        <input id="recoverCodeInput" type="text" maxlength="16" placeholder="输入主人码" style="flex:1;" />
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
    if (copyBtn) copyBtn.onclick = () => copyText(code, '主人码已复制');
    modalBox.querySelector('#recoverBtn').onclick = async () => {
      const val = modalBox.querySelector('#recoverCodeInput').value.trim().toUpperCase();
      if (!val) return;
      try {
        await api('/api/rooms/' + encodeURIComponent(currentRoom) + '/owner/verify', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: val })
        });
        lsSet('ny_owner_code_' + currentRoom, val);
        showToast('找回来了，这台手机能删留言了');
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
    roomBadge.textContent = roomOwnerName ? roomOwnerName + ' 的天空' : '我的天空';
    roomBoard.classList.add('show');

    const list = loadWishes();
    roomBoard.innerHTML = \`<div style="font-size:15px; color:#fde68a; font-weight:600;">谁来过（\${list.length} 个）</div>\` +
      list.map(w => {
        const locked = isCapsuleLocked(w);
        return \`<div class="room-item" data-id="\${w.id}">
          <div style="color:#cbd5e1; margin-bottom:2px;">\${escapeHtml(w.author || '匿名')} · #\${escapeHtml(w.tag)} · ✦ \${w.likes || 0}</div>
          <div>\${locked ? '🔒 零点打开' : escapeHtml(w.text)}\${w.hasPhoto && !w.photo ? ' 📷' : ''}</div>
          \${w.photo ? '<img src="' + w.photo + '" alt="留言照片" />' : ''}
        </div>\`;
      }).join('');
    roomBoard.querySelectorAll('.room-item').forEach(item => {
      item.onclick = () => openWishModal(item.dataset.id);
    });
  }

  tabSquare.onclick = () => {
    currentRoom = null; viewMode = 'square';
    document.body.classList.remove('composer-open');
    safeReplaceState(location.pathname);
    enterScope(true);
    showToast('到广场了');
  };

  tabRoom.onclick = () => {
    if (!currentRoom) {
      const last = lsGet('ny_last_room');
      if (last) {
        currentRoom = last; viewMode = 'room';
        safeReplaceState('?room=' + encodeURIComponent(currentRoom));
      } else {
        viewMode = 'home'; renderProfile();
        showToast('先写你的名字，建我的天空');
        return;
      }
    }
    enterScope(true);
    showToast('朋友的话零点才能看到');
  };

  document.getElementById('createRoomBtn').onclick = async () => {
    const name = document.getElementById('homeNameInput').value.trim() ||
      document.getElementById('authorInput').value.trim();
    try { await createMySky(name); } catch (err) { showToast(err.message); }
  };
  document.getElementById('homeCreateBtn').onclick = async () => {
    try { await createMySky(document.getElementById('homeNameInput').value); }
    catch (err) { showToast(err.message); }
  };
  document.getElementById('squareEntry').onclick = () => tabSquare.onclick();
  document.getElementById('giveBtn').onclick = () => {
    document.getElementById('composerTitle').textContent =
      viewMode === 'room' && !isCurrentUserOwner()
        ? '给 ' + (roomOwnerName || 'TA') + ' 留一句话' : '留一句话';
    document.body.classList.add('composer-open');
    setTimeout(() => document.getElementById('msgInput').focus(), 60);
  };
  document.getElementById('inviteBtn').onclick = async () => {
    if (viewMode === 'room' && isCurrentUserOwner()) {
      openInvite(); // 默认海报邀请，保存到相册
    } else if (viewMode === 'room') {
      const name = document.getElementById('authorInput').value.trim();
      try { await createMySky(name); } catch (err) { showToast(err.message); }
    } else {
      viewMode = 'home'; currentRoom = null;
      safeReplaceState(location.pathname);
      renderProfile();
      document.getElementById('homeNameInput').focus();
    }
  };
  document.getElementById('whoBtn').onclick = () => {
    document.body.classList.toggle('who-open');
    renderRoomBoard();
  };
  document.getElementById('posterSmall').onclick = () => copyText(inviteText(), '邀请话和链接复制好了，发给朋友吧');
  document.getElementById('moreBtn').onclick = () => document.body.classList.toggle('more-open');
  document.getElementById('netRetryBtn').onclick = async () => {
    hideNetError();
    await fetchWishes();
    renderRoomBoard();
    renderProfile();
  };
  document.getElementById('colorToggle').onclick = () => {
    document.getElementById('colorSelect').classList.toggle('show');
  };

  document.getElementById('soundBtn').onclick = toggleSound;
  document.getElementById('soundToggleBtn').onclick = toggleSound;
  syncSoundBtns();

  // 串门：输朋友房门号直达对方天空+小窝
  async function visitByDoor() {
    const input = document.getElementById('doorInput');
    const code = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) { showToast('房门号是 6 位，再核对一下'); return; }
    try {
      const d = await api('/api/door/' + encodeURIComponent(code));
      currentRoom = d.id; viewMode = 'room';
      roomDoorCode = d.doorCode || code;
      roomNestStyle = d.nestStyle || 'warm';
      document.body.classList.remove('composer-open', 'who-open');
      safeReplaceState('?room=' + encodeURIComponent(d.id));
      input.value = '';
      await enterScope(true);
      showToast('到 ' + (d.owner || 'TA') + ' 的天空了，留一句话吧');
    } catch (err) { showToast(err.message); }
  }
  document.getElementById('visitBtn').onclick = visitByDoor;
  document.getElementById('doorInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); visitByDoor(); }
  });

  // 小窝布置：房主一键换灯光风格
  document.querySelectorAll('#nestStyles button').forEach(btn => {
    btn.onclick = async () => {
      if (!currentRoom || !isCurrentUserOwner()) { showToast('只有天空主人能布置小窝'); return; }
      try {
        const d = await api('/api/rooms/' + encodeURIComponent(currentRoom) + '/nest', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-owner-code': storedOwnerCode() || '' },
          body: JSON.stringify({ style: btn.dataset.style })
        });
        roomNestStyle = d.nestStyle;
        renderProfile();
        showToast('小窝换好了');
      } catch (err) { showToast(err.message); }
    };
  });

  const cdEl = document.getElementById('countdown');
  function tickCountdown() {
    const diff = Math.max(0, APP_CONFIG.unlockTimestamp - Date.now());
    const d = Math.floor(diff / 86400000);
    const h = String(Math.floor((diff % 86400000) / 3600000)).padStart(2, '0');
    const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
    const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
    cdEl.textContent = d > 0 ? \`\${d}天 \${h}:\${m}:\${s}\` : \`\${h}:\${m}:\${s}\`;
    const hero = document.getElementById('heroCountdown');
    if (hero) {
      hero.textContent = diff <= 0 ? '🎆 零点到了，话都打开了'
        : '1月1日零点打开 · 还有 ' + d + ' 天 ' + h + ':' + m + ':' + s;
    }
  }
  tickCountdown();
  setInterval(tickCountdown, 1000);

  if (currentRoom && storedOwnerCode()) lsSet('ny_last_room', currentRoom); // 只记自己的天空，串门不覆盖
  window.__bootOk = true;
  var __bf = document.getElementById('bootFallback');
  if (__bf) __bf.style.display = 'none';
  renderProfile();
  enterScope(true);
  setInterval(async () => { await fetchWishes(); renderRoomBoard(); renderProfile(); }, 30000);
</script>
</body>
</html>`;
