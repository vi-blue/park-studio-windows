// 零点旋转木马 v3.9 · 极简互动版：每屏一个主要动作，大按钮大字（Cloudflare Workers 单文件版）
// v3.7：跨年小窝可进入房间，固定室内场景，房主摆家具（沙发/抱枕/玩偶等 12 种），布置存服务器。
// v3.6：邀请海报重做为 1080x1920 竖版（胶囊条/大标题/锁条/场景挂饰/底部奶白卡）。
// v3.5：默认海报邀请存相册、声音+震动反馈、广场只留最新 10 条且全部锁到零点、
// 「我的旋转木马」为默认入口、跨年小窝+6 位房门号串门（老房间自动补门牌）。
// 数据全部走服务器 KV：留言跨手机同步，所有留言零点前服务端不下发内容。
// 部署：粘贴本文件全部代码到 Cloudflare Worker，并绑定 KV，变量名必须是 MESSAGES。
// 可选环境变量 UNLOCK_AT（ISO 时间）仅供测试提前解锁，正式上线不要设置。

const DEFAULT_UNLOCK = '2026-12-31T16:00:00.000Z'; // 北京时间 2027-01-01 00:00
const SQUARE_ID = 'square';
const MAX_MESSAGES = 200;      // 我的旋转木马留言上限
const MAX_SQUARE = 500;        // 广场存储上限（防 KV 被撑爆）；接口只返回最新 10 条
const SQUARE_SHOW = 10;        // 广场只展示最新 10 条，新留言挤掉最旧展示
const NEST_STYLES = ['warm', 'pink', 'blue', 'green']; // 小窝灯光风格
// 小窝家具白名单（固定槽位，每种最多摆一件）；color 为 0-3 换色档
const FURNITURE_TYPES = ['sofa', 'pillow', 'doll', 'lamp', 'bookshelf', 'tree', 'table', 'catbed', 'curtain', 'chandelier', 'rug', 'fireplace'];
const MAX_FURNITURE = 12; // 家具数量上限（白名单共 12 种）
const DEFAULT_FURNITURE = [
  { type: 'sofa', color: 0 },
  { type: 'rug', color: 0 },
  { type: 'fireplace', color: 0 }
]; // 默认预摆沙发+地毯+壁炉，房间不空荡
// 校验家具数组：非数组/超上限/含白名单外类型返回 null；同种只留第一件；color 归一到 0-3
function normalizeFurniture(input) {
  if (!Array.isArray(input) || input.length > MAX_FURNITURE) return null;
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const type = item && typeof item === 'object' ? item.type : item;
    if (!FURNITURE_TYPES.includes(type)) return null;
    if (seen.has(type)) continue;
    seen.add(type);
    const color = item && Number.isInteger(item.color) && item.color >= 0 && item.color <= 3 ? item.color : 0;
    out.push({ type, color });
  }
  return out;
}
// 对外布置：老房间没有 nestFurniture（或数据坏了）用默认布置
function publicFurniture(room) {
  const f = normalizeFurniture(room && room.nestFurniture);
  return f ? f : DEFAULT_FURNITURE.map(x => ({ type: x.type, color: x.color }));
}
const MAX_PHOTO_BYTES = 200 * 1024; // 单张照片上限 200KB（前端先压缩）
const MAX_PHOTOS_PER_ROOM = 50;     // 每座旋转木马照片数上限，防 KV 被撑爆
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
      if (!normalizeFurniture(room.nestFurniture)) { room.nestFurniture = publicFurniture(room); dirty = true; }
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

  // POST /api/rooms  建我的旋转木马（主人码服务端生成只存哈希；同时生成房门号与小窝）
  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    if (!(await rateLimit(env, request, 'room', 20))) return json({ error: '建得太频繁了，稍后再试' }, 429);
    const body = await readJson(request);
    const owner = clean(body.owner, 12) || '房主';
    if (hasBlocked(owner)) return json({ error: '昵称里有不能用的词，换一个' }, 400);
    const id = randId(8);
    const ownerCode = randOwnerCode();
    const room = { id, owner, ownerCodeHash: await sha256(ownerCode), created: now, nestStyle: 'warm', nestFurniture: publicFurniture(null) };
    await assignDoorCode(env, room);
    await env.MESSAGES.put('room:' + id, JSON.stringify(room));
    return json({ id, owner, ownerCode, doorCode: room.doorCode, nestStyle: room.nestStyle, nestFurniture: room.nestFurniture, unlockAt: unlock });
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
    return json({ id: room.id, owner: room.owner, doorCode: room.doorCode, nestStyle: room.nestStyle || 'warm', nestFurniture: publicFurniture(room) });
  }

  // POST /api/rooms/:id/nest  布置小窝：改灯光风格和/或家具布置（主人码校验）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'nest') {
    const room = await getRoom(env, parts[2], now);
    if (!room || room.square) return json({ error: '这座旋转木马不存在' }, 404);
    const body = await readJson(request);
    const code = request.headers.get('x-owner-code') || body.code || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有旋转木马主人能布置小窝' }, 403);
    const hasStyle = body.style != null;
    const hasFurniture = body.furniture != null;
    if (!hasStyle && !hasFurniture) return json({ error: '没有要布置的东西' }, 400);
    if (hasStyle && !NEST_STYLES.includes(body.style)) return json({ error: '没有这种小窝风格' }, 400);
    let furniture = null;
    if (hasFurniture) {
      furniture = normalizeFurniture(body.furniture);
      if (!furniture) return json({ error: '家具不对，再摆一次' }, 400);
    }
    if (hasStyle) room.nestStyle = body.style;
    if (hasFurniture) room.nestFurniture = furniture;
    await env.MESSAGES.put('room:' + room.id, JSON.stringify(room));
    return json({ ok: true, nestStyle: room.nestStyle, nestFurniture: publicFurniture(room), doorCode: room.doorCode });
  }

  // GET /api/rooms/:id  读旋转木马/广场（所有留言零点前不返回内容；广场只给最新 10 条）
  if (request.method === 'GET' && parts.length === 3 && parts[1] === 'rooms') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这座旋转木马不存在，链接可能抄错了' }, 404);
    const all = await listMessages(env, room.id); // 新的在前
    // 广场只保留展示最新 10 条：数据可保留在 KV，接口只给 10 条，新留言挤掉最旧展示
    const shown = room.square ? all.slice(0, SQUARE_SHOW) : all;
    const messages = shown.map(m => pubMessage(m, unlocked, !!room.square));
    const count = messages.length;
    const nextMilestone = [3, 7, 12].find(t => count < t) || null;
    return json({ id: room.id, owner: room.owner, square: !!room.square, created: room.created, unlocked, unlockAt: unlock, now, count, totalCount: all.length, doorCode: room.square ? null : (room.doorCode || null), nestStyle: room.square ? null : (room.nestStyle || 'warm'), nestFurniture: room.square ? null : publicFurniture(room), nextMilestone, remainingToMilestone: nextMilestone ? nextMilestone - count : 0, messages });
  }

  // POST /api/rooms/:id/messages  留言（我的旋转木马与广场一律封存到零点，不公开）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这座旋转木马不存在，链接可能抄错了' }, 404);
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
    if (existing.length >= (room.square ? MAX_SQUARE : MAX_MESSAGES)) return json({ error: '这座旋转木马已经挂满了' }, 400);
    if (photo && existing.filter(m => m.photo).length >= MAX_PHOTOS_PER_ROOM) return json({ error: '这座旋转木马的照片已经挂满了，不带照片也能留言' }, 400);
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
    if (!room) return json({ error: '这座旋转木马不存在' }, 404);
    const body = await readJson(request);
    if (!(await ownerCodeOk(room, body.code))) return json({ ok: false, error: '主人码不对' }, 403);
    return json({ ok: true });
  }

  // DELETE /api/rooms/:id/messages/:mid  主人删留言（带主人码；广场无主人，不可删）
  if (request.method === 'DELETE' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这座旋转木马不存在' }, 404);
    const code = request.headers.get('x-owner-code') || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有旋转木马主人能删留言' }, 403);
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
  <title>零点旋转木马 · 我的旋转木马</title>
  <meta name="description" content="建一座旋转木马，让朋友把祝福挂在这里。留言封存，零点前只能看到谁来过。1月1日零点，一起打开。" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="零点旋转木马" />
  <meta property="og:title" content="零点旋转木马 · 朋友的祝福，零点一起打开" />
  <meta property="og:description" content="来我的旋转木马挂个祝福吧。零点前我只能看到你来过，写了什么，零点才能看到。微信里点继续访问就能打开。" />
  <meta property="og:url" content="https://go.lingdian2027.top/" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="零点旋转木马 · 朋友的祝福，零点一起打开" />
  <meta name="twitter:description" content="来我的旋转木马挂个祝福吧。零点前只能看到谁来过，零点一起打开。" />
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

    /* ===== v3 个人旋转木马主页 ===== */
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
    #nest { --nest-light: #fcd34d; --nest-wall: #f3e2c7; --nest-roof: #b84a39;
      display: flex; flex-direction: column; align-items: center; gap: 4px;
      padding: 6px 10px 8px; border-radius: 16px;
      background: rgba(10,16,36,0.55); border: 1px solid var(--border); backdrop-filter: blur(10px); }
    #nest[data-style="pink"] { --nest-light: #f9a8d4; --nest-wall: #f7e3e0; --nest-roof: #c25e7e; }
    #nest[data-style="blue"] { --nest-light: #bae6fd; --nest-wall: #e3ecf7; --nest-roof: #4a6fa5; }
    #nest[data-style="green"] { --nest-light: #bbf7d0; --nest-wall: #e6f0dd; --nest-roof: #4c7a57; }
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
    /* ===== v3.7：可进入的小窝房间 / 家具 ===== */
    #enterNestBtn { width: 100%; padding: 13px; font-size: 17px; font-weight: 800;
      border-radius: 14px; }
    #nestSvg { cursor: pointer; }
    #nestRoom { position: fixed; inset: 0; z-index: 16; display: none;
      flex-direction: column; align-items: center;
      background: linear-gradient(180deg, #141b3d 0%, #1d2148 55%, #2a2140 100%);
      padding: 14px 12px calc(12px + env(safe-area-inset-bottom)); overflow-y: auto; }
    #nestRoom.open { display: flex; }
    #nestRoomTitle { font-size: 21px; font-weight: 800; margin: 2px 0 2px; text-align: center; }
    #nestRoomHint { font-size: 13px; color: #fde68a; min-height: 18px; text-align: center; }
    #roomScene { width: min(430px, 96vw); height: auto; display: block; margin: 4px auto 0;
      border-radius: 18px; box-shadow: 0 14px 40px rgba(0,0,0,0.45); }
    #roomScene .furniture { cursor: pointer; transform-box: fill-box; transform-origin: 50% 90%; }
    #roomScene .furn-bounce { animation: furnBounce 0.55s ease; }
    #roomScene .furn-sway { animation: furnSway 0.8s ease; }
    @keyframes furnBounce { 0%{transform:translateY(0) scale(1,1);} 35%{transform:translateY(-7px) scale(1.03,0.96);} 65%{transform:translateY(2px) scale(0.98,1.03);} 100%{transform:translateY(0) scale(1,1);} }
    @keyframes furnSway { 0%{transform:rotate(0);} 25%{transform:rotate(-7deg);} 55%{transform:rotate(6deg);} 80%{transform:rotate(-3deg);} 100%{transform:rotate(0);} }
    #roomScene .flame { transform-box: fill-box; transform-origin: 50% 100%;
      animation: flameFlicker 0.9s ease-in-out infinite alternate; }
    @keyframes flameFlicker { from{transform:scale(1,0.92);} to{transform:scale(1.06,1.1);} }
    #roomScene .win-fw { animation: winFw 2.6s ease-in-out infinite alternate; }
    @keyframes winFw { from{opacity:0.45;} to{opacity:1;} }
    #nestRoomBtns { width: min(430px, 96vw); display: flex; flex-direction: column; gap: 9px; margin-top: 10px; }
    #nestRoomBtns button { padding: 16px; font-size: 18px; font-weight: 800; border-radius: 15px; }
    #nestRoomBtns .row2 { display: flex; gap: 9px; }
    #nestRoomBtns .row2 button { flex: 1; padding: 13px; font-size: 16px; }
    #furnitureBar { width: min(430px, 96vw); display: none; margin-top: 10px; padding: 12px;
      border-radius: 16px; background: rgba(10,16,36,0.72); border: 1px solid var(--border); }
    #furnitureBar.open { display: block; }
    #furnitureBar .bar-title { font-size: 14px; color: #fde68a; margin-bottom: 9px; text-align: center; }
    #furnitureGrid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    #furnitureGrid button { padding: 10px 2px 8px; font-size: 13px; border-radius: 12px;
      display: flex; flex-direction: column; align-items: center; gap: 3px; }
    #furnitureGrid button .fic { font-size: 23px; line-height: 1.1; }
    #furnitureGrid button.on { border-color: var(--gold); color: #fde68a;
      background: rgba(251,191,36,0.16); }


    /* ===== v3.8 萌系治愈视觉大改版 ===== */
    :root {
      --cream: #fdf8ec; --cream-2: #fff3d9; --ink: #4a3520; --ink-soft: #8a6d3b;
      --gold-1: #ffd66b; --gold-2: #f5a623; --rose: #f49ac1; --mint: #b7e4c7;
      --card-shadow: 0 18px 44px rgba(3, 8, 30, 0.45), 0 3px 10px rgba(3, 8, 30, 0.3);
    }
    body {
      font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif;
      background:
        radial-gradient(ellipse 90% 46% at 50% -6%, rgba(96, 130, 220, 0.5), transparent 62%),
        radial-gradient(circle at 16% 12%, rgba(255, 214, 107, 0.14), transparent 34%),
        radial-gradient(circle at 86% 8%, rgba(244, 154, 193, 0.16), transparent 32%),
        linear-gradient(180deg, #060d2e 0%, #0d1b4a 38%, #1a2c66 66%, #2b447f 86%, #3d5a94 100%);
    }
    /* 夜空装饰层：月亮光晕 + 远山雪影 + 两侧雪松（SVG 一次绘制，不挡点击） */
    #skyDecor { position: fixed; inset: 0; z-index: 1; pointer-events: none; }
    #skyDecor svg { width: 100%; height: 100%; display: block; }
    #skyDecor .star { animation: starTwinkle 2.8s ease-in-out infinite alternate; }
    @keyframes starTwinkle { from { opacity: 0.25; } to { opacity: 1; } }
    #skyDecor .moon-halo { animation: moonBreath 5s ease-in-out infinite alternate; }
    @keyframes moonBreath { from { opacity: 0.55; } to { opacity: 0.9; } }
    /* 雪花常驻轻飘，满 7 个朋友时更密（原 ms-snow 逻辑保留） */
    #snowLayer { opacity: 0.5; }
    body.ms-snow #snowLayer { opacity: 1; }
    .snowflake { text-shadow: 0 0 6px rgba(255,255,255,0.8); }
    /* 标题衬线 + 奶白胶囊 */
    #profileHero h1 {
      font-family: "Songti SC", "STSong", "SimSun", serif; font-weight: 900;
      letter-spacing: 2px; color: #fdf6e3;
      text-shadow: 0 3px 0 rgba(20, 32, 80, 0.55), 0 10px 34px rgba(0,0,0,0.65);
    }
    #heroCountdown {
      display: inline-block; margin-top: 10px; padding: 6px 18px; border-radius: 999px;
      background: rgba(10, 22, 56, 0.55); border: 1.5px solid rgba(255,255,255,0.4);
      color: #ffe9b0; font-weight: 600; backdrop-filter: blur(6px);
    }
    #heroCount {
      background: var(--cream); color: var(--ink); border: 2px solid #f0dcae;
      font-weight: 800; box-shadow: 0 8px 22px rgba(3,8,30,0.4);
    }
    #heroMilestone { color: #dbe7ff; font-weight: 600; }
    #homeHint { font-family: "Songti SC", "STSong", serif; font-size: 19px; color: #fdf6e3; }
    /* 奶白圆角卡片统一 */
    .composer, .modal-box, #furnitureBar {
      background: linear-gradient(180deg, #fffdf6, var(--cream));
      color: var(--ink); border: 2px solid #f0dcae; border-radius: 26px;
      box-shadow: var(--card-shadow);
    }
    .composer { padding: 20px 18px 16px; }
    #composerTitle { font-family: "Songti SC", "STSong", serif; font-size: 22px; color: var(--ink); }
    textarea#msgInput, input#authorInput, #homeCreate input, #doorInput {
      background: #fffdf6; color: var(--ink); border: 2px solid #ecd9ac;
      box-shadow: inset 0 2px 6px rgba(138, 109, 59, 0.12);
    }
    textarea#msgInput:focus, input#authorInput:focus, #homeCreate input:focus, #doorInput:focus {
      border-color: var(--gold-2); box-shadow: 0 0 0 4px rgba(245, 166, 35, 0.22);
    }
    .char-count { color: #b49b6b; font-weight: 700; }
    .small-link { color: var(--ink-soft); font-weight: 600; }
    .modal-box h3 { font-family: "Songti SC", "STSong", serif; color: var(--ink); }
    .modal-box p { color: #5d4630; }
    .poster-hint { color: #b45309; font-weight: 700; }
    /* 按钮：金色渐变主按钮 + 奶白描边次按钮 + 按压回弹 + 呼吸光晕 */
    button { transition: transform 0.16s cubic-bezier(0.34, 1.8, 0.5, 1), box-shadow 0.2s ease, background 0.2s ease; }
    button:active { transform: scale(0.94); }
    button.primary, #homeCreateBtn, #submitBtn, #savePosterBtn, #enterNestBtn, #visitBtn {
      background: linear-gradient(180deg, var(--gold-1), var(--gold-2));
      color: #5b3a08; border: 2px solid #ffe3a1; font-weight: 800;
      box-shadow: 0 10px 26px rgba(245, 166, 35, 0.42), inset 0 1px 0 rgba(255,255,255,0.75);
      animation: btnBreath 2.6s ease-in-out infinite;
    }
    @keyframes btnBreath {
      0%, 100% { box-shadow: 0 10px 26px rgba(245,166,35,0.42), 0 0 0 0 rgba(255,214,107,0.45); }
      50% { box-shadow: 0 12px 30px rgba(245,166,35,0.55), 0 0 0 9px rgba(255,214,107,0); }
    }
    .dual-btns button.sub-action, #nestRoomBtns .sub-action, .modal-actions button:not(.primary):not(.plain) {
      background: rgba(253, 248, 236, 0.94); color: var(--ink);
      border: 2px solid #f0dcae; font-weight: 700;
      box-shadow: 0 8px 20px rgba(3,8,30,0.35);
    }
    #moreBtn, #soundToggleBtn {
      background: rgba(253, 248, 236, 0.88); color: var(--ink-soft);
      border: 1.5px solid rgba(240, 220, 174, 0.9); font-weight: 700;
      box-shadow: 0 6px 16px rgba(3,8,30,0.3);
    }
    .toast {
      background: var(--cream); color: var(--ink); border: 2px solid #f0dcae;
      border-radius: 999px; font-weight: 700; box-shadow: var(--card-shadow); padding: 10px 18px;
    }
    /* 留言挂饰：萌系贴纸图标 + 奶白署名牌 + 轻摇 */
    .ornament { gap: 0; padding: 2px; animation: ornSway 3.6s ease-in-out infinite alternate; transform-origin: 50% -14px; }
    @keyframes ornSway { from { transform: translate(-50%, -50%) rotate(-3.5deg); } to { transform: translate(-50%, -50%) rotate(3.5deg); } }
    .ornament::before {
      content: ""; width: 2px; height: 16px; margin-bottom: -3px;
      background: repeating-linear-gradient(180deg, rgba(255,255,255,0.85) 0 3px, transparent 3px 7px);
    }
    .ornament .sticker {
      width: 46px; height: 46px; display: grid; place-items: center;
      background: radial-gradient(circle at 38% 32%, #ffffff, #fdf3da 78%);
      border: 3px solid #ffffff; border-radius: 50%;
      box-shadow: 0 8px 18px rgba(3,8,30,0.45), 0 0 0 2px rgba(240,220,174,0.65), 0 0 22px var(--orb);
    }
    .ornament .sticker svg { width: 34px; height: 34px; display: block; }
    .ornament .who {
      margin-top: -5px; z-index: 1; font-size: 12px; font-weight: 800; color: #6b4f2a;
      padding: 2px 10px; border-radius: 999px; background: var(--cream);
      border: 2px solid #e7c98a; box-shadow: 0 5px 12px rgba(3,8,30,0.4);
    }
    .ornament:active .sticker { transform: scale(0.9); }
    #emptySky {
      background: rgba(10,22,56,0.5); border: 1.5px dashed rgba(255,255,255,0.45);
      border-radius: 20px; padding: 16px 20px; width: auto; max-width: 86vw;
      font-size: 15px; line-height: 1.7; backdrop-filter: blur(6px);
    }
    /* 小窝卡片奶白化 */
    #nest {
      background: linear-gradient(180deg, rgba(253,248,236,0.96), rgba(255,243,217,0.94));
      border: 2px solid #f0dcae; border-radius: 24px; box-shadow: var(--card-shadow);
      padding: 10px 14px 12px; gap: 7px;
    }
    #nestSvg { width: min(300px, 76vw); }
    #nestInfo { color: var(--ink); font-weight: 800; }
    #doorPlate {
      background: #fffdf6; color: #b45309; border: 2px solid #e7c98a;
      box-shadow: inset 0 2px 5px rgba(138,109,59,0.15);
    }
    #nestStyles button {
      background: #fffdf6; color: var(--ink-soft); border: 2px solid #ecd9ac; font-weight: 700;
    }
    #nestStyles button.active { background: var(--cream-2); color: #b45309; border-color: var(--gold-2); }
    /* 小窝房间：暖色墙面氛围 + 奶白家具栏 */
    #nestRoom {
      background:
        radial-gradient(ellipse 80% 40% at 50% -4%, rgba(255, 190, 120, 0.35), transparent 60%),
        linear-gradient(180deg, #2a2148 0%, #3a2c58 52%, #4a3358 100%);
    }
    #nestRoomTitle { font-family: "Songti SC", "STSong", serif; color: #fdf6e3; letter-spacing: 1px; }
    #roomScene { border: 4px solid #fdf8ec; border-radius: 24px; box-shadow: var(--card-shadow); }
    #furnitureBar .bar-title { color: #b45309; font-weight: 800; }
    #furnitureGrid button {
      background: #fffdf6; color: var(--ink); border: 2px solid #ecd9ac; font-weight: 700;
      border-radius: 16px; box-shadow: 0 4px 10px rgba(138,109,59,0.14);
    }
    #furnitureGrid button.on { background: var(--cream-2); border-color: var(--gold-2); color: #b45309; }
    /* 谁来过列表奶白卡 */
    .room-board {
      background: linear-gradient(180deg, #fffdf6, var(--cream)); color: var(--ink);
      border: 2px solid #f0dcae; border-radius: 22px; box-shadow: var(--card-shadow);
    }
    .room-item { background: #fffdf6; border: 1.5px solid #ecd9ac; color: var(--ink); border-radius: 14px; }
    /* 动效守卫：系统减少动态时停动画 */
    @media (prefers-reduced-motion: reduce) {
      .ornament, .snowflake, #skyDecor .star, #skyDecor .moon-halo,
      button.primary, #roomScene .flame, #roomScene .win-fw, .nest-smoke { animation: none !important; }
    }

    /* ===== v3.8 页面结构：胶囊条/大标题/锁条/底部奶白操作卡 ===== */
    #profileHero { top: 3.2vh; }
    #ownerCapsule {
      display: inline-flex; align-items: center; gap: 9px; pointer-events: auto;
      padding: 5px 20px 5px 6px; border-radius: 999px;
      background: rgba(10, 22, 56, 0.55); border: 1.5px solid rgba(255,255,255,0.45);
      backdrop-filter: blur(8px); color: #f8fafc; font-size: 16px; font-weight: 700;
      box-shadow: 0 8px 22px rgba(3,8,30,0.4);
    }
    #ownerAvatar {
      width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center;
      background: var(--mint); color: #14532d; font-size: 17px; font-weight: 900;
      border: 2px solid #ffffff;
    }
    #profileHero h1 { margin-top: 12px; line-height: 1.22; font-size: clamp(30px, 8.6vw, 44px); }
    #profileHero h1 .gold { color: #ffd66b; font-size: 1.18em; }
    #heroCountdown { font-size: 15px; }
    #bottomPanel {
      background: linear-gradient(180deg, #fffdf6, var(--cream));
      border: 2px solid #f0dcae; border-radius: 30px; box-shadow: var(--card-shadow);
      padding: 12px 16px 16px; gap: 8px;
    }
    #nest { background: transparent; border: none; box-shadow: none; padding: 0; }
    #nestSvg { width: min(330px, 82vw); }
    .dual-btns button.main-action { border-radius: 18px; }
    #homeCreate {
      background: linear-gradient(180deg, #fffdf6, var(--cream));
      border: 2px solid #f0dcae; border-radius: 26px; box-shadow: var(--card-shadow);
      padding: 20px 18px 16px; width: min(380px, 92vw); margin-left: auto; margin-right: auto;
    }
    #homeHint { color: var(--ink); text-shadow: none; font-weight: 800; }
    #squareEntry { color: var(--ink-soft); font-weight: 700; }

    /* ===== v3.9 零点旋转木马主题 ===== */
    #carouselScene { position: fixed; left: 50%; top: 25.5vh; transform: translateX(-50%); z-index: 3;
      width: min(620px, 98vw); height: min(45vh, 460px); pointer-events: auto; cursor: pointer;
      -webkit-tap-highlight-color: transparent; }
    #carouselScene svg { width: 100%; height: 100%; display: block; overflow: visible;
      filter: drop-shadow(0 18px 28px rgba(3,8,30,0.45)); }
    #carouselRotor { transform-box: fill-box; transform-origin: 50% 50%;
      animation: carouselIdle 7s ease-in-out infinite alternate; }
    @keyframes carouselIdle {
      from { transform: translateX(-7px) scaleX(0.985); }
      to { transform: translateX(7px) scaleX(1.015); }
    }
    #carouselScene.spinning #carouselRotor { animation: carouselSpinOnce 1.25s cubic-bezier(.3,.7,.3,1); }
    @keyframes carouselSpinOnce {
      0% { transform: translateX(0) scaleX(1); }
      25% { transform: translateX(10px) scaleX(0.08); }
      50% { transform: translateX(0) scaleX(-1); }
      75% { transform: translateX(-10px) scaleX(-0.08); }
      100% { transform: translateX(0) scaleX(1); }
    }
    .carousel-horse-bob { transform-box: fill-box; transform-origin: 50% 50%;
      animation: horseBob 2.2s ease-in-out infinite alternate; }
    @keyframes horseBob { from { transform: translateY(-7px) rotate(-1.2deg); } to { transform: translateY(8px) rotate(1.2deg); } }
    .carousel-light { animation: carouselLightTwinkle 1.15s ease-in-out infinite alternate; }
    @keyframes carouselLightTwinkle { from { opacity: 0.45; } to { opacity: 1; } }
    body.carousel-celebrate .carousel-light { animation: carouselLightFlash 0.32s ease-in-out infinite alternate; }
    @keyframes carouselLightFlash { from { opacity: 0.25; } to { opacity: 1; } }
    body.carousel-celebrate #carouselScene svg { filter: drop-shadow(0 0 26px rgba(255,214,107,0.75)); }
    @media (prefers-reduced-motion: reduce) {
      #carouselRotor, .carousel-horse-bob, .carousel-light { animation: none !important; }
    }
  </style>
</head>
<body class="view-home" style="background:#040714;color:#f8fafc">
  <div id="bootFallback">
    <h2>零点旋转木马</h2>
    <p>朋友的话挂在旋转木马上，2027 年 1 月 1 日零点一起打开。</p>
    <p>当前浏览器没能正常打开页面，复制链接到手机浏览器试试。</p>
    <button onclick="__copyLinkFallback()">复制链接到浏览器打开</button>
    <div id="bootErrorMsg"></div>
  </div>
  <noscript><div style="position:fixed;inset:0;z-index:100;background:#040714;color:#f8fafc;padding:18vh 28px;text-align:center">零点旋转木马需要开启 JavaScript 才能打开，请复制链接到浏览器访问。</div></noscript>
  <script>
    const APP_CONFIG = {
      unlockTimestamp: Date.parse('2026-12-31T16:00:00.000Z'), // 2027-01-01 00:00 北京时间，写死不按年份算
      realtimeEnabled: false
    };
  </script>

  <canvas id="sky"></canvas>
  <div id="skyDecor" aria-hidden="true"><svg viewBox="0 0 400 720" preserveAspectRatio="xMidYMid slice">
    <defs>
      <radialGradient id="moonGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#f2f7ff" stop-opacity="0.85"/>
        <stop offset="45%" stop-color="#cfe0ff" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="#cfe0ff" stop-opacity="0"/>
      </radialGradient>
      <g id="pineTree">
        <rect x="-3" y="-14" width="6" height="14" rx="2" fill="#4a3226"/>
        <path d="M0 -118 L30 -58 L-30 -58 Z" fill="#1d3a5f"/>
        <path d="M0 -88 L38 -22 L-38 -22 Z" fill="#24466e"/>
        <path d="M0 -54 L44 6 L-44 6 Z" fill="#2c5282"/>
        <g fill="#eef4fb"><circle cx="-24" cy="-56" r="8"/><circle cx="0" cy="-60" r="9"/><circle cx="24" cy="-56" r="8"/><circle cx="-32" cy="-20" r="9"/><circle cx="0" cy="-25" r="10"/><circle cx="32" cy="-20" r="9"/><circle cx="-38" cy="4" r="10"/><circle cx="0" cy="0" r="11"/><circle cx="38" cy="4" r="10"/><circle cx="0" cy="-118" r="7"/></g>
      </g>
      <g id="starDot"><circle r="1.8" fill="#ffffff"/></g>
    </defs>
    <g fill="#ffffff">
      <use href="#starDot" class="star" x="34" y="60"/><use href="#starDot" class="star" x="88" y="130" style="animation-delay:.6s"/>
      <use href="#starDot" class="star" x="150" y="44" style="animation-delay:1.1s"/><use href="#starDot" class="star" x="226" y="96" style="animation-delay:.3s"/>
      <use href="#starDot" class="star" x="292" y="52" style="animation-delay:1.6s"/><use href="#starDot" class="star" x="352" y="118" style="animation-delay:.9s"/>
      <use href="#starDot" class="star" x="58" y="238" style="animation-delay:1.3s"/><use href="#starDot" class="star" x="330" y="224" style="animation-delay:.2s"/>
      <use href="#starDot" class="star" x="196" y="176" style="animation-delay:1.9s"/><use href="#starDot" class="star" x="120" y="300" style="animation-delay:.8s"/>
      <use href="#starDot" class="star" x="286" y="316" style="animation-delay:1.4s"/><use href="#starDot" class="star" x="370" y="300" style="animation-delay:.5s"/>
    </g>
    <circle class="moon-halo" cx="64" cy="104" r="86" fill="url(#moonGlow)"/>
    <circle cx="64" cy="104" r="40" fill="#eef3fc"/>
    <g fill="rgba(178,196,226,0.55)"><circle cx="50" cy="92" r="7"/><circle cx="78" cy="114" r="9"/><circle cx="58" cy="124" r="5"/></g>
    <path d="M0 612 L64 548 L128 600 L196 536 L268 602 L332 552 L400 606 L400 720 L0 720 Z" fill="#16264f" opacity="0.75"/>
    <path d="M0 612 L64 548 L96 580 L64 572 L34 594 Z M196 536 L232 572 L196 562 L166 584 Z M332 552 L362 580 L332 572 L306 590 Z" fill="#dfeaf8" opacity="0.8"/>
    <path d="M0 664 Q110 622 210 656 Q310 688 400 648 L400 720 L0 720 Z" fill="#0e1a3e" opacity="0.9"/>
    <use href="#pineTree" transform="translate(18 706) scale(1.15)"/>
    <use href="#pineTree" transform="translate(382 706) scale(-1.15 1.15)"/>
    <use href="#pineTree" transform="translate(56 718) scale(0.8)"/>
    <use href="#pineTree" transform="translate(344 718) scale(-0.8 0.8)"/>
  </svg></div>


  <div id="carouselScene" role="button" aria-label="零点旋转木马，点一下转一圈" title="点一下转一圈">
    <svg viewBox="0 0 640 460" aria-hidden="true">
      <defs>
        <linearGradient id="carouselColumn" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#f7c8d8"/><stop offset="0.28" stop-color="#fff8ec"/>
          <stop offset="0.52" stop-color="#bfe3f2"/><stop offset="0.76" stop-color="#fff3d9"/>
          <stop offset="1" stop-color="#e8a7bf"/>
        </linearGradient>
        <radialGradient id="carouselGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#ffe9a8" stop-opacity="0.55"/>
          <stop offset="100%" stop-color="#ffe9a8" stop-opacity="0"/>
        </radialGradient>
        <clipPath id="canopyClip"><path d="M64 174 Q320 96 576 174 L548 204 Q320 142 92 204 Z"/></clipPath>
        <g id="carouselHorse">
          <path d="M-52 8 Q-76 -8 -70 -34 Q-48 -18 -38 2Z" fill="var(--saddle)" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>
          <path d="M-42 28 L-52 66 M-24 34 L-18 70 M34 34 L28 70 M50 24 L62 58" stroke="currentColor" stroke-width="13" stroke-linecap="round"/>
          <path d="M-56 66 h14 M-25 70 h14 M21 70 h14 M55 58 h14" stroke="#8a5a3b" stroke-width="7" stroke-linecap="round"/>
          <ellipse cx="0" cy="8" rx="58" ry="34" fill="currentColor" stroke="#fff" stroke-width="4"/>
          <path d="M38 -8 Q54 -42 78 -48 L94 -34 Q92 -16 72 -12 L54 8Z" fill="currentColor" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>
          <path d="M48 -34 Q42 -58 58 -66 L66 -46 Q56 -38 58 -22Z" fill="var(--saddle)" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>
          <path d="M42 -30 Q28 -48 36 -62 Q52 -50 52 -28Z" fill="var(--saddle)"/>
          <path d="M-28 -18 Q0 -34 30 -18 L24 12 Q0 2 -22 12Z" fill="var(--saddle)" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>
          <path d="M-18 -8 h38" stroke="#ffd66b" stroke-width="5" stroke-linecap="round"/>
          <circle cx="76" cy="-34" r="4.5" fill="#4a3520"/>
          <circle cx="86" cy="-22" r="6" fill="#f9a8c9" opacity="0.9"/>
          <path d="M88 -18 q5 4 0 8" stroke="#8a5a3b" stroke-width="3" fill="none" stroke-linecap="round"/>
          <circle cx="0" cy="-2" r="9" fill="#ffd66b" stroke="#fff" stroke-width="3"/>
        </g>
      </defs>
      <ellipse cx="320" cy="252" rx="300" ry="205" fill="url(#carouselGlow)"/>
      <ellipse cx="320" cy="424" rx="292" ry="30" fill="#eef4fb"/>
      <ellipse cx="320" cy="414" rx="252" ry="25" fill="#ffffff"/>
      <use href="#pineTree" transform="translate(34 420) scale(0.92)"/>
      <use href="#pineTree" transform="translate(606 420) scale(-0.92 0.92)"/>
      <use href="#nestLantern" transform="translate(74 330) scale(0.9)"/>
      <use href="#nestLantern" transform="translate(566 330) scale(0.9)"/>
      <g id="carouselRotor">
        <rect x="282" y="188" width="76" height="196" rx="24" fill="url(#carouselColumn)" stroke="#fff" stroke-width="4"/>
        <path d="M301 196 v180 M320 192 v188 M339 196 v180" stroke="rgba(255,255,255,0.75)" stroke-width="5"/>
        <circle cx="320" cy="244" r="24" fill="#fff8ec" stroke="#f5a623" stroke-width="5"/>
        <path d="M320 226 l5.5 12 13 1.6 -9.6 8.8 2.6 12.8 -11.5 -6.4 -11.5 6.4 2.6 -12.8 -9.6 -8.8 13 -1.6Z" fill="#ffd66b" stroke="#d97706" stroke-width="2.4" stroke-linejoin="round"/>
        <g stroke="#f6c453" stroke-width="8" stroke-linecap="round">
          <line x1="132" y1="196" x2="132" y2="384"/><line x1="228" y1="196" x2="228" y2="384"/>
          <line x1="412" y1="196" x2="412" y2="384"/><line x1="508" y1="196" x2="508" y2="384"/>
        </g>
        <g transform="translate(132 302) scale(0.82 0.82)" style="color:#f9a8c9;--saddle:#7cc4e8"><g class="carousel-horse-bob" style="animation-delay:0s"><use href="#carouselHorse"/></g></g>
        <g transform="translate(228 326) scale(0.72 0.72)" style="color:#8ecae6;--saddle:#f49ac1"><g class="carousel-horse-bob" style="animation-delay:-0.7s"><use href="#carouselHorse"/></g></g>
        <g transform="translate(412 326) scale(-0.72 0.72)" style="color:#ffd66b;--saddle:#e85d75"><g class="carousel-horse-bob" style="animation-delay:-1.1s"><use href="#carouselHorse"/></g></g>
        <g transform="translate(508 302) scale(-0.82 0.82)" style="color:#a7e8bd;--saddle:#f5a623"><g class="carousel-horse-bob" style="animation-delay:-0.35s"><use href="#carouselHorse"/></g></g>
        <ellipse cx="320" cy="398" rx="238" ry="34" fill="#e85d75" stroke="#fff" stroke-width="5"/>
        <ellipse cx="320" cy="388" rx="238" ry="34" fill="#fff3d9" stroke="#f0dcae" stroke-width="4"/>
        <path d="M96 388 q28 18 56 0 q28 18 56 0 q28 18 56 0 q28 18 56 0 q28 18 56 0 q28 18 56 0 q28 18 56 0 q28 18 56 0" fill="none" stroke="#e85d75" stroke-width="7" stroke-linecap="round"/>
      </g>
      <g clip-path="url(#canopyClip)"><path d="M320 54 L76 168 Q96 184 117 164 Z" fill="#e85d75"/><path d="M320 54 L117 164 Q137 180 157 160 Z" fill="#fff3d9"/><path d="M320 54 L157 160 Q178 176 198 157 Z" fill="#e85d75"/><path d="M320 54 L198 157 Q218 173 239 154 Z" fill="#fff3d9"/><path d="M320 54 L239 154 Q259 170 280 153 Z" fill="#e85d75"/><path d="M320 54 L280 153 Q300 169 320 152 Z" fill="#fff3d9"/><path d="M320 54 L320 152 Q341 169 361 153 Z" fill="#e85d75"/><path d="M320 54 L361 153 Q381 170 402 154 Z" fill="#fff3d9"/><path d="M320 54 L402 154 Q422 173 442 157 Z" fill="#e85d75"/><path d="M320 54 L442 157 Q463 176 483 160 Z" fill="#fff3d9"/><path d="M320 54 L483 160 Q503 180 524 164 Z" fill="#e85d75"/><path d="M320 54 L524 164 Q544 184 564 168 Z" fill="#fff3d9"/></g>
      <path d="M64 174 Q320 96 576 174 L548 204 Q320 142 92 204 Z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>
      <circle cx="92" cy="184" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="125" cy="188" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="157" cy="191" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="190" cy="194" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="222" cy="197" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="255" cy="198" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="288" cy="200" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="320" cy="200" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="353" cy="200" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="385" cy="198" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="418" cy="197" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="451" cy="194" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="483" cy="191" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/><circle cx="516" cy="188" r="17" fill="#e85d75" stroke="#fff" stroke-width="2"/><circle cx="548" cy="184" r="17" fill="#fff3d9" stroke="#fff" stroke-width="2"/>
      <circle class="carousel-light" cx="92" cy="176" r="13" fill="#ffd66b" opacity="0.35" style="animation-delay:0.00s"/><circle class="carousel-light" cx="92" cy="176" r="6" fill="#ffd66b" stroke="#fff" stroke-width="2" style="animation-delay:0.00s"/><circle class="carousel-light" cx="125" cy="180" r="13" fill="#f49ac1" opacity="0.35" style="animation-delay:0.11s"/><circle class="carousel-light" cx="125" cy="180" r="6" fill="#f49ac1" stroke="#fff" stroke-width="2" style="animation-delay:0.11s"/><circle class="carousel-light" cx="157" cy="184" r="13" fill="#8ecae6" opacity="0.35" style="animation-delay:0.22s"/><circle class="carousel-light" cx="157" cy="184" r="6" fill="#8ecae6" stroke="#fff" stroke-width="2" style="animation-delay:0.22s"/><circle class="carousel-light" cx="190" cy="187" r="13" fill="#b5e48c" opacity="0.35" style="animation-delay:0.33s"/><circle class="carousel-light" cx="190" cy="187" r="6" fill="#b5e48c" stroke="#fff" stroke-width="2" style="animation-delay:0.33s"/><circle class="carousel-light" cx="222" cy="190" r="13" fill="#ffd66b" opacity="0.35" style="animation-delay:0.44s"/><circle class="carousel-light" cx="222" cy="190" r="6" fill="#ffd66b" stroke="#fff" stroke-width="2" style="animation-delay:0.44s"/><circle class="carousel-light" cx="255" cy="192" r="13" fill="#f49ac1" opacity="0.35" style="animation-delay:0.55s"/><circle class="carousel-light" cx="255" cy="192" r="6" fill="#f49ac1" stroke="#fff" stroke-width="2" style="animation-delay:0.55s"/><circle class="carousel-light" cx="288" cy="194" r="13" fill="#8ecae6" opacity="0.35" style="animation-delay:0.66s"/><circle class="carousel-light" cx="288" cy="194" r="6" fill="#8ecae6" stroke="#fff" stroke-width="2" style="animation-delay:0.66s"/><circle class="carousel-light" cx="320" cy="194" r="13" fill="#b5e48c" opacity="0.35" style="animation-delay:0.77s"/><circle class="carousel-light" cx="320" cy="194" r="6" fill="#b5e48c" stroke="#fff" stroke-width="2" style="animation-delay:0.77s"/><circle class="carousel-light" cx="353" cy="194" r="13" fill="#ffd66b" opacity="0.35" style="animation-delay:0.88s"/><circle class="carousel-light" cx="353" cy="194" r="6" fill="#ffd66b" stroke="#fff" stroke-width="2" style="animation-delay:0.88s"/><circle class="carousel-light" cx="385" cy="192" r="13" fill="#f49ac1" opacity="0.35" style="animation-delay:0.99s"/><circle class="carousel-light" cx="385" cy="192" r="6" fill="#f49ac1" stroke="#fff" stroke-width="2" style="animation-delay:0.99s"/><circle class="carousel-light" cx="418" cy="190" r="13" fill="#8ecae6" opacity="0.35" style="animation-delay:1.10s"/><circle class="carousel-light" cx="418" cy="190" r="6" fill="#8ecae6" stroke="#fff" stroke-width="2" style="animation-delay:1.10s"/><circle class="carousel-light" cx="451" cy="187" r="13" fill="#b5e48c" opacity="0.35" style="animation-delay:1.21s"/><circle class="carousel-light" cx="451" cy="187" r="6" fill="#b5e48c" stroke="#fff" stroke-width="2" style="animation-delay:1.21s"/><circle class="carousel-light" cx="483" cy="184" r="13" fill="#ffd66b" opacity="0.35" style="animation-delay:1.32s"/><circle class="carousel-light" cx="483" cy="184" r="6" fill="#ffd66b" stroke="#fff" stroke-width="2" style="animation-delay:1.32s"/><circle class="carousel-light" cx="516" cy="180" r="13" fill="#f49ac1" opacity="0.35" style="animation-delay:1.43s"/><circle class="carousel-light" cx="516" cy="180" r="6" fill="#f49ac1" stroke="#fff" stroke-width="2" style="animation-delay:1.43s"/><circle class="carousel-light" cx="548" cy="176" r="13" fill="#8ecae6" opacity="0.35" style="animation-delay:1.54s"/><circle class="carousel-light" cx="548" cy="176" r="6" fill="#8ecae6" stroke="#fff" stroke-width="2" style="animation-delay:1.54s"/>
      <line x1="320" y1="54" x2="320" y2="24" stroke="#f6c453" stroke-width="7" stroke-linecap="round"/>
      <path d="M320 2 l7.5 16.5 18 2.2 -13.3 12.3 3.6 17.7 -15.8 -8.8 -15.8 8.8 3.6 -17.7 -13.3 -12.3 18 -2.2Z" fill="#ffd66b" stroke="#fff" stroke-width="3.4" stroke-linejoin="round"/>
    </svg>
  </div>
  <div id="skeleton"><div>正在打开旋转木马…</div><div class="sk-bar"></div><div class="sk-bar short"></div></div>
  <div id="netError"><div id="netErrorMsg">网络不太好，没打开。</div><button id="netRetryBtn">再试一次</button></div>
  <div id="snowLayer"></div>
  <div id="cityLights"></div>
  <div id="bigFwBadge">🎠 12 个朋友集齐了，零点旋转木马转起来</div>
  <div id="ornamentLayer"></div>
  <div id="emptySky">还没有人来<br/>发海报邀请朋友，或告诉他们你的房门号</div>
  <header id="profileHero">
    <div id="ownerCapsule"><span id="ownerAvatar">零</span><span id="ownerCapsuleText">零点旋转木马</span></div>
    <h1 id="heroTitle">零点旋转木马</h1>
    <div id="heroCountdown">🔒 1月1日零点一起拆开</div>
    <div><span id="heroCount">已收到 0 个祝福</span></div>
    <div id="heroMilestone"></div>
    <div id="homeCreate">
      <div id="homeHint">朋友给你留的话，零点一起打开</div>
      <input id="homeNameInput" type="text" maxlength="12" placeholder="你的名字" />
      <button id="homeCreateBtn" class="primary">建我的旋转木马</button>
      <button id="squareEntry">去广场看看</button>
    </div>
  </header>
  <div id="bottomPanel">
    <div id="nest" data-style="warm">
      <svg id="nestSvg" viewBox="0 0 300 168" aria-label="跨年小窝">
        <defs>
          <radialGradient id="winGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#ffe9a8" stop-opacity="0.95"/>
            <stop offset="100%" stop-color="#ffe9a8" stop-opacity="0"/>
          </radialGradient>
          <g id="nestPine">
            <rect x="-2.4" y="-10" width="4.8" height="10" rx="2" fill="#5b3a29"/>
            <path d="M0 -86 L22 -42 L-22 -42 Z" fill="#1d3a5f"/>
            <path d="M0 -64 L28 -16 L-28 -16 Z" fill="#24466e"/>
            <path d="M0 -40 L33 4 L-33 4 Z" fill="#2c5282"/>
            <g fill="#eef4fb"><circle cx="-17" cy="-41" r="6"/><circle cx="0" cy="-44" r="7"/><circle cx="17" cy="-41" r="6"/><circle cx="-24" cy="-15" r="7"/><circle cx="0" cy="-19" r="8"/><circle cx="24" cy="-15" r="7"/><circle cx="-28" cy="3" r="8"/><circle cx="0" cy="0" r="9"/><circle cx="28" cy="3" r="8"/><circle cx="0" cy="-86" r="5"/></g>
          </g>
          <g id="nestLantern">
            <circle r="17" fill="url(#winGlow)"/>
            <line x1="0" y1="-22" x2="0" y2="-11" stroke="#5b3a29" stroke-width="2.4"/>
            <ellipse cy="0" rx="10" ry="11" fill="#f6c453" stroke="#b45309" stroke-width="2"/>
            <ellipse cy="0" rx="5" ry="11" fill="none" stroke="rgba(180,83,9,0.55)" stroke-width="1.6"/>
            <rect x="-5" y="-14" width="10" height="4" rx="2" fill="#92400e"/>
            <rect x="-5" y="10" width="10" height="4" rx="2" fill="#92400e"/>
            <line x1="0" y1="14" x2="0" y2="21" stroke="#dc2626" stroke-width="2.6" stroke-linecap="round"/>
          </g>
        </defs>
        <ellipse cx="150" cy="152" rx="142" ry="15" fill="#eef4fb"/>
        <ellipse cx="118" cy="146" rx="104" ry="12" fill="#ffffff"/>
        <use href="#nestPine" transform="translate(30 148) scale(0.92)"/>
        <use href="#nestPine" transform="translate(270 148) scale(-0.92 0.92)"/>
        <circle class="nest-smoke" cx="212" cy="26" r="7"></circle>
        <circle class="nest-smoke" cx="222" cy="15" r="5"></circle>
        <circle class="nest-smoke" cx="233" cy="6" r="3.6"></circle>
        <rect x="198" y="30" width="17" height="34" rx="3" fill="#8a5a44"/>
        <rect x="194" y="26" width="25" height="8" rx="3" fill="#ffffff"/>
        <rect class="nest-wall" x="72" y="76" width="156" height="70" rx="9"></rect>
        <rect x="72" y="76" width="156" height="70" rx="9" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
        <polygon class="nest-roof" points="52,82 150,26 248,82"></polygon>
        <path d="M52 82 L150 26 L248 82 L228 82 L150 40 L72 82 Z" fill="#ffffff"/>
        <g fill="#ffffff"><circle cx="66" cy="82" r="9"/><circle cx="96" cy="80" r="10"/><circle cx="128" cy="79" r="10"/><circle cx="160" cy="79" r="10"/><circle cx="192" cy="80" r="10"/><circle cx="222" cy="82" r="9"/></g>
        <circle cx="102" cy="108" r="30" fill="url(#winGlow)"/>
        <circle cx="198" cy="108" r="30" fill="url(#winGlow)"/>
        <rect class="nest-light" x="86" y="92" width="32" height="32" rx="7"></rect>
        <rect class="nest-light" x="182" y="92" width="32" height="32" rx="7"></rect>
        <path d="M102 92 V124 M86 108 H118 M198 92 V124 M182 108 H214" stroke="#92400e" stroke-width="3.4"/>
        <rect x="86" y="92" width="32" height="32" rx="7" fill="none" stroke="#92400e" stroke-width="3.4"/>
        <rect x="182" y="92" width="32" height="32" rx="7" fill="none" stroke="#92400e" stroke-width="3.4"/>
        <rect x="80" y="124" width="44" height="7" rx="3.5" fill="#ffffff"/>
        <rect x="176" y="124" width="44" height="7" rx="3.5" fill="#ffffff"/>
        <path class="nest-door" d="M134 146 V104 a16 16 0 0 1 32 0 V146 Z"></path>
        <circle class="nest-light" cx="160" cy="124" r="3"></circle>
        <path d="M138 146 h24" stroke="#ffffff" stroke-width="5" stroke-linecap="round"/>
        <use href="#nestLantern" transform="translate(62 104)"/>
        <use href="#nestLantern" transform="translate(238 104)"/>
        <g fill="rgba(120,150,190,0.5)">
          <ellipse cx="128" cy="156" rx="5" ry="2.6" transform="rotate(-18 128 156)"/>
          <ellipse cx="142" cy="160" rx="5" ry="2.6" transform="rotate(14 142 160)"/>
          <ellipse cx="158" cy="156" rx="5" ry="2.6" transform="rotate(-14 158 156)"/>
          <ellipse cx="172" cy="160" rx="5" ry="2.6" transform="rotate(16 172 160)"/>
        </g>
      </svg>
      <div id="nestInfo"><span id="nestTitle">跨年小窝</span><span id="doorPlate">房门号 ------</span></div>
      <button type="button" id="enterNestBtn" class="primary">进小窝看看</button>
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
      <button id="giveBtn" class="primary main-action">给 TA 挂个祝福</button>
      <button id="inviteBtn" class="sub-action">邀请朋友</button>
      <button id="whoBtn" class="sub-action" style="display:none;">看谁来过</button>
      <button id="posterSmall">复制邀请链接</button>
    </div>
  </div>

  <div id="nestRoom">
    <div id="nestRoomTitle">跨年小窝</div>
    <div id="nestRoomHint"></div>
    <svg id="roomScene" viewBox="0 0 400 520" aria-label="小窝房间"></svg>
    <div id="nestRoomBtns">
      <button type="button" id="roomGiveBtn" class="primary main-action">给 TA 挂个祝福</button>
      <div class="row2">
        <button type="button" id="decorateBtn" class="sub-action" style="display:none;">布置小窝</button>
        <button type="button" id="roomBackBtn" class="sub-action">回旋转木马</button>
      </div>
    </div>
    <div id="furnitureBar">
      <div class="bar-title">点一下摆上，再点一下收起；点房间里的家具能换颜色</div>
      <div id="furnitureGrid"></div>
    </div>
  </div>

  <div id="stage-layer"></div>

  <button id="soundToggleBtn">🔊 声音</button>
  <button id="moreBtn">更多</button>
  <div class="topbar">
    <div class="group-pill">
      <div class="mode-switch">
        <button class="mode-btn active" id="tabSquare">广场</button>
        <button class="mode-btn" id="tabRoom">我的旋转木马</button>
      </div>
      <span id="roomBadge" style="color:#fde68a; display:none;"></span>
      <button id="createRoomBtn" style="padding:4px 9px; font-size:11px;">建我的旋转木马</button>
    </div>

    <div class="group-pill">
      <span>⏳ <strong id="countdown">--:--:--</strong></span>
      <div class="energy-wrap" title="能量满格旋转木马转起来">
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
        <select id="colorSelect" title="祝福颜色">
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
  // 默认进「我的旋转木马」：链接带 room 进对方旋转木马；没带就进自己上次建的旋转木马；没建过先建
  let currentRoom = queryParam('room') ? queryParam('room').trim() : lsGet('ny_last_room');

  // ===== 数据层（v2）：留言/点赞/主人码全部走服务器 KV，跨手机同步 =====
  let wishesCache = [];
  let roomOwnerName = '';
  let roomCount = 0;
  let roomDoorCode = '';
  let roomNestStyle = 'warm';
  let roomNestFurniture = [{ type: 'sofa', color: 0 }, { type: 'rug', color: 0 }, { type: 'fireplace', color: 0 }]; // 默认预摆沙发+地毯+壁炉
  let viewMode = currentRoom ? 'room' : 'home'; // home=建我的旋转木马 room=旋转木马主页 square=广场（次要入口）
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
      if (Array.isArray(d.nestFurniture)) roomNestFurniture = d.nestFurniture;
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
    } catch (e) { showNetError('网络不太好，旋转木马没打开。点下面再试一次。'); }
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
    if (launch && wishesCache.length) spinCarousel(false);
  }


  // ===== v3 个人旋转木马主页 =====
  function daysLeft() { return Math.max(0, Math.ceil((APP_CONFIG.unlockTimestamp - Date.now()) / 86400000)); }
  function milestoneText(count) {
    if (count >= 12) return '🎠 12 个朋友集齐了，零点旋转木马转起来';
    if (count >= 7) return '❄️ 正在飘雪，再来 ' + (12 - count) + ' 个朋友，零点旋转木马转起来';
    if (count >= 3) return '🏙️ 灯亮了，再来 ' + (7 - count) + ' 个朋友就飘雪';
    return '再来 ' + (3 - count) + ' 个朋友，灯就亮了';
  }
  const CAROUSEL_ORNAMENT_SLOTS = [
    { x: 18, y: 39 }, { x: 34, y: 35.5 }, { x: 50, y: 34 }, { x: 66, y: 35.5 }, { x: 82, y: 39 },
    { x: 24, y: 52 }, { x: 40, y: 56 }, { x: 60, y: 56 }, { x: 76, y: 52 },
    { x: 31, y: 65 }, { x: 50, y: 67 }, { x: 69, y: 65 }
  ];
  function hashPos(id, idx) {
    return CAROUSEL_ORNAMENT_SLOTS[idx % CAROUSEL_ORNAMENT_SLOTS.length];
  }

  // v3.8 挂饰贴纸图标：木马/信封/星星/雪花/灯笼/千纸鹤（精绘 SVG，白描边贴纸感）
  function ornamentIconSvg(kind, color) {
    const face = '<circle cx="-4" cy="-1" r="1.7" fill="#5b3a29"/><circle cx="4" cy="-1" r="1.7" fill="#5b3a29"/>' +
      '<path d="M-3 3.4 Q0 6 3 3.4" stroke="#5b3a29" stroke-width="1.7" fill="none" stroke-linecap="round"/>' +
      '<circle cx="-8" cy="2.6" r="2.6" fill="#f9a8c9" opacity="0.85"/><circle cx="8" cy="2.6" r="2.6" fill="#f9a8c9" opacity="0.85"/>';
    let inner = '';
    if (kind === 0) { // 木马
      inner = '<path d="M-13 14 L-8 -8 Q-5 -16 3 -17 L13 -11 Q16 -5 10 -2 L2 0 L5 14Z" fill="' + color + '" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>' +
        '<path d="M-8 -8 Q-15 -13 -12 -19 Q-4 -16 -3 -8Z" fill="#f49ac1"/>' +
        '<circle cx="6" cy="-9" r="2" fill="#4a3520"/><circle cx="10" cy="-4" r="3" fill="#f9a8c9"/>' +
        '<path d="M-14 16 h28" stroke="#f6c453" stroke-width="3.4" stroke-linecap="round"/>';
    } else if (kind === 1) { // 信封
      inner = '<rect x="-15" y="-10.5" width="30" height="21" rx="4" fill="#fff8ec" stroke="' + color + '" stroke-width="2.2"/>' +
        '<path d="M-15 -7 L0 4 L15 -7" stroke="' + color + '" stroke-width="2.2" fill="none" stroke-linejoin="round"/>' +
        '<path d="M0 8.6 C-6 3.6 -3.4 -1.4 0 1.2 C3.4 -1.4 6 3.6 0 8.6Z" fill="#f472b6"/>';
    } else if (kind === 2) { // 星星
      inner = '<path d="M0 -16 L4.4 -5.6 L15.6 -5 L6.8 2.4 L9.8 13.4 L0 7.4 L-9.8 13.4 L-6.8 2.4 L-15.6 -5 L-4.4 -5.6Z" fill="#fcd34d" stroke="#d97706" stroke-width="2" stroke-linejoin="round"/>' + face;
    } else if (kind === 3) { // 雪花
      let arms = '';
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * i / 3, ex = Math.cos(a) * 15, ey = Math.sin(a) * 15;
        const bx = Math.cos(a) * 10, by = Math.sin(a) * 10;
        arms += '<line x1="0" y1="0" x2="' + ex.toFixed(1) + '" y2="' + ey.toFixed(1) + '" stroke="#7cc4e8" stroke-width="2.8" stroke-linecap="round"/>' +
          '<line x1="' + bx.toFixed(1) + '" y1="' + by.toFixed(1) + '" x2="' + (bx + Math.cos(a + 0.7) * 6).toFixed(1) + '" y2="' + (by + Math.sin(a + 0.7) * 6).toFixed(1) + '" stroke="#7cc4e8" stroke-width="2.2" stroke-linecap="round"/>' +
          '<line x1="' + bx.toFixed(1) + '" y1="' + by.toFixed(1) + '" x2="' + (bx + Math.cos(a - 0.7) * 6).toFixed(1) + '" y2="' + (by + Math.sin(a - 0.7) * 6).toFixed(1) + '" stroke="#7cc4e8" stroke-width="2.2" stroke-linecap="round"/>';
      }
      inner = arms + '<circle r="4.4" fill="#e8f6ff" stroke="#7cc4e8" stroke-width="1.8"/>';
    } else if (kind === 4) { // 灯笼
      inner = '<line x1="0" y1="-17" x2="0" y2="-12" stroke="#b45309" stroke-width="2.2"/>' +
        '<ellipse cx="0" cy="0" rx="13.5" ry="12" fill="' + color + '"/>' +
        '<ellipse cx="0" cy="0" rx="7" ry="12" fill="none" stroke="rgba(255,255,255,0.65)" stroke-width="1.8"/>' +
        '<ellipse cx="0" cy="0" rx="13.5" ry="12" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="1.8"/>' +
        '<rect x="-6" y="-15" width="12" height="4" rx="2" fill="#f6c453"/><rect x="-6" y="11" width="12" height="4" rx="2" fill="#f6c453"/>' +
        '<line x1="0" y1="15" x2="0" y2="19" stroke="#dc2626" stroke-width="2.4" stroke-linecap="round"/>' + face;
    } else { // 千纸鹤
      inner = '<path d="M-16 6 L0 -3 L-4 11Z" fill="#fbcfe8" stroke="#db2777" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<path d="M16 -10 L2 -1 L9 10Z" fill="#f9a8d4" stroke="#db2777" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<path d="M-4 11 L0 -3 L9 10 L1 14Z" fill="#fdf2f8" stroke="#db2777" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<path d="M9 10 L17 3 L13 11Z" fill="#fdf2f8" stroke="#db2777" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<circle cx="11" cy="5" r="1.5" fill="#5b3a29"/>';
    }
    return '<svg viewBox="-20 -20 40 40" aria-hidden="true">' + inner + '</svg>';
  }
  function renderOrnaments() {
    const layer = document.getElementById('ornamentLayer');
    layer.innerHTML = '';
    if (viewMode === 'home') { document.getElementById('emptySky').style.display = 'none'; return; }
    document.getElementById('emptySky').style.display = wishesCache.length ? 'none' : 'block';
    wishesCache.slice(0, 12).forEach((w, idx) => {
      const pos = hashPos(w.id, idx);
      const el = document.createElement('button');
      el.className = 'ornament';
      el.style.left = pos.x + 'vw'; el.style.top = pos.y + 'vh';
      el.style.setProperty('--orb', PALETTES[w.colorIdx % PALETTES.length][0]);
      const who = document.createElement('span'); who.className = 'who';
      who.textContent = (w.author || '匿名好友') + (w.hasPhoto ? ' 📷' : '');
      const sticker = document.createElement('span'); sticker.className = 'sticker';
      sticker.innerHTML = ornamentIconSvg(idx % 6, PALETTES[w.colorIdx % PALETTES.length][0]);
      el.style.animationDelay = (idx % 7) * 0.45 + 's';
      el.appendChild(sticker); el.appendChild(who);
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
    cd.textContent = serverUnlocked ? '🎠 零点到了，祝福都打开了'
      : '🔒 1月1日零点一起拆开 · 还有 ' + d + ' 天';
    const capName = viewMode === 'home' ? '零点旋转木马'
      : viewMode === 'square' ? '广场旋转木马' : ((roomOwnerName || 'TA') + ' 的旋转木马');
    document.getElementById('ownerCapsuleText').textContent = capName;
    document.getElementById('ownerAvatar').textContent = capName.slice(0, 1);
    const giveBtn = document.getElementById('giveBtn');
    const inviteBtn = document.getElementById('inviteBtn');
    const whoBtn = document.getElementById('whoBtn');
    const owner = viewMode === 'room' && isCurrentUserOwner();
    document.body.classList.toggle('is-owner', owner);
    if (viewMode === 'home') {
      title.innerHTML = '建一座<span class="gold">旋转木马</span><br/>等朋友来挂祝福';
      cnt.textContent = '朋友给你留的话，零点一起打开';
      ms.textContent = '';
      document.getElementById('dualBtns').style.display = 'none';
    } else if (viewMode === 'room') {
      title.innerHTML = owner
        ? '来给我的旋转木马<br/>挂个<span class="gold">祝福</span>吧'
        : '来给' + escapeHtml(roomOwnerName || 'TA') + '的旋转木马<br/>挂个<span class="gold">祝福</span>吧';
      cnt.textContent = roomCount ? '已经有 ' + roomCount + ' 个朋友来过' : '还没有人来过';
      ms.textContent = milestoneText(roomCount);
      document.getElementById('dualBtns').style.display = 'flex';
      if (owner) {
        // 房主：主按钮邀请朋友，次按钮看谁来过
        inviteBtn.textContent = '邀请朋友';
        inviteBtn.className = 'primary main-action';
        inviteBtn.style.order = '1';
        whoBtn.style.display = ''; whoBtn.style.order = '2';
        giveBtn.textContent = '我也挂个祝福';
        giveBtn.className = 'sub-action'; giveBtn.style.order = '3';
      } else {
        // 访客：主按钮留一句话
        giveBtn.textContent = '给 ' + (roomOwnerName || 'TA') + ' 挂个祝福';
        giveBtn.className = 'primary main-action';
        giveBtn.style.order = '1';
        inviteBtn.textContent = '我也要一座旋转木马';
        inviteBtn.className = 'sub-action'; inviteBtn.style.order = '2';
        whoBtn.style.display = 'none';
      }
    } else {
      title.innerHTML = '广场的旋转木马<br/>挂个<span class="gold">祝福</span>吧';
      cnt.textContent = '广场只留最新 10 句，全部锁住，零点一起打开';
      ms.textContent = milestoneText(roomCount);
      document.getElementById('dualBtns').style.display = 'flex';
      giveBtn.textContent = '留一句话';
      giveBtn.className = 'primary main-action'; giveBtn.style.order = '1';
      inviteBtn.textContent = '建我的旋转木马';
      inviteBtn.className = 'sub-action'; inviteBtn.style.order = '2';
      whoBtn.style.display = 'none';
    }
    renderNest(owner);
    if (viewMode !== 'room') closeNestRoom();
    else if (document.getElementById('nestRoom').classList.contains('open')) renderNestRoom();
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
      roomDoorCode ? '房门号 ' + roomDoorCode : '建好旋转木马就有房门号';
    nest.querySelectorAll('#nestStyles button').forEach(b => {
      b.classList.toggle('active', b.dataset.style === (roomNestStyle || 'warm'));
    });
  }
  (function makeSnow() {
    const layer = document.getElementById('snowLayer');
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const flakeCount = reduceMotion ? 0 : 42; // 轻量雪花，低端机不卡
    for (let i = 0; i < flakeCount; i++) {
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
    return '来我的旋转木马挂个祝福吧，零点前我只能看到你来过，写了什么零点才能看到。' +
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
  function posterHorse(g, x, y, s, color, saddle, flip) {
    g.save(); g.translate(x, y); g.scale(flip * s, s);
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = color; g.lineWidth = 17;
    [[-52, 34, -64, 84], [-28, 42, -20, 90], [38, 42, 32, 90], [58, 30, 74, 74]].forEach(function (leg) {
      g.beginPath(); g.moveTo(leg[0], leg[1]); g.lineTo(leg[2], leg[3]); g.stroke();
    });
    g.strokeStyle = '#8a5a3b'; g.lineWidth = 9;
    [[-72, 84], [-28, 90], [24, 90], [66, 74]].forEach(function (hoof) {
      g.beginPath(); g.moveTo(hoof[0], hoof[1]); g.lineTo(hoof[0] + 18, hoof[1]); g.stroke();
    });
    g.fillStyle = saddle;
    g.beginPath(); g.moveTo(-62, 8); g.quadraticCurveTo(-94, -12, -86, -44);
    g.quadraticCurveTo(-58, -24, -44, 2); g.closePath(); g.fill();
    g.fillStyle = color; g.strokeStyle = '#ffffff'; g.lineWidth = 5;
    g.beginPath(); g.ellipse(0, 8, 72, 42, 0, 0, Math.PI * 2); g.fill(); g.stroke();
    g.beginPath();
    g.moveTo(44, -10); g.quadraticCurveTo(64, -52, 94, -60);
    g.lineTo(116, -42); g.quadraticCurveTo(112, -18, 86, -14); g.lineTo(64, 10);
    g.closePath(); g.fill(); g.stroke();
    g.fillStyle = saddle;
    g.beginPath(); g.moveTo(56, -42); g.quadraticCurveTo(50, -72, 70, -82);
    g.lineTo(80, -56); g.quadraticCurveTo(68, -46, 70, -26); g.closePath(); g.fill();
    g.fillStyle = saddle; g.strokeStyle = '#ffffff'; g.lineWidth = 5;
    g.beginPath();
    g.moveTo(-34, -22); g.quadraticCurveTo(0, -42, 36, -22); g.lineTo(28, 16);
    g.quadraticCurveTo(0, 4, -26, 16); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#4a3520'; g.beginPath(); g.arc(92, -42, 6, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f9a8c9'; g.beginPath(); g.arc(104, -27, 8, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffd66b'; g.beginPath(); g.arc(0, -4, 12, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  function posterCarousel(g, cx, topY) {
    // 零点旋转木马：红白华盖+金星+彩灯+镜面中心柱+四匹木马+圆台雪地
    g.save(); g.translate(cx, topY);
    g.lineCap = 'round'; g.lineJoin = 'round';
    const glow = g.createRadialGradient(0, 360, 60, 0, 360, 520);
    glow.addColorStop(0, 'rgba(255,233,168,0.5)'); glow.addColorStop(1, 'rgba(255,233,168,0)');
    g.fillStyle = glow; g.beginPath(); g.arc(0, 360, 520, 0, Math.PI * 2); g.fill();
    // 中心柱镜面
    const colGrad = g.createLinearGradient(-64, 0, 64, 0);
    colGrad.addColorStop(0, '#f7c8d8'); colGrad.addColorStop(0.3, '#fff8ec');
    colGrad.addColorStop(0.55, '#bfe3f2'); colGrad.addColorStop(1, '#e8a7bf');
    g.fillStyle = colGrad; roundRectPath(g, -64, 250, 128, 430, 34); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = 6; roundRectPath(g, -64, 250, 128, 430, 34); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 7;
    [-32, 0, 32].forEach(function (x) { g.beginPath(); g.moveTo(x, 262); g.lineTo(x, 668); g.stroke(); });
    g.fillStyle = '#fff8ec'; g.beginPath(); g.arc(0, 382, 42, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#f5a623'; g.lineWidth = 7; g.beginPath(); g.arc(0, 382, 42, 0, Math.PI * 2); g.stroke();
    // 木马杆
    g.strokeStyle = '#f6c453'; g.lineWidth = 12;
    [-300, -150, 150, 300].forEach(function (x) {
      g.beginPath(); g.moveTo(x, 252); g.lineTo(x, 664); g.stroke();
    });
    posterHorse(g, -300, 512, 1.05, '#f9a8c9', '#7cc4e8', 1);
    posterHorse(g, -150, 556, 0.92, '#8ecae6', '#f49ac1', 1);
    posterHorse(g, 150, 556, 0.92, '#ffd66b', '#e85d75', -1);
    posterHorse(g, 300, 512, 1.05, '#a7e8bd', '#f5a623', -1);
    // 底座圆台 + 雪地
    g.fillStyle = '#eef4fb'; g.beginPath(); g.ellipse(0, 724, 470, 52, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#e85d75'; g.beginPath(); g.ellipse(0, 696, 392, 58, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff3d9'; g.beginPath(); g.ellipse(0, 680, 392, 58, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#e85d75'; g.lineWidth = 10;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const x = -392 + i * 98;
      g.moveTo(x, 680); g.quadraticCurveTo(x + 49, 712, x + 98, 680);
    }
    g.stroke();
    // 华盖红白条纹
    g.save();
    g.beginPath();
    g.moveTo(-430, 236); g.quadraticCurveTo(0, 92, 430, 236);
    g.lineTo(386, 282); g.quadraticCurveTo(0, 186, -386, 282);
    g.closePath(); g.clip();
    for (let i = 0; i < 12; i++) {
      const x1 = -430 + i * 71.7, x2 = x1 + 71.7;
      g.fillStyle = i % 2 ? '#fff3d9' : '#e85d75';
      g.beginPath();
      g.moveTo(0, 76); g.lineTo(x1, 252); g.quadraticCurveTo((x1 + x2) / 2, 282, x2, 252);
      g.closePath(); g.fill();
    }
    g.restore();
    g.strokeStyle = '#ffffff'; g.lineWidth = 7;
    g.beginPath();
    g.moveTo(-430, 236); g.quadraticCurveTo(0, 92, 430, 236);
    g.lineTo(386, 282); g.quadraticCurveTo(0, 186, -386, 282);
    g.closePath(); g.stroke();
    // 华盖边缘扇贝 + 彩灯串
    const bulbCols = ['#ffd66b', '#f49ac1', '#8ecae6', '#b5e48c'];
    for (let i = 0; i < 15; i++) {
      const t = i / 14, x = -386 + t * 772;
      const y = 282 - Math.sin(t * Math.PI) * 34;
      g.fillStyle = i % 2 ? '#e85d75' : '#fff3d9';
      g.beginPath(); g.arc(x, y, 28, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.stroke();
      g.fillStyle = bulbCols[i % 4];
      g.beginPath(); g.arc(x, y + 8, 11, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.stroke();
    }
    // 金色尖顶星
    g.strokeStyle = '#f6c453'; g.lineWidth = 10;
    g.beginPath(); g.moveTo(0, 82); g.lineTo(0, 34); g.stroke();
    g.fillStyle = '#ffd66b'; g.strokeStyle = '#ffffff'; g.lineWidth = 5;
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + Math.PI * i / 5;
      const r = i % 2 ? 24 : 54;
      const px = Math.cos(a) * r, py = 6 + Math.sin(a) * r;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath(); g.fill(); g.stroke();
    g.restore();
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
  function posterHouse(g, cx, baseY, scale) {
    // 跨年小窝：雪地小屋，屋顶积雪、暖窗、烟囱冒烟、门牌
    g.save(); g.translate(cx, baseY); g.scale(scale || 1, scale || 1);
    // 雪地
    g.fillStyle = '#e8eef7';
    g.beginPath(); g.ellipse(0, 6, 430, 64, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f6f9fd';
    g.beginPath(); g.ellipse(-60, -6, 330, 48, 0, 0, Math.PI * 2); g.fill();
    // 雪地脚印
    g.fillStyle = 'rgba(120,150,190,0.5)';
    [[-52, 22, -0.3], [-16, 36, 0.25], [22, 24, -0.25], [58, 38, 0.3]].forEach(function (fp) {
      g.save(); g.translate(fp[0], fp[1]); g.rotate(fp[2]);
      g.beginPath(); g.ellipse(0, 0, 17, 8, 0, 0, Math.PI * 2); g.fill(); g.restore();
    });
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
    // 留言挂饰小图标（萌系简笔）：木马/信封/星星/雪花/灯笼/千纸鹤
    g.save(); g.translate(x, y); g.scale(s, s);
    g.lineCap = 'round'; g.lineJoin = 'round';
    if (kind === 0) { // 木马
      posterHorse(g, 0, 2, 0.52, color, '#f49ac1', 1);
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
      // 背景：深蓝夜空渐变
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#060d2e'); grad.addColorStop(0.45, '#12225c');
      grad.addColorStop(0.78, '#27407e'); grad.addColorStop(1, '#3d5a94');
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
      // 顶部胶囊条：头像字圆圈 + XX 的旋转木马
      g.font = 'bold 40px ' + sans;
      const capText = owner + ' 的旋转木马';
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
      g.fillText('来给我的旋转木马', w / 2, 300);
      const seg = [['挂个', '#fdf6e3', 118], ['祝福', '#fbbf24', 150], ['吧', '#fdf6e3', 118]];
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
      // 远山雪影（与页面夜空装饰层一致）
      g.fillStyle = 'rgba(22,38,79,0.8)';
      g.beginPath();
      g.moveTo(0, 1470); g.lineTo(180, 1340); g.lineTo(340, 1440); g.lineTo(520, 1320);
      g.lineTo(700, 1446); g.lineTo(880, 1352); g.lineTo(1080, 1458); g.lineTo(1080, 1620); g.lineTo(0, 1620);
      g.closePath(); g.fill();
      g.fillStyle = 'rgba(223,234,248,0.85)';
      [[180, 1340], [520, 1320], [880, 1352]].forEach(function (pt) {
        g.beginPath();
        g.moveTo(pt[0] - 62, pt[1] + 52); g.lineTo(pt[0], pt[1]); g.lineTo(pt[0] + 62, pt[1] + 52);
        g.lineTo(pt[0] + 22, pt[1] + 38); g.lineTo(pt[0], pt[1] + 52); g.lineTo(pt[0] - 24, pt[1] + 36);
        g.closePath(); g.fill();
      });
      // 旋转木马大场景 + 两侧雪松灯笼 + 小窝在木马旁边
      posterPine(g, 56, 1560, 0.95, 1);
      posterPine(g, 1024, 1560, 0.95, -1);
      posterLantern(g, 132, 1160, 0.85);
      posterLantern(g, 948, 1160, 0.85);
      posterCarousel(g, 500, 604);
      posterHouse(g, 918, 1572, 0.42);
      // 留言挂饰：最多 8 个（图标+署名牌），空位虚线 +
      const shown = wishesCache.slice(0, 8);
      const slots = [
        [190, 806], [500, 742], [810, 806],
        [150, 1050], [380, 1110], [640, 1110], [880, 1050],
        [500, 1306]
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
          // 贴纸白圈（与页面挂饰一致）
          g.fillStyle = '#fdf3da';
          g.beginPath(); g.arc(pt[0], pt[1], 72, 0, Math.PI * 2); g.fill();
          g.strokeStyle = '#ffffff'; g.lineWidth = 7;
          g.beginPath(); g.arc(pt[0], pt[1], 72, 0, Math.PI * 2); g.stroke();
          g.strokeStyle = 'rgba(231,201,138,0.8)'; g.lineWidth = 3;
          g.beginPath(); g.arc(pt[0], pt[1], 79, 0, Math.PI * 2); g.stroke();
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
          g.fillText('给我挂个祝福', 186, cardY + 142);
          g.font = '24px monospace'; g.fillStyle = '#8a6d3b';
          g.fillText('go.lingdian2027.top', 186, cardY + 196);
        }
        g.textAlign = 'left';
        g.fillStyle = '#4a3520'; g.font = 'bold 56px ' + sans;
        g.fillText('长按识别，给我挂个祝福', 344, cardY + 104);
        g.fillStyle = '#8a6d3b'; g.font = '34px ' + sans;
        g.fillText('零点旋转木马 · 留言先保密，零点才能拆开', 344, cardY + 168);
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
    if (!currentRoom) { showToast('先建一座自己的旋转木马再邀请朋友'); return; }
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
      a.download = '零点旋转木马-' + (roomOwnerName || '邀请') + '.png';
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
    if (Array.isArray(d.nestFurniture)) roomNestFurniture = d.nestFurniture;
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
      '<button class="plain" id="createCloseBtn">先看看我的旋转木马</button></div>';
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

  // v3.9 旋转木马互动：点场景转一圈 + 音乐盒；留言庆祝转圈+彩灯闪
  let carouselSpinTimer = null;
  function spinCarousel(celebrate) {
    const scene = document.getElementById('carouselScene');
    if (!scene) return;
    scene.classList.remove('spinning');
    void scene.offsetWidth;
    scene.classList.add('spinning');
    if (celebrate) document.body.classList.add('carousel-celebrate');
    clearTimeout(carouselSpinTimer);
    carouselSpinTimer = setTimeout(() => {
      scene.classList.remove('spinning');
      document.body.classList.remove('carousel-celebrate');
    }, celebrate ? 2600 : 1300);
    buzz(celebrate ? [25, 40, 25, 40, 60] : 18);
    playMusicBoxPhrase(celebrate);
  }
  const MUSIC_BOX_MELODY = [1046.5, 1318.5, 1568, 1318.5, 1760, 1568, 1318.5, 1046.5,
    1174.7, 1396.9, 1568, 1396.9, 1318.5, 1046.5, 880, 1046.5];
  function playMusicBoxPhrase(celebrate) {
    if (!soundOn || !audioUnlocked) return;
    const notes = celebrate ? MUSIC_BOX_MELODY : MUSIC_BOX_MELODY.slice(0, 8);
    notes.forEach((freq, i) => playTone(freq, 0.34, i * 0.16, celebrate ? 0.045 : 0.035));
  }
  let musicBoxOn = false; // 背景音乐盒默认关，点声音按钮才开
  let musicBoxTimer = null;
  let musicBoxStep = 0;
  function startMusicBox() {
    stopMusicBox();
    if (!musicBoxOn || !soundOn) return;
    musicBoxTimer = setInterval(() => {
      if (!musicBoxOn || !soundOn || !audioUnlocked) return;
      playTone(MUSIC_BOX_MELODY[musicBoxStep % MUSIC_BOX_MELODY.length], 0.42, 0, 0.026);
      musicBoxStep++;
    }, 430);
  }
  function stopMusicBox() {
    if (musicBoxTimer) { clearInterval(musicBoxTimer); musicBoxTimer = null; }
  }
  function feedback(kind) {
    if (kind === 'celebrate') {
      buzz([30, 40, 60]);
      playTone(660, 0.18, 0, 0.06); playTone(880, 0.22, 0.12, 0.06); playTone(1320, 0.3, 0.24, 0.05);
    } else if (kind === 'carousel') {
      buzz(18);
    } else {
      buzz(10);
      playTone(880, 0.07, 0, 0.035);
    }
  }
  function syncSoundBtns() {
    const t = document.getElementById('soundToggleBtn');
    if (t) t.textContent = musicBoxOn ? '🎵 音乐盒开' : (soundOn ? '🔊 声音' : '🔇 静音');
    const b = document.getElementById('soundBtn');
    if (b) b.textContent = musicBoxOn ? '🎵' : (soundOn ? '🔊' : '🔇');
  }
  function toggleSound() {
    if (!musicBoxOn) {
      // 点声音：开按键音 + 背景音乐盒氛围音
      soundOn = true; musicBoxOn = true; audioUnlocked = true;
      lsSet('ny_sound', 'on');
      syncSoundBtns(); startMusicBox(); playMusicBoxPhrase(false);
      showToast('音乐盒开了');
    } else {
      musicBoxOn = false; soundOn = false;
      lsSet('ny_sound', 'off');
      stopMusicBox(); syncSoundBtns();
      showToast('静音了');
    }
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
  // 点旋转木马场景：加速转一圈 + 音乐盒音效 + 震动
  let lastTapCarousel = 0;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (!t || !t.closest || !t.closest('#carouselScene')) return;
    const nowMs = performance.now();
    if (nowMs - lastTapCarousel < 350) return;
    lastTapCarousel = nowMs;
    audioUnlocked = true;
    spinCarousel(false);
  });
  function celebrateCarousel(colorIdx) {
    // 留言挂上：木马转圈 + 彩灯闪 + 音乐盒
    spinCarousel(true);
  }

  let energy = 35;
  const energyFill = document.getElementById('energyFill');
  const energyPct = document.getElementById('energyPct');

  function addEnergy(delta) {
    energy += delta;
    if (energy >= 100) {
      energy = 20;
      showToast('🎠 旋转木马转起来啦');
      spinCarousel(true);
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
    spinCarousel(false);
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
      slot.querySelector('.slot-label').textContent = '转起来…';
      playMusicBoxPhrase(false);
    }, 280);

    setTimeout(() => {
      slot.classList.remove('loaded', 'igniting');
      slot.querySelector('.slot-label').textContent = \`槽位 \${((slotCursor - 1) % 2) + 1} 等一句话\`;
      const nx = 0.22 + Math.random() * 0.56;
      const ny = 0.18 + Math.random() * 0.26;
      spinCarousel(true); showBurstCaption(W / 2, H * 0.34, wish);
      addEnergy(8);
    }, 820);
  }

  const inspirations = [
    '新的一年，愿所有努力都有回响，所求皆如愿！',
    '把烦恼留在去年，带着风和自由奔向下一程。',
    '希望身边爱的人都健康平安，一起坐旋转木马。',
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
    const capsule = true; // 我的旋转木马和广场都全部锁住，零点打开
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
      celebrateCarousel(colorIdx);
      feedback('celebrate');
      setPendingPhoto('');
      document.getElementById('msgInput').value = '';
      updateMsgCount();
      document.getElementById('capsuleCheck').checked = true;
      document.body.classList.remove('keyboard-open', 'composer-open');
      renderProfile();
      if (currentRoom && !isCurrentUserOwner()) {
        modalBox.innerHTML = '<h3>🎠 挂好了</h3><p>你的话已经挂在 ' + escapeHtml(roomOwnerName || 'TA') +
          ' 的旋转木马上，零点 TA 才能看到。</p>' +
          '<div class="modal-actions"><button class="primary" id="mySkyBtn">我也要一座旋转木马</button>' +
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
        <button id="replyFwBtn">转一圈</button>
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
      spinCarousel(false);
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
    g.fillText(currentRoom ? (roomOwnerName || 'TA') + ' 的旋转木马' : '零点旋转木马 · 广场', w / 2, 1260);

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
        \${m12} <strong>12 个朋友</strong>：零点旋转木马转起来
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
        <p>广场是大家的，没有主人。建一座自己的旋转木马，就有主人码，换手机输码能找回。</p>
        <div class="modal-actions"><button class="primary" id="ownerCloseBtn">知道了</button></div>\`;
      modalBg.classList.add('open');
      modalBox.querySelector('#ownerCloseBtn').onclick = closeModal;
      return;
    }
    const code = storedOwnerCode();
    modalBox.innerHTML = \`
      <h3>主人码</h3>
      <p>
        \${roomOwnerName ? escapeHtml(roomOwnerName) + ' 的旋转木马<br/>' : ''}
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
    roomBadge.textContent = roomOwnerName ? roomOwnerName + ' 的旋转木马' : '我的旋转木马';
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
        showToast('先写你的名字，建我的旋转木马');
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
        ? '给 ' + (roomOwnerName || 'TA') + ' 挂个祝福' : '留一句话';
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

  // 串门：输朋友房门号直达对方旋转木马+小窝
  async function visitByDoor() {
    const input = document.getElementById('doorInput');
    const code = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) { showToast('房门号是 6 位，再核对一下'); return; }
    try {
      const d = await api('/api/door/' + encodeURIComponent(code));
      currentRoom = d.id; viewMode = 'room';
      roomDoorCode = d.doorCode || code;
      roomNestStyle = d.nestStyle || 'warm';
      if (Array.isArray(d.nestFurniture)) roomNestFurniture = d.nestFurniture;
      document.body.classList.remove('composer-open', 'who-open');
      safeReplaceState('?room=' + encodeURIComponent(d.id));
      input.value = '';
      await enterScope(true);
      showToast('到 ' + (d.owner || 'TA') + ' 的旋转木马了，挂个祝福吧');
    } catch (err) { showToast(err.message); }
  }
  document.getElementById('visitBtn').onclick = visitByDoor;
  document.getElementById('doorInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); visitByDoor(); }
  });

  // 小窝布置：房主一键换灯光风格
  document.querySelectorAll('#nestStyles button').forEach(btn => {
    btn.onclick = async () => {
      if (!currentRoom || !isCurrentUserOwner()) { showToast('只有旋转木马主人能布置小窝'); return; }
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


  // ===== v3.7 可进入的小窝房间：固定室内场景 + 家具布置（存服务器，访客看同一布置）=====
  const FURNITURE_CATALOG = [
    { type: 'sofa', name: '沙发', icon: '🛋️', phrase: '沙发软软的，坐下等零点' },
    { type: 'pillow', name: '抱枕', icon: '🧸', phrase: '抱枕抱起来暖乎乎' },
    { type: 'doll', name: '玩偶', icon: '🐻', phrase: '小熊陪你一起跨年' },
    { type: 'lamp', name: '台灯', icon: '🪔', phrase: '台灯亮着，心里也亮' },
    { type: 'bookshelf', name: '书架', icon: '📚', phrase: '书架上都是今年的故事' },
    { type: 'tree', name: '小松树', icon: '🎄', phrase: '小松树挂满了愿望' },
    { type: 'table', name: '茶几', icon: '🍵', phrase: '茶几上备好了热茶' },
    { type: 'catbed', name: '猫窝', icon: '🐱', phrase: '小猫睡得正香' },
    { type: 'curtain', name: '窗帘', icon: '🪟', phrase: '窗外彩灯正好看' },
    { type: 'chandelier', name: '吊灯', icon: '💡', phrase: '吊灯一亮，屋里就暖了' },
    { type: 'rug', name: '地毯', icon: '🧶', phrase: '地毯软软的，光脚也不冷' },
    { type: 'fireplace', name: '壁炉', icon: '🔥', phrase: '壁炉烧得旺旺的' }
  ];
  const FURNITURE_ORDER = ['rug', 'curtain', 'chandelier', 'bookshelf', 'tree', 'fireplace', 'lamp', 'sofa', 'pillow', 'doll', 'table', 'catbed'];
  const FURNITURE_COLORS = {
    sofa: [['#ef8f76', '#d96a4f'], ['#7aa8dd', '#5784bd'], ['#93c47d', '#71a35a'], ['#c4a3e0', '#a37fc9']],
    pillow: [['#f6c453', '#e0a83a'], ['#f49ac1', '#e077a8'], ['#7fd1c0', '#57b3a1'], ['#f28b82', '#d96a61']],
    doll: [['#c68b59', '#a9713f'], ['#e8b4b8', '#cf8f97'], ['#a8c3a0', '#87a37f'], ['#9db8dd', '#7c9ac4']],
    lamp: [['#f6c453', '#e0a83a'], ['#f49ac1', '#e077a8'], ['#8ecae6', '#64a8c9'], ['#b5e48c', '#93c96b']],
    bookshelf: [['#8a5a3b', '#6f452a'], ['#6b7f9e', '#526684'], ['#7d6b91', '#625273'], ['#5f7a61', '#495f4b']],
    tree: [['#2e7d52', '#f6c453'], ['#2b6cb0', '#f6c453'], ['#9b5de5', '#f15bb5'], ['#c98a2d', '#e2725b']],
    table: [['#a9713f', '#8a5a3b'], ['#7c9ac4', '#5f7fa8'], ['#c98a9b', '#ab7a84'], ['#87a37f', '#6b8563']],
    catbed: [['#f49ac1', '#e077a8'], ['#8ecae6', '#64a8c9'], ['#f6c453', '#e0a83a'], ['#b5e48c', '#93c96b']],
    curtain: [['#b84a5e', '#99384c'], ['#5b8dd9', '#3f6db3'], ['#7fb069', '#5d8a4c'], ['#e0a83a', '#c48f2a']],
    chandelier: [['#f6c453', '#e0a83a'], ['#f49ac1', '#e077a8'], ['#8ecae6', '#64a8c9'], ['#e8e3d9', '#c9c2b2']],
    rug: [['#b84a5e', '#f2d5a0'], ['#3f6db3', '#cfe3f7'], ['#5d8a4c', '#e3f0d8'], ['#9368bd', '#e6dcf5']],
    fireplace: [['#9c4a3c', '#7c382c'], ['#7d6b91', '#625273'], ['#6b7f9e', '#526684'], ['#8a5a3b', '#6f452a']]
  };
  let lampOn = true;
  function furnitureItem(type) {
    for (let i = 0; i < roomNestFurniture.length; i++) {
      if (roomNestFurniture[i].type === type) return roomNestFurniture[i];
    }
    return null;
  }
  function furnColors(type, color) {
    const arr = FURNITURE_COLORS[type] || FURNITURE_COLORS.sofa;
    return arr[((color || 0) % 4 + 4) % 4];
  }
  // v3.8 家具精绘：贴纸白描边 + 柔影 + 细节（固定槽位，viewBox 400x520）
  function stickerWrap(inner) {
    return '<g filter="url(#softShadow)">' + inner + '</g>';
  }
  function drawFurniture(type, color) {
    const c = furnColors(type, color);
    const main = c[0], dark = c[1];
    const W = 'stroke="#ffffff" stroke-width="3.4" stroke-linejoin="round"';
    if (type === 'rug') return stickerWrap(
      '<ellipse cx="200" cy="484" rx="156" ry="35" fill="' + main + '" ' + W + '/>' +
      '<ellipse cx="200" cy="484" rx="128" ry="27" fill="none" stroke="' + dark + '" stroke-width="4" stroke-dasharray="11 8"/>' +
      '<ellipse cx="200" cy="484" rx="92" ry="19" fill="none" stroke="rgba(255,255,255,0.75)" stroke-width="3.4"/>' +
      '<ellipse cx="200" cy="484" rx="52" ry="11" fill="' + dark + '" opacity="0.6"/>' +
      '<path d="M150 484 l7 -4 7 4 -7 4z M236 484 l7 -4 7 4 -7 4z M193 484 l7 -4 7 4 -7 4z" fill="#fff8ec"/>');
    if (type === 'curtain') return stickerWrap(
      '<rect x="122" y="30" width="156" height="10" rx="5" fill="#8a5a3b" ' + W + '/>' +
      '<circle cx="120" cy="35" r="8" fill="#f6c453" ' + W + '/><circle cx="280" cy="35" r="8" fill="#f6c453" ' + W + '/>' +
      '<path d="M128 40 q20 78 6 158 q14 8 34 2 q-12 -82 -6 -160z" fill="' + main + '" ' + W + '/>' +
      '<path d="M272 40 q-20 78 -6 158 q-14 8 -34 2 q12 -82 6 -160z" fill="' + main + '" ' + W + '/>' +
      '<path d="M142 50 q8 72 2 140 M156 50 q4 70 0 138 M258 50 q-8 72 -2 140 M244 50 q-4 70 0 138" stroke="' + dark + '" stroke-width="4" fill="none" stroke-linecap="round" opacity="0.75"/>' +
      '<path d="M132 150 q18 10 36 2 M268 150 q-18 10 -36 2" stroke="#f6c453" stroke-width="5" fill="none" stroke-linecap="round"/>' +
      '<circle cx="150" cy="156" r="5" fill="#f6c453"/><circle cx="250" cy="156" r="5" fill="#f6c453"/>');
    if (type === 'chandelier') return stickerWrap(
      '<line x1="200" y1="0" x2="200" y2="34" stroke="#8a5a3b" stroke-width="4"/>' +
      '<circle cx="200" cy="62" r="46" fill="url(#lampGlow)"/>' +
      '<path d="M158 66 q42 30 84 0 l-10 -26 q-32 16 -64 0z" fill="' + main + '" ' + W + '/>' +
      '<path d="M166 58 q34 20 68 0" stroke="rgba(255,255,255,0.7)" stroke-width="4" fill="none" stroke-linecap="round"/>' +
      '<circle cx="168" cy="50" r="8" fill="#fff3c4" ' + W + '/><circle cx="200" cy="40" r="9" fill="#fff3c4" ' + W + '/><circle cx="232" cy="50" r="8" fill="#fff3c4" ' + W + '/>' +
      '<path d="M176 84 q4 10 0 16 M200 90 q4 10 0 16 M224 84 q4 10 0 16" stroke="' + dark + '" stroke-width="3.4" fill="none" stroke-linecap="round"/>' +
      '<circle cx="176" cy="104" r="4" fill="' + main + '"/><circle cx="200" cy="110" r="4.6" fill="' + main + '"/><circle cx="224" cy="104" r="4" fill="' + main + '"/>');
    if (type === 'bookshelf') return stickerWrap(
      '<rect x="8" y="192" width="76" height="174" rx="10" fill="' + main + '" ' + W + '/>' +
      '<rect x="17" y="202" width="58" height="154" rx="6" fill="' + dark + '"/>' +
      '<rect x="17" y="250" width="58" height="7" fill="' + main + '"/><rect x="17" y="302" width="58" height="7" fill="' + main + '"/>' +
      '<rect x="21" y="218" width="10" height="32" rx="2" fill="#ef8f76"/><rect x="33" y="214" width="10" height="36" rx="2" fill="#f6c453"/><rect x="45" y="220" width="10" height="30" rx="2" fill="#7aa8dd"/><rect x="57" y="216" width="10" height="34" rx="2" fill="#93c47d"/>' +
      '<path d="M21 226 h10 M33 222 h10 M45 228 h10 M57 224 h10" stroke="rgba(255,255,255,0.8)" stroke-width="2.4"/>' +
      '<rect x="21" y="270" width="10" height="32" rx="2" fill="#c4a3e0"/><rect x="33" y="266" width="10" height="36" rx="2" fill="#f49ac1"/><rect x="45" y="272" width="10" height="30" rx="2" fill="#8ecae6"/>' +
      '<circle cx="64" cy="286" r="9" fill="#f6c453" ' + W + '/><circle cx="61" cy="284" r="1.8" fill="#5b3a29"/><circle cx="67" cy="284" r="1.8" fill="#5b3a29"/>' +
      '<rect x="24" y="328" width="22" height="16" rx="4" fill="#ef8f76" ' + W + '/>' +
      '<path d="M35 328 q-12 -18 -20 -20 M35 328 q-1 -20 6 -27 M35 328 q13 -16 22 -15" stroke="#71a35a" stroke-width="4.4" fill="none" stroke-linecap="round"/>' +
      '<circle cx="15" cy="306" r="5" fill="#93c47d"/><circle cx="41" cy="299" r="5" fill="#93c47d"/><circle cx="58" cy="311" r="5" fill="#93c47d"/>');
    if (type === 'tree') return stickerWrap(
      '<rect x="268" y="356" width="44" height="26" rx="7" fill="#b84a39" ' + W + '/>' +
      '<rect x="262" y="348" width="56" height="13" rx="6" fill="#d96a4f" ' + W + '/>' +
      '<path d="M290 150 L330 252 L250 252Z" fill="' + main + '" ' + W + '/>' +
      '<path d="M290 200 L340 314 L240 314Z" fill="' + main + '" ' + W + '/>' +
      '<path d="M290 252 L348 362 L232 362Z" fill="' + main + '" ' + W + '/>' +
      '<path d="M258 240 q32 16 64 0 M248 302 q42 20 84 0 M240 350 q50 22 100 0" stroke="rgba(255,255,255,0.85)" stroke-width="6" fill="none" stroke-linecap="round"/>' +
      '<path d="M290 128 l5.4 11 12 1.6 -8.8 8.4 2.2 12 -10.8 -5.8 -10.8 5.8 2.2 -12 -8.8 -8.4 12 -1.6z" fill="' + dark + '" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<circle cx="272" cy="230" r="7" fill="#f15bb5" ' + W + '/><circle cx="310" cy="244" r="7" fill="#f6c453" ' + W + '/>' +
      '<circle cx="262" cy="294" r="7" fill="#8ecae6" ' + W + '/><circle cx="320" cy="302" r="7" fill="#ef8f76" ' + W + '/>' +
      '<circle cx="290" cy="326" r="7" fill="' + dark + '" ' + W + '/><circle cx="266" cy="344" r="6" fill="#f49ac1" ' + W + '/><circle cx="316" cy="346" r="6" fill="#b5e48c" ' + W + '/>' +
      '<circle cx="290" cy="272" r="3" fill="#fff3c4"/><circle cx="276" cy="314" r="3" fill="#fff3c4"/><circle cx="306" cy="282" r="3" fill="#fff3c4"/>');
    if (type === 'fireplace') return stickerWrap(
      '<rect x="314" y="272" width="82" height="118" rx="10" fill="' + main + '" ' + W + '/>' +
      '<path d="M314 300 h82 M314 330 h82 M314 360 h82 M338 272 v28 M368 272 v28 M326 300 v30 M356 300 v30 M384 300 v30 M340 330 v30 M370 330 v30" stroke="' + dark + '" stroke-width="3" opacity="0.65"/>' +
      '<rect x="306" y="260" width="98" height="16" rx="8" fill="#8a5a3b" ' + W + '/>' +
      '<path d="M328 390 v-54 a27 27 0 0 1 54 0 v54z" fill="#2b1a12"/>' +
      '<ellipse cx="355" cy="366" rx="30" ry="26" fill="url(#lampGlow)"/>' +
      '<rect x="334" y="368" width="42" height="10" rx="5" fill="#8a5a3b" transform="rotate(-8 355 373)"/>' +
      '<rect x="334" y="375" width="42" height="10" rx="5" fill="#6f452a" transform="rotate(7 355 380)"/>' +
      '<path class="flame" d="M355 316 q18 27 9 49 q-4 11 -9 13 q-5 -2 -9 -13 q-9 -22 9 -49z" fill="#f59e0b"/>' +
      '<path class="flame" d="M355 338 q10 16 5 29 q-2 7 -5 8 q-3 -1 -5 -8 q-5 -13 5 -29z" fill="#fde68a"/>' +
      '<path d="M326 278 v18 q0 9 9 9 q9 0 9 -9 v-18z" fill="#ef8f76" ' + W + '/><path d="M366 278 v18 q0 9 9 9 q9 0 9 -9 v-18z" fill="#93c47d" ' + W + '/>' +
      '<path d="M326 286 h18 M366 286 h18" stroke="#ffffff" stroke-width="4"/>' +
      '<rect x="306" y="388" width="98" height="10" rx="5" fill="' + dark + '"/>');
    if (type === 'lamp') return stickerWrap(
      (lampOn ? '<circle cx="92" cy="316" r="52" fill="url(#lampGlow)"/>' : '') +
      '<line x1="92" y1="332" x2="92" y2="404" stroke="#5b4632" stroke-width="6.4" stroke-linecap="round"/>' +
      '<ellipse cx="92" cy="409" rx="22" ry="7" fill="#5b4632" ' + W + '/>' +
      '<path d="M66 336 L80 288 h24 l14 48z" fill="' + (lampOn ? main : dark) + '" ' + W + '/>' +
      '<path d="M74 322 h36 M79 306 h26" stroke="rgba(255,255,255,0.75)" stroke-width="3.6" stroke-linecap="round"/>' +
      '<circle cx="92" cy="330" r="7.6" fill="' + (lampOn ? '#fff3c4' : '#9aa3ad') + '"/>' +
      '<circle cx="84" cy="314" r="2" fill="#5b3a29"/><circle cx="100" cy="314" r="2" fill="#5b3a29"/>' +
      '<path d="M88 319 q4 3.4 8 0" stroke="#5b3a29" stroke-width="2" fill="none" stroke-linecap="round"/>');
    if (type === 'sofa') return stickerWrap(
      '<rect x="102" y="332" width="180" height="82" rx="26" fill="' + main + '" ' + W + '/>' +
      '<path d="M118 348 q22 10 44 2 M222 348 q22 10 44 2" stroke="' + dark + '" stroke-width="4.4" fill="none" stroke-linecap="round" opacity="0.7"/>' +
      '<line x1="192" y1="338" x2="192" y2="396" stroke="' + dark + '" stroke-width="5" stroke-linecap="round"/>' +
      '<circle cx="152" cy="366" r="4" fill="' + dark + '"/><circle cx="232" cy="366" r="4" fill="' + dark + '"/>' +
      '<rect x="118" y="390" width="70" height="38" rx="15" fill="' + dark + '" ' + W + '/>' +
      '<rect x="196" y="390" width="70" height="38" rx="15" fill="' + dark + '" ' + W + '/>' +
      '<path d="M126 402 q26 8 54 0 M204 402 q26 8 54 0" stroke="rgba(255,255,255,0.55)" stroke-width="3.6" fill="none" stroke-linecap="round"/>' +
      '<rect x="88" y="362" width="42" height="68" rx="19" fill="' + main + '" ' + W + '/>' +
      '<rect x="254" y="362" width="42" height="68" rx="19" fill="' + main + '" ' + W + '/>' +
      '<ellipse cx="109" cy="376" rx="13" ry="8" fill="rgba(255,255,255,0.4)"/><ellipse cx="275" cy="376" rx="13" ry="8" fill="rgba(255,255,255,0.4)"/>' +
      '<rect x="114" y="430" width="13" height="17" rx="4" fill="#5b4632"/><rect x="257" y="430" width="13" height="17" rx="4" fill="#5b4632"/>');
    if (type === 'pillow') return stickerWrap(
      '<g transform="rotate(-9 155 391)"><rect x="130" y="366" width="50" height="50" rx="16" fill="' + main + '" ' + W + '/>' +
      '<rect x="137" y="373" width="36" height="36" rx="11" fill="none" stroke="rgba(255,255,255,0.8)" stroke-width="2.6" stroke-dasharray="5 4"/>' +
      '<path d="M155 379 l4.4 9.4 10.2 1.2 -7.5 7 2 10 -9.1 -5 -9.1 5 2 -10 -7.5 -7 10.2 -1.2z" fill="#fff8ec"/></g>' +
      '<g transform="rotate(8 218 396)"><rect x="198" y="376" width="40" height="40" rx="13" fill="' + dark + '" ' + W + '/>' +
      '<circle cx="218" cy="396" r="7" fill="#fff8ec"/><circle cx="218" cy="387" r="4.4" fill="#f9a8c9"/><circle cx="209" cy="400" r="4.4" fill="#f9a8c9"/><circle cx="227" cy="400" r="4.4" fill="#f9a8c9"/></g>');
    if (type === 'doll') return stickerWrap(
      '<circle cx="226" cy="348" r="12.4" fill="' + main + '" ' + W + '/><circle cx="260" cy="348" r="12.4" fill="' + main + '" ' + W + '/>' +
      '<circle cx="226" cy="348" r="5.6" fill="#f9c6d3"/><circle cx="260" cy="348" r="5.6" fill="#f9c6d3"/>' +
      '<ellipse cx="243" cy="404" rx="22" ry="20" fill="' + main + '" ' + W + '/>' +
      '<ellipse cx="243" cy="406" rx="12" ry="11" fill="#fff3e0"/>' +
      '<ellipse cx="220" cy="420" rx="10" ry="7" fill="' + main + '" ' + W + '/><ellipse cx="266" cy="420" rx="10" ry="7" fill="' + main + '" ' + W + '/>' +
      '<circle cx="243" cy="368" r="24" fill="' + main + '" ' + W + '/>' +
      '<path d="M232 346 q11 -8 22 0" stroke="' + dark + '" stroke-width="3.4" fill="none" stroke-linecap="round"/>' +
      '<circle cx="234" cy="366" r="3.2" fill="#33241a"/><circle cx="252" cy="366" r="3.2" fill="#33241a"/>' +
      '<circle cx="235" cy="364.8" r="1.1" fill="#ffffff"/><circle cx="253" cy="364.8" r="1.1" fill="#ffffff"/>' +
      '<ellipse cx="243" cy="375" rx="7" ry="5.2" fill="#fff3e0"/><circle cx="243" cy="373" r="2.7" fill="#33241a"/>' +
      '<path d="M243 376 q0 4 -4.4 4.6 M243 376 q0 4 4.4 4.6" stroke="#33241a" stroke-width="1.9" fill="none" stroke-linecap="round"/>' +
      '<circle cx="226" cy="377" r="5" fill="#f49ac1" opacity="0.9"/><circle cx="260" cy="377" r="5" fill="#f49ac1" opacity="0.9"/>' +
      '<path d="M243 390 l-9 -6 v12z M243 390 l9 -6 v12z" fill="#e85d75"/><circle cx="243" cy="390" r="3.4" fill="#c94a62"/>');
    if (type === 'table') return stickerWrap(
      '<rect x="146" y="452" width="10" height="32" rx="4" fill="' + dark + '"/><rect x="228" y="452" width="10" height="32" rx="4" fill="' + dark + '"/>' +
      '<ellipse cx="192" cy="452" rx="62" ry="16" fill="' + main + '" ' + W + '/>' +
      '<ellipse cx="192" cy="448" rx="48" ry="11" fill="rgba(255,255,255,0.35)"/>' +
      '<ellipse cx="176" cy="446" rx="17" ry="4.6" fill="#fff8ec"/>' +
      '<rect x="164" y="424" width="25" height="18" rx="6" fill="#fff8ec" ' + W + '/>' +
      '<path d="M189 428 q14 2 0 11" stroke="#fff8ec" stroke-width="4.4" fill="none"/>' +
      '<path d="M168 428 h17" stroke="#c98a5a" stroke-width="4" stroke-linecap="round"/>' +
      '<path d="M171 416 q3.4 -7 0 -13 M181 416 q3.4 -7 0 -13" stroke="#cbd5e1" stroke-width="3" fill="none" stroke-linecap="round"/>' +
      '<circle cx="216" cy="436" r="10" fill="#e85d5d" ' + W + '/><path d="M216 427 q2 -8 9 -9" stroke="#71a35a" stroke-width="3.4" fill="none" stroke-linecap="round"/>' +
      '<ellipse cx="212" cy="432" rx="3" ry="4.6" fill="rgba(255,255,255,0.65)"/>');
    if (type === 'catbed') return stickerWrap(
      '<ellipse cx="322" cy="470" rx="50" ry="21" fill="' + main + '" ' + W + '/>' +
      '<ellipse cx="322" cy="461" rx="39" ry="16" fill="' + dark + '"/>' +
      '<ellipse cx="322" cy="458" rx="30" ry="12" fill="#fff3e0"/>' +
      '<ellipse cx="326" cy="456" rx="23" ry="11" fill="#f2e3d5"/>' +
      '<path d="M310 450 q8 -5 16 0 M314 458 q8 -4 16 0" stroke="#d9bfa4" stroke-width="3" fill="none" stroke-linecap="round"/>' +
      '<circle cx="303" cy="447" r="12" fill="#f2e3d5" ' + W + '/>' +
      '<path d="M295 440 l-3.4 -10 9.6 5.4 M311 438 l4.4 -9 5.4 10" fill="#f2e3d5" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<path d="M297 440 l-1.6 -5 5 2.8 M312 439 l2.4 -4.6 2.8 5.2" fill="#f9c6d3"/>' +
      '<path d="M298 448 q3 3 6 0 M308 448 q3 3 6 0" stroke="#8a6d55" stroke-width="2.1" fill="none" stroke-linecap="round"/>' +
      '<circle cx="307" cy="452" r="1.8" fill="#e88ca0"/>' +
      '<path d="M346 460 q17 -4 15 -18" stroke="#e8cdb2" stroke-width="7.4" fill="none" stroke-linecap="round"/>' +
      '<path d="M356 448 q4 1 6 4" stroke="#d9bfa4" stroke-width="3.4" fill="none" stroke-linecap="round"/>' +
      '<text x="282" y="428" font-size="15" fill="#b49b6b" font-weight="bold">z</text><text x="272" y="414" font-size="19" fill="#b49b6b" font-weight="bold">z</text>');
    return '';
  }
  function roomSceneSvg() {
    const lightMap = { warm: '#fbbf24', pink: '#f472b6', blue: '#38bdf8', green: '#34d399' };
    const glow = lightMap[roomNestStyle] || '#fbbf24';
    let out = '<defs>' +
      '<linearGradient id="wallGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6b5578"/><stop offset="0.6" stop-color="#59466e"/><stop offset="1" stop-color="#4a3a5e"/></linearGradient>' +
      '<linearGradient id="floorGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b07a4a"/><stop offset="1" stop-color="#8a5a34"/></linearGradient>' +
      '<radialGradient id="lampGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffe9a8" stop-opacity="0.9"/><stop offset="100%" stop-color="#ffe9a8" stop-opacity="0"/></radialGradient>' +
      '<filter id="softShadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="4" stdDeviation="3.4" flood-color="#2a1a2e" flood-opacity="0.35"/></filter>' +
      '<pattern id="wallDots" width="34" height="34" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="2.2" fill="rgba(255,240,214,0.16)"/><path d="M25 22 l1.8 3.8 3.8 1.8 -3.8 1.8 -1.8 3.8 -1.8 -3.8 -3.8 -1.8 3.8 -1.8z" fill="rgba(255,214,107,0.2)"/></pattern>' +
      '</defs>';
    // 墙面暖色渐变 + 墙纸小图案 + 木地板透视纹理（固定画面）
    out += '<rect x="0" y="0" width="400" height="356" fill="url(#wallGrad)"/>';
    out += '<rect x="0" y="0" width="400" height="356" fill="url(#wallDots)"/>';
    out += '<polygon points="0,356 400,356 400,520 0,520" fill="url(#floorGrad)"/>';
    out += '<path d="M0 384 H400 M0 416 H400 M0 452 H400 M0 492 H400" stroke="rgba(70,40,18,0.28)" stroke-width="3.4"/>';
    out += '<path d="M56 356 L18 520 M128 356 L108 520 M200 356 L200 520 M272 356 L292 520 M344 356 L382 520" stroke="rgba(70,40,18,0.2)" stroke-width="3.4"/>';
    out += '<path d="M20 400 q40 -6 80 0 M240 434 q50 -7 100 0 M60 472 q44 -6 88 0" stroke="rgba(255,220,170,0.25)" stroke-width="3" fill="none" stroke-linecap="round"/>';
    out += '<rect x="0" y="344" width="400" height="14" fill="#3c2f52"/><rect x="0" y="344" width="400" height="4" fill="rgba(255,240,214,0.35)"/>';
    // 圆拱窗：窗外旋转木马月亮雪山
    out += '<path d="M136 202 V96 a64 64 0 0 1 128 0 V202Z" fill="#f5e6c8"/>';
    out += '<path d="M145 196 V98 a55 55 0 0 1 110 0 V196Z" fill="#101c44"/>';
    out += '<circle cx="166" cy="84" r="2.6" fill="#fff"/><circle cx="196" cy="66" r="2.1" fill="#fff"/><circle cx="240" cy="90" r="2.6" fill="#fff"/><circle cx="222" cy="158" r="2.1" fill="#fff"/><circle cx="162" cy="150" r="2.1" fill="#fff"/><circle cx="186" cy="120" r="1.8" fill="#fff"/>';
    out += '<circle cx="234" cy="76" r="15" fill="#f8ecd0"/><circle cx="228" cy="71" r="12.6" fill="#101c44" opacity="0.32"/>';
    out += '<g class="win-fw" stroke="#f49ac1" stroke-width="3.2" stroke-linecap="round"><path d="M176 112 v-19 M176 112 l13 -13 M176 112 h19 M176 112 l13 13 M176 112 v19 M176 112 l-13 13 M176 112 h-19 M176 112 l-13 -13"/></g>';
    out += '<circle cx="176" cy="112" r="3.4" fill="#fff3c4"/>';
    out += '<g class="win-fw" stroke="#ffd66b" stroke-width="3" stroke-linecap="round"><path d="M226 140 v-15 M226 140 l11 -11 M226 140 h15 M226 140 l11 11 M226 140 v15 M226 140 l-11 11 M226 140 h-15 M226 140 l-11 -11"/></g>';
    out += '<path d="M145 182 q28 -18 55 -2 q27 -16 55 2 v14 h-110z" fill="#eef4fb"/>';
    out += '<line x1="200" y1="46" x2="200" y2="196" stroke="#f5e6c8" stroke-width="6.4"/>';
    out += '<line x1="145" y1="128" x2="255" y2="128" stroke="#f5e6c8" stroke-width="6.4"/>';
    out += '<path d="M136 202 V96 a64 64 0 0 1 128 0 V202" fill="none" stroke="#ffffff" stroke-width="3.4"/>';
    out += '<rect x="126" y="200" width="148" height="11" rx="5.5" fill="#fdf8ec"/>';
    out += '<circle cx="150" cy="200" r="6" fill="#ffffff"/><circle cx="200" cy="198" r="7" fill="#ffffff"/><circle cx="250" cy="200" r="6" fill="#ffffff"/>';
    // 墙上挂画
    out += '<rect x="24" y="50" width="80" height="100" rx="10" fill="#8a5a3b" stroke="#ffffff" stroke-width="3"/>';
    out += '<rect x="33" y="59" width="62" height="82" rx="5" fill="#16224f"/>';
    out += '<g stroke="#ffd66b" stroke-width="3.2" stroke-linecap="round"><path d="M64 92 v-15 M64 92 l11 -11 M64 92 h15 M64 92 l-11 -11 M64 92 h-15"/></g><circle cx="64" cy="92" r="3" fill="#fff3c4"/>';
    out += '<path d="M38 141 l17 -19 13 13 11 -10 13 16z" fill="#2e7d52"/><path d="M55 122 l6 7 -6 2 -5 -3z M79 125 l5 6 -5 2 -4 -3z" fill="#eef4fb"/>';
    out += '<circle cx="84" cy="74" r="6.4" fill="#f8ecd0"/><circle cx="42" cy="70" r="1.9" fill="#fff"/><circle cx="52" cy="108" r="1.9" fill="#fff"/>';
    // 时钟指向零点
    out += '<circle cx="334" cy="84" r="34" fill="#fff8ec" stroke="#8a5a3b" stroke-width="6.4"/>';
    out += '<circle cx="334" cy="84" r="27" fill="none" stroke="#f0dcae" stroke-width="2.4" stroke-dasharray="3 6"/>';
    out += '<circle cx="334" cy="58" r="3.4" fill="#e85d75"/><circle cx="360" cy="84" r="3" fill="#c9b896"/><circle cx="334" cy="110" r="3" fill="#c9b896"/><circle cx="308" cy="84" r="3" fill="#c9b896"/>';
    out += '<line x1="334" y1="84" x2="334" y2="60" stroke="#33241a" stroke-width="5.4" stroke-linecap="round"/><line x1="334" y1="84" x2="341" y2="65" stroke="#e85d75" stroke-width="4.2" stroke-linecap="round"/><circle cx="334" cy="84" r="4.4" fill="#33241a"/>';
    // 彩灯串发光 + 暖光氛围
    out += '<path d="M0 16 Q100 54 200 26 Q300 54 400 16" stroke="rgba(255,255,255,0.4)" stroke-width="2.2" fill="none"/>';
    const bulbCols = ['#ffd66b', '#f49ac1', '#8ecae6', '#b5e48c', '#ffd66b', '#f49ac1', '#8ecae6', '#b5e48c'];
    for (let i = 0; i < 8; i++) {
      const bx = 28 + i * 49, by = 30 + Math.sin(i * 1.4) * 9;
      out += '<circle cx="' + bx + '" cy="' + by + '" r="13" fill="' + bulbCols[i] + '" opacity="0.3"/>';
      out += '<circle cx="' + bx + '" cy="' + by + '" r="5.4" fill="' + bulbCols[i] + '" stroke="#ffffff" stroke-width="1.8"/>';
    }
    out += '<ellipse cx="200" cy="246" rx="196" ry="176" fill="' + glow + '" opacity="0.09"/>';
    // 家具（固定槽位，按层级顺序画）
    FURNITURE_ORDER.forEach(function (type) {
      const item = furnitureItem(type);
      if (item) out += '<g class="furniture" data-type="' + type + '">' + drawFurniture(type, item.color) + '</g>';
    });
    return out;
  }
  function renderNestRoom() {
    const owner = isCurrentUserOwner();
    document.getElementById('nestRoomTitle').textContent =
      owner ? '我的跨年小窝' : (roomOwnerName || 'TA') + ' 的跨年小窝';
    document.getElementById('nestRoomHint').textContent = owner
      ? '点布置小窝，给房间添家具'
      : '串门进来啦，点家具看看，零点一起拆留言';
    document.getElementById('roomScene').innerHTML = roomSceneSvg();
    document.getElementById('decorateBtn').style.display = owner ? '' : 'none';
    if (!owner) document.getElementById('furnitureBar').classList.remove('open');
    document.getElementById('roomGiveBtn').textContent = owner
      ? '我也挂个祝福' : '给 ' + (roomOwnerName || 'TA') + ' 挂个祝福';
    document.querySelectorAll('#furnitureGrid button').forEach(function (b) {
      b.classList.toggle('on', !!furnitureItem(b.dataset.type));
    });
    document.querySelectorAll('#roomScene .furniture').forEach(function (g) {
      g.addEventListener('click', function () { onFurnitureTap(g); });
    });
  }
  function openNestRoom() {
    if (viewMode !== 'room' || !currentRoom) { showToast('先建好旋转木马，就能进小窝了'); return; }
    document.getElementById('nestRoom').classList.add('open');
    renderNestRoom();
    feedback('tap');
  }
  function closeNestRoom() {
    const el = document.getElementById('nestRoom');
    if (el) el.classList.remove('open');
    const bar = document.getElementById('furnitureBar');
    if (bar) bar.classList.remove('open');
  }
  async function saveFurniture(next, okMsg) {
    const prev = roomNestFurniture;
    roomNestFurniture = next;
    renderNestRoom();
    try {
      const d = await api('/api/rooms/' + encodeURIComponent(currentRoom) + '/nest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-owner-code': storedOwnerCode() || '' },
        body: JSON.stringify({ furniture: next })
      });
      if (Array.isArray(d.nestFurniture)) roomNestFurniture = d.nestFurniture;
      renderNestRoom();
      if (okMsg) showToast(okMsg);
    } catch (err) {
      roomNestFurniture = prev;
      renderNestRoom();
      showToast(err.message || '没摆上，再试一次');
    }
  }
  function toggleFurniture(type) {
    if (!isCurrentUserOwner()) { showToast('只有旋转木马主人能布置小窝'); return; }
    const cat = FURNITURE_CATALOG.filter(function (x) { return x.type === type; })[0];
    let next;
    if (furnitureItem(type)) {
      next = roomNestFurniture.filter(function (x) { return x.type !== type; });
      saveFurniture(next, (cat ? cat.name : '家具') + '收起来了');
    } else {
      next = roomNestFurniture.concat([{ type: type, color: 0 }]);
      saveFurniture(next, (cat ? cat.name : '家具') + '摆好了');
      feedback('celebrate');
    }
  }
  function onFurnitureTap(g) {
    const type = g.dataset.type;
    const cat = FURNITURE_CATALOG.filter(function (x) { return x.type === type; })[0];
    const anim = (type === 'doll' || type === 'tree' || type === 'curtain') ? 'furn-sway' : 'furn-bounce';
    g.classList.remove('furn-bounce', 'furn-sway');
    void g.getBoundingClientRect();
    g.classList.add(anim);
    if (type === 'lamp') {
      lampOn = !lampOn;
      feedback('tap');
      showToast(lampOn ? '台灯亮了' : '台灯关了，看窗外旋转木马');
      renderNestRoom();
      return;
    }
    if (type === 'fireplace') { feedback('celebrate'); showToast(cat ? cat.phrase : ''); return; }
    feedback('tap');
    if (isCurrentUserOwner()) {
      // 房主点已摆家具循环换颜色，保存到服务器
      const next = roomNestFurniture.map(function (x) {
        return x.type === type ? { type: x.type, color: ((x.color || 0) + 1) % 4 } : x;
      });
      saveFurniture(next, (cat ? cat.name : '家具') + '换了个颜色');
    } else if (cat) {
      showToast(cat.phrase);
    }
  }
  // 家具栏：12 种家具一键摆上/收起
  (function buildFurnitureBar() {
    const grid = document.getElementById('furnitureGrid');
    FURNITURE_CATALOG.forEach(function (cat) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.type = cat.type;
      b.innerHTML = '<span class="fic">' + cat.icon + '</span>' + cat.name;
      b.onclick = function () { toggleFurniture(cat.type); };
      grid.appendChild(b);
    });
  })();
  document.getElementById('enterNestBtn').onclick = openNestRoom;
  document.getElementById('nestSvg').addEventListener('click', openNestRoom);
  document.getElementById('roomBackBtn').onclick = function () { closeNestRoom(); feedback('tap'); };
  document.getElementById('decorateBtn').onclick = function () {
    document.getElementById('furnitureBar').classList.toggle('open');
    feedback('tap');
  };
  document.getElementById('roomGiveBtn').onclick = function () {
    closeNestRoom();
    document.getElementById('giveBtn').click();
  };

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
      hero.textContent = diff <= 0 ? '🎠 零点到了，祝福都打开了'
        : '🔒 1月1日零点一起拆开 · 还有 ' + d + ' 天 ' + h + ':' + m + ':' + s;
    }
  }
  tickCountdown();
  setInterval(tickCountdown, 1000);

  if (currentRoom && storedOwnerCode()) lsSet('ny_last_room', currentRoom); // 只记自己的旋转木马，串门不覆盖
  window.__bootOk = true;
  var __bf = document.getElementById('bootFallback');
  if (__bf) __bf.style.display = 'none';
  renderProfile();
  enterScope(true);
  setInterval(async () => { await fetchWishes(); renderRoomBoard(); renderProfile(); }, 30000);
</script>
</body>
</html>`;
