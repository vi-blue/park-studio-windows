// 零点旋转木马 v4.2 · CSS 3D 真旋转（preserve-3d 转台匀速 rotateY，马车/长椅/茶杯座齐全，鬃毛统一浅蓝，画面做减法）
// v4.1：主图 /assets/carousel.webp 内嵌保留作海报场景与分享图
// v3.9：旋转木马主题：每屏一个主要动作，大按钮大字（Cloudflare Workers 单文件版）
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

const CAROUSEL_HERO_B64 =
  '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' +
  'tZdupzksQAAAAA==';
  'AAA=';
let carouselHeroBytes = null;
function carouselHeroResponse(request) {
  if (!carouselHeroBytes) {
    const bin = atob(CAROUSEL_HERO_B64);
    carouselHeroBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) carouselHeroBytes[i] = bin.charCodeAt(i);
  }
  return new Response(request.method === 'HEAD' ? null : carouselHeroBytes, {
    headers: {
      'content-type': 'image/webp',
      'content-length': String(carouselHeroBytes.length),
      'cache-control': 'public, max-age=31536000, immutable'
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/assets/carousel.webp' && (request.method === 'GET' || request.method === 'HEAD')) return carouselHeroResponse(request);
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
  <meta property="og:image" content="https://go.lingdian2027.top/assets/carousel.webp" />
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
    .carousel-light { animation: carouselLightTwinkle 1.15s ease-in-out infinite alternate; }
    @keyframes carouselLightTwinkle { from { opacity: 0.45; } to { opacity: 1; } }
    body.carousel-celebrate .carousel-light { animation: carouselLightFlash 0.32s ease-in-out infinite alternate; }
    @keyframes carouselLightFlash { from { opacity: 0.25; } to { opacity: 1; } }
    body.carousel-celebrate #carouselScene svg { filter: drop-shadow(0 0 26px rgba(255,214,107,0.75)); }
    @media (prefers-reduced-motion: reduce) {
      .carousel-light { animation: none !important; }
    }

    /* ===== v4.1 主视觉大图：夜空雪地粉色旋转木马（马更小更多） ===== */
    #carouselScene { top: 22.5vh; width: min(94vw, calc(55vh * 0.6667), 520px); height: auto;
      aspect-ratio: 2 / 3; background: #16264f; border-radius: 28px;
      box-shadow: 0 24px 48px rgba(3,8,30,0.55); }
    #ornamentLayer { position: absolute; inset: 0; z-index: 5; }
    #emptySky { top: 52vh; }
    @media (prefers-reduced-motion: reduce) {
      }

    /* ===== v4.2 CSS 3D 真旋转 + 简洁画面（做减法） ===== */
    #skyDecor { display: none; } /* 去掉远山雪松杂乱装饰，夜空只留干净渐变 */
    #carouselScene { top: 20.5vh; width: min(96vw, 560px); height: min(55vh, 500px);
      aspect-ratio: auto; background: transparent; border-radius: 0; box-shadow: none;
      overflow: visible; --orbit-r: clamp(118px, 33vw, 202px); }
    .scene-sky { position: absolute; inset: 0; pointer-events: none;
      background:
        radial-gradient(circle at 12% 14%, rgba(255,255,255,0.9) 0 1.6px, transparent 2.6px),
        radial-gradient(circle at 86% 10%, rgba(255,255,255,0.8) 0 1.4px, transparent 2.4px),
        radial-gradient(circle at 70% 26%, rgba(255,255,255,0.55) 0 1.2px, transparent 2.2px),
        radial-gradient(circle at 24% 32%, rgba(255,255,255,0.5) 0 1.2px, transparent 2.2px),
        radial-gradient(ellipse 62% 30% at 50% 88%, rgba(238,244,251,0.16), transparent 70%); }
    .scene-moon { position: absolute; left: 7%; top: 4%; width: 34px; height: 34px; border-radius: 50%;
      background: #eef3fc; box-shadow: 0 0 34px 10px rgba(207,224,255,0.35); pointer-events: none; }
    .scene-note { position: absolute; color: rgba(244,180,210,0.75); font-size: 20px; pointer-events: none; }
    .stage3d { position: absolute; inset: 0; perspective: 950px; perspective-origin: 50% 40%; }
    .rotor3d { position: absolute; left: 50%; top: 57%; width: 0; height: 0;
      transform-style: preserve-3d; animation: rotor3dSpin 36s linear infinite; will-change: transform; }
    @keyframes rotor3dSpin { from { transform: rotateY(0deg); } to { transform: rotateY(360deg); } }
    .ride-unit { position: absolute; left: 0; top: 0; width: 98px; height: 132px;
      margin: -66px 0 0 -49px; transform: rotateY(var(--a)) translateZ(var(--orbit-r));
      transform-style: preserve-3d; backface-visibility: visible; }
    .ride-unit.wide { width: 112px; margin-left: -56px; }
    .ride-bob { width: 100%; height: 100%; animation: rideBob 2.4s ease-in-out infinite alternate; }
    @keyframes rideBob { from { transform: translateY(-7px); } to { transform: translateY(8px); } }
    .ride-bob svg { width: 100%; height: 100%; overflow: visible;
      filter: drop-shadow(0 10px 14px rgba(3,8,30,0.4)); }
    .column-plane { position: absolute; left: 0; top: 0; width: 76px; height: 238px;
      margin: -202px 0 0 -38px; transform: rotateY(var(--a)); backface-visibility: visible; }
    .column-plane svg { width: 100%; height: 100%; overflow: visible; }
    .canopy3d { position: absolute; left: 50%; top: -2%; transform: translateX(-50%);
      width: min(86%, 470px); z-index: 3; pointer-events: none; }
    .canopy3d svg { width: 100%; display: block; overflow: visible;
      filter: drop-shadow(0 14px 22px rgba(3,8,30,0.45)); }
    .platform3d { position: absolute; left: 50%; top: 63.5%; transform: translateX(-50%);
      width: min(92%, 510px); z-index: 2; pointer-events: none; }
    .platform3d svg { width: 100%; display: block; overflow: visible; }
    #carouselScene.spinning .rotor3d, #carouselScene.spinning .canopy3d { animation-name: rotor3dSpin; }
    body.carousel-celebrate .canopy3d svg { filter: drop-shadow(0 0 26px rgba(255,214,107,0.8)); }
    #ornamentLayer { z-index: 6; }
    .ornament { opacity: 0.92; }
    #emptySky { top: auto; bottom: 24vh; }
    @media (prefers-reduced-motion: reduce) {
      .rotor3d, .ride-bob { animation: none !important; }
    }

    /* ===== v4.2 给朋友送祝福底部面板 ===== */
    #blessBackdrop { position: fixed; inset: 0; z-index: 40; background: rgba(3,8,30,0.55);
      opacity: 0; pointer-events: none; transition: opacity 0.25s ease; }
    #blessBackdrop.open { opacity: 1; pointer-events: auto; }
    #blessPanel { position: fixed; left: 50%; bottom: 0; z-index: 41; width: min(560px, 100vw);
      max-height: 88vh; overflow-y: auto; transform: translate(-50%, 105%);
      transition: transform 0.32s cubic-bezier(.3,.8,.3,1);
      background: linear-gradient(180deg, #fffdf6, var(--cream)); color: var(--ink);
      border-radius: 28px 28px 0 0; border: 2px solid #f0dcae; border-bottom: none;
      box-shadow: 0 -18px 48px rgba(3,8,30,0.5); padding: 14px 18px calc(18px + env(safe-area-inset-bottom)); }
    #blessPanel.open { transform: translate(-50%, 0); }
    .bless-grab { width: 44px; height: 5px; border-radius: 999px; background: #e7c98a; margin: 0 auto 12px; }
    .bless-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .bless-head h3 { font-size: 20px; margin: 0; }
    #blessClose { background: none; border: none; font-size: 20px; color: var(--ink-soft); padding: 4px 8px; }
    .remind-row { display: flex; align-items: center; justify-content: space-between; gap: 12px;
      margin: 12px 0 4px; padding: 12px 14px; background: #fffdf6; border: 1.5px solid #ecd9ac; border-radius: 16px; }
    .remind-row .remind-text { font-size: 15px; font-weight: 700; }
    .remind-row .remind-sub { font-size: 12px; color: var(--ink-soft); font-weight: 400; margin-top: 2px; }
    .switch { position: relative; width: 52px; height: 30px; flex: none; }
    .switch input { opacity: 0; width: 100%; height: 100%; position: absolute; margin: 0; cursor: pointer; }
    .switch .track { position: absolute; inset: 0; border-radius: 999px; background: #e5d9bd; transition: background 0.2s; pointer-events: none; }
    .switch .track::after { content: ''; position: absolute; left: 3px; top: 3px; width: 24px; height: 24px;
      border-radius: 50%; background: #ffffff; box-shadow: 0 2px 6px rgba(0,0,0,0.25); transition: transform 0.2s; }
    .switch input:checked + .track { background: #f472b6; }
    .switch input:checked + .track::after { transform: translateX(22px); }
    .bless-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 14px 0; }
    .bless-card { background: #fffdf6; border: 2px solid #ecd9ac; border-radius: 20px;
      padding: 16px 8px 13px; text-align: center; color: var(--ink); box-shadow: 0 5px 14px rgba(138,109,59,0.13); }
    .bless-card .bc-icon { font-size: 30px; display: block; margin-bottom: 7px; }
    .bless-card .bc-title { font-size: 15px; font-weight: 800; display: block; }
    .bless-card .bc-sub { font-size: 12px; color: var(--ink-soft); display: block; margin-top: 4px; line-height: 1.45; }
    .bless-visit { display: flex; gap: 8px; margin: 6px 0 4px; }
    #blessDoorInput { flex: 1; min-width: 0; text-align: center; font-size: 15px; letter-spacing: 2px;
      padding: 12px 8px; border-radius: 14px; border: 2px solid #ecd9ac; background: #ffffff; color: var(--ink); }
    #blessPasteBtn, #blessGoBtn { padding: 12px 16px; font-size: 15px; font-weight: 700; border-radius: 14px; }
    #blessPasteBtn { background: #fffdf6; border: 2px solid #ecd9ac; color: var(--ink-soft); }
    .bless-recent-title { font-size: 15px; font-weight: 800; margin: 16px 0 8px; }
    .recent-item { display: flex; align-items: center; justify-content: space-between; width: 100%;
      background: #fffdf6; border: 1.5px solid #ecd9ac; border-radius: 16px; padding: 12px 14px;
      margin-bottom: 8px; color: var(--ink); font-size: 15px; text-align: left; }
    .recent-item .recent-code { color: #b45309; font-weight: 800; letter-spacing: 2px; }
    .recent-empty { color: var(--ink-soft); font-size: 14px; padding: 6px 2px 2px; }
    #copyDoorCodeBtn { width: 100%; margin-top: 14px; padding: 15px; font-size: 16px; font-weight: 800;
      border-radius: 16px; background: #fff3d9; border: 2px dashed #e7c98a; color: #b45309; }

    /* ===== v4.2 参考图元素：倒计时胶囊/木牌/三步/双大按钮/荣耀墙 ===== */
    #heroCountdown { display: inline-block; margin-top: 10px; padding: 7px 18px; border-radius: 999px;
      background: rgba(10,22,56,0.55); border: 1.5px solid rgba(255,214,107,0.55);
      color: #f8fafc; font-size: 14px; font-weight: 600; backdrop-filter: blur(8px); }
    #heroCountdown b { color: #ffd66b; font-size: 17px; font-variant-numeric: tabular-nums; }
    #wishSign { position: absolute; right: 2%; bottom: 9%; z-index: 4; pointer-events: none;
      background: linear-gradient(180deg, #a9743f, #8a5a2e); color: #fff8ec;
      border: 2.5px solid #6d4423; border-radius: 10px; padding: 8px 12px;
      font-size: 13px; font-weight: 800; text-align: center; line-height: 1.35;
      box-shadow: 0 10px 20px rgba(3,8,30,0.45); transform: rotate(-3deg); }
    #wishSign b { color: #ffd66b; font-size: 18px; }
    #wishSign::before { content: ''; position: absolute; left: 50%; top: -14px; width: 6px; height: 14px;
      background: #6d4423; transform: translateX(-50%); border-radius: 3px; }
    .steps3 { display: flex; align-items: center; justify-content: center; gap: 7px;
      color: var(--ink-soft); font-size: 13px; font-weight: 700; padding: 2px 0 4px; }
    .steps3 .step-num { display: inline-grid; place-items: center; width: 19px; height: 19px;
      border-radius: 50%; background: #f472b6; color: #ffffff; font-size: 12px; margin-right: 4px; }
    .steps3 .step-arrow { color: #d8b978; }
    #dualBtns #giveBtn { background: #fffdf6; color: var(--ink); border: 2px solid #ecd9ac;
      box-shadow: 0 6px 16px rgba(138,109,59,0.16); }
    #dualBtns #inviteBtn { background: linear-gradient(180deg, #f87171, #dc2626); color: #ffffff;
      border: 2px solid #b91c1c; box-shadow: 0 8px 20px rgba(220,38,38,0.35); }
    #gloryBtn, #selfBtn { position: fixed; top: 54px; z-index: 12; padding: 7px 14px;
      border-radius: 999px; font-size: 13px; font-weight: 800;
      background: rgba(10,22,56,0.55); color: #fde68a; border: 1.5px solid rgba(255,214,107,0.55);
      backdrop-filter: blur(8px); }
    #gloryBtn { left: 12px; }
    #selfBtn { right: 12px; }
    .glory-item { display: flex; align-items: center; gap: 10px; padding: 9px 4px;
      border-bottom: 1px dashed #ecd9ac; font-size: 15px; }
    .glory-item .glory-rank { width: 26px; height: 26px; flex: none; display: grid; place-items: center;
      border-radius: 50%; background: #fff3d9; border: 1.5px solid #e7c98a; font-weight: 800; color: #b45309; }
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


  <div id="carouselScene" role="button" aria-label="零点旋转木马，点一下放音乐盒" title="点一下放音乐盒">
    <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="rideHorse" viewBox="-60 -78 120 156">
<line x1="0" y1="-78" x2="0" y2="62" stroke="#f6c453" stroke-width="5" stroke-linecap="round"/>
<path d="M-34 6 Q-54 -6 -50 -28 Q-32 -14 -26 4Z" fill="#a8d8f0" stroke="#2b2118" stroke-width="3.4" stroke-linejoin="round"/>
<path d="M-30 26 L-40 58 M-14 30 L-10 62 M24 30 L20 62 M38 22 L48 52" stroke="#2b2118" stroke-width="11" stroke-linecap="round"/>
<path d="M-30 26 L-40 58 M-14 30 L-10 62 M24 30 L20 62 M38 22 L48 52" stroke="#ffffff" stroke-width="6.5" stroke-linecap="round"/>
<ellipse cx="0" cy="8" rx="42" ry="25" fill="#ffffff" stroke="#2b2118" stroke-width="3.6"/>
<path d="M26 -6 Q38 -34 58 -40 L70 -28 Q68 -12 52 -9 L38 8Z" fill="#ffffff" stroke="#2b2118" stroke-width="3.6" stroke-linejoin="round"/>
<path d="M34 -28 Q26 -52 42 -60 L48 -40 Q40 -32 42 -16Z" fill="#a8d8f0" stroke="#2b2118" stroke-width="3.2" stroke-linejoin="round"/>
<path d="M30 -24 Q18 -40 26 -52 Q40 -42 38 -20Z" fill="#a8d8f0"/>
<path d="M-20 -13 Q0 -25 22 -13 L17 10 Q0 2 -16 10Z" fill="#f49ac1" stroke="#2b2118" stroke-width="3.4" stroke-linejoin="round"/>
<path d="M-12 -5 h26" stroke="#ffd66b" stroke-width="4" stroke-linecap="round"/>
<circle cx="56" cy="-28" r="3.6" fill="#2b2118"/><circle cx="64" cy="-17" r="5" fill="#f9a8c9"/>
<path d="M66 -13 q4 3.4 0 7" stroke="#2b2118" stroke-width="2.6" fill="none" stroke-linecap="round"/>
<circle cx="1" cy="-1" r="7" fill="#ffd66b" stroke="#2b2118" stroke-width="2.6"/>
</symbol>
<symbol id="rideCarriage" viewBox="-64 -78 128 156">
<line x1="0" y1="-78" x2="0" y2="-34" stroke="#f6c453" stroke-width="5" stroke-linecap="round"/>
<circle cx="0" cy="-38" r="7" fill="#ffd66b" stroke="#2b2118" stroke-width="3"/>
<path d="M-46 34 Q-50 -22 0 -30 Q50 -22 46 34 Q22 48 0 48 Q-22 48 -46 34Z" fill="#f6a83c" stroke="#2b2118" stroke-width="3.6" stroke-linejoin="round"/>
<path d="M-26 40 Q-30 -14 0 -28 M26 40 Q30 -14 0 -28 M0 46 V-29" stroke="#d97706" stroke-width="3" fill="none"/>
<rect x="-30" y="-16" width="60" height="34" rx="14" fill="#fff3d9" stroke="#2b2118" stroke-width="3.4"/>
<path d="M-30 -2 Q0 -14 30 -2" stroke="#f49ac1" stroke-width="6" fill="none" stroke-linecap="round"/>
<circle cx="-18" cy="2" r="3" fill="#2b2118"/><circle cx="18" cy="2" r="3" fill="#2b2118"/>
<path d="M-8 9 Q0 15 8 9" stroke="#2b2118" stroke-width="2.6" fill="none" stroke-linecap="round"/>
<circle cx="-27" cy="8" r="5" fill="#f9a8c9"/><circle cx="27" cy="8" r="5" fill="#f9a8c9"/>
<path d="M-52 48 Q0 62 52 48 L46 62 Q0 74 -46 62Z" fill="#f49ac1" stroke="#2b2118" stroke-width="3.4" stroke-linejoin="round"/>
<circle cx="-34" cy="66" r="11" fill="#fff8ec" stroke="#2b2118" stroke-width="3.4"/><circle cx="34" cy="66" r="11" fill="#fff8ec" stroke="#2b2118" stroke-width="3.4"/>
<circle cx="-34" cy="66" r="3.4" fill="#f6c453"/><circle cx="34" cy="66" r="3.4" fill="#f6c453"/>
</symbol>
<symbol id="rideBench" viewBox="-64 -78 128 156">
<line x1="-38" y1="-78" x2="-38" y2="40" stroke="#f6c453" stroke-width="5" stroke-linecap="round"/>
<line x1="38" y1="-78" x2="38" y2="40" stroke="#f6c453" stroke-width="5" stroke-linecap="round"/>
<path d="M-48 -18 Q0 -34 48 -18 L48 18 Q0 4 -48 18Z" fill="#8ecae6" stroke="#2b2118" stroke-width="3.6" stroke-linejoin="round"/>
<path d="M-48 -2 Q0 -16 48 -2 M-48 12 Q0 -2 48 12" stroke="#ffffff" stroke-width="3" fill="none" opacity="0.8"/>
<rect x="-54" y="16" width="108" height="22" rx="11" fill="#f49ac1" stroke="#2b2118" stroke-width="3.6"/>
<path d="M-54 27 Q-27 16 0 27 Q27 38 54 27" stroke="#ffffff" stroke-width="3" fill="none"/>
<circle cx="-38" cy="27" r="4" fill="#ffd66b"/><circle cx="0" cy="27" r="4" fill="#ffd66b"/><circle cx="38" cy="27" r="4" fill="#ffd66b"/>
<path d="M-46 44 h92 M-38 38 v14 M38 38 v14" stroke="#2b2118" stroke-width="5" stroke-linecap="round"/>
<path d="M-56 58 Q0 70 56 58" stroke="#f6c453" stroke-width="6" fill="none" stroke-linecap="round"/>
</symbol>
<symbol id="rideTeacup" viewBox="-60 -78 120 156">
<line x1="0" y1="-78" x2="0" y2="-20" stroke="#f6c453" stroke-width="5" stroke-linecap="round"/>
<circle cx="0" cy="-24" r="7" fill="#ffd66b" stroke="#2b2118" stroke-width="3"/>
<path d="M-42 -14 h84 Q40 38 0 42 Q-40 38 -42 -14Z" fill="#a7e8bd" stroke="#2b2118" stroke-width="3.6" stroke-linejoin="round"/>
<ellipse cx="0" cy="-14" rx="42" ry="10" fill="#fff8ec" stroke="#2b2118" stroke-width="3.4"/>
<path d="M42 -4 Q62 0 54 18 Q48 30 36 26" fill="none" stroke="#2b2118" stroke-width="7" stroke-linecap="round"/>
<path d="M42 -4 Q62 0 54 18 Q48 30 36 26" fill="none" stroke="#a7e8bd" stroke-width="3.4" stroke-linecap="round"/>
<path d="M-30 12 Q0 24 30 12" stroke="#ffffff" stroke-width="4" fill="none" stroke-linecap="round"/>
<circle cx="-13" cy="2" r="3" fill="#2b2118"/><circle cx="13" cy="2" r="3" fill="#2b2118"/>
<path d="M-6 10 Q0 15 6 10" stroke="#2b2118" stroke-width="2.6" fill="none" stroke-linecap="round"/>
<circle cx="-22" cy="9" r="5" fill="#f9a8c9"/><circle cx="22" cy="9" r="5" fill="#f9a8c9"/>
<ellipse cx="0" cy="54" rx="46" ry="10" fill="#fff8ec" stroke="#2b2118" stroke-width="3.4"/>
<ellipse cx="0" cy="54" rx="30" ry="6" fill="#f49ac1"/>
</symbol>
<symbol id="rideColumn" viewBox="-38 -119 76 238">
<rect x="-30" y="-112" width="60" height="224" rx="20" fill="#fff3d9" stroke="#2b2118" stroke-width="3.4"/>
<rect x="-30" y="-112" width="20" height="224" rx="10" fill="#f9c8d8"/>
<rect x="10" y="-112" width="20" height="224" rx="10" fill="#bfe3f2"/>
<path d="M0 -104 v208" stroke="#f6c453" stroke-width="4"/>
<circle cx="0" cy="-52" r="17" fill="#ffffff" stroke="#2b2118" stroke-width="3"/>
<path d="M0 -64 l3.8 8.4 9.2 1.1 -6.8 6.2 1.8 9 -8 -4.4 -8 4.4 1.8 -9 -6.8 -6.2 9.2 -1.1Z" fill="#ffd66b" stroke="#d97706" stroke-width="2" stroke-linejoin="round"/>
<circle cx="0" cy="6" r="13" fill="#ffffff" stroke="#2b2118" stroke-width="3"/>
<path d="M0 -3 C-8 -11 -15 -2 0 9 C15 -2 8 -11 0 -3Z" fill="#f472b6"/>
<circle cx="0" cy="58" r="13" fill="#ffffff" stroke="#2b2118" stroke-width="3"/>
<path d="M-8 58 h16 M0 50 v16 M-6 52 l12 12 M6 52 L-6 64" stroke="#7cc4e8" stroke-width="2.6" stroke-linecap="round"/>
</symbol>
    </defs></svg>
    <div class="scene-sky"></div>
    <div class="scene-moon"></div>
    <span class="scene-note" style="right:9%;top:7%">♪</span>
    <span class="scene-note" style="left:6%;top:34%;font-size:16px;color:rgba(168,216,240,0.7)">♫</span>
    <div class="stage3d">
      <div class="rotor3d" id="rotor3d">
        <div class="column-plane" style="--a:0deg"><svg aria-hidden="true"><use href="#rideColumn"/></svg></div>
        <div class="column-plane" style="--a:90deg"><svg aria-hidden="true"><use href="#rideColumn"/></svg></div>
      <div class="ride-unit" style="--a:0.0deg"><div class="ride-bob" style="animation-delay:0.0s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit" style="--a:32.7deg"><div class="ride-bob" style="animation-delay:-0.6s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit wide" style="--a:65.5deg"><div class="ride-bob" style="animation-delay:-1.2s"><svg aria-hidden="true"><use href="#rideCarriage"/></svg></div></div>
      <div class="ride-unit" style="--a:98.2deg"><div class="ride-bob" style="animation-delay:-1.8s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit" style="--a:130.9deg"><div class="ride-bob" style="animation-delay:0.0s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit wide" style="--a:163.6deg"><div class="ride-bob" style="animation-delay:-0.6s"><svg aria-hidden="true"><use href="#rideBench"/></svg></div></div>
      <div class="ride-unit" style="--a:196.4deg"><div class="ride-bob" style="animation-delay:-1.2s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit" style="--a:229.1deg"><div class="ride-bob" style="animation-delay:-1.8s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit wide" style="--a:261.8deg"><div class="ride-bob" style="animation-delay:0.0s"><svg aria-hidden="true"><use href="#rideCarriage"/></svg></div></div>
      <div class="ride-unit" style="--a:294.5deg"><div class="ride-bob" style="animation-delay:-0.6s"><svg aria-hidden="true"><use href="#rideHorse"/></svg></div></div>
      <div class="ride-unit" style="--a:327.3deg"><div class="ride-bob" style="animation-delay:-1.2s"><svg aria-hidden="true"><use href="#rideTeacup"/></svg></div></div>
      </div>
    </div>
    <div class="platform3d"><svg viewBox="0 0 510 110" aria-hidden="true">
      <ellipse cx="255" cy="86" rx="248" ry="22" fill="#eef4fb"/>
      <ellipse cx="255" cy="52" rx="228" ry="30" fill="#f49ac1" stroke="#2b2118" stroke-width="3.6"/>
      <ellipse cx="255" cy="40" rx="228" ry="30" fill="#fff3d9" stroke="#2b2118" stroke-width="3.6"/>
      <path d="M60 52 q24 16 48 0 q24 16 48 0 q24 16 48 0 q24 16 48 0 q24 16 48 0 q24 16 48 0 q24 16 48 0 q24 16 48 0" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round"/>
      <g fill="#ffd66b" stroke="#2b2118" stroke-width="2.6"><path d="M255 58 l-26 -12 q-4 14 4 22 q10 6 22 -2Z"/><path d="M255 58 l26 -12 q4 14 -4 22 q-10 6 -22 -2Z"/><circle cx="255" cy="60" r="7"/></g>
    </svg></div>
    <div class="canopy3d"><svg viewBox="0 0 490 210" aria-hidden="true">
      <path d="M245 18 L34 132 Q245 84 456 132Z" fill="#f472b6" stroke="#2b2118" stroke-width="3.8" stroke-linejoin="round"/>
      <path d="M245 18 L120 112 Q180 98 245 96Z M245 18 L370 112 Q310 98 245 96Z" fill="#fbcfe8"/>
      <path d="M245 18 L34 132 Q64 152 92 134 Q120 154 148 136 Q176 156 204 138 Q245 158 286 138 Q314 156 342 136 Q370 154 398 134 Q426 152 456 132 Q245 84 34 132Z" fill="#fff3d9" stroke="#2b2118" stroke-width="3.8" stroke-linejoin="round"/>
      <circle class="carousel-light" cx="52" cy="150" r="6" fill="#ffd66b" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.00s"/><circle class="carousel-light" cx="104" cy="164" r="6" fill="#f49ac1" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.14s"/><circle class="carousel-light" cx="160" cy="172" r="6" fill="#8ecae6" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.28s"/><circle class="carousel-light" cx="218" cy="176" r="6" fill="#b5e48c" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.42s"/><circle class="carousel-light" cx="276" cy="176" r="6" fill="#ffd66b" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.56s"/><circle class="carousel-light" cx="334" cy="172" r="6" fill="#f49ac1" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.70s"/><circle class="carousel-light" cx="388" cy="164" r="6" fill="#8ecae6" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.84s"/><circle class="carousel-light" cx="436" cy="150" r="6" fill="#ffd66b" stroke="#2b2118" stroke-width="2.4" style="animation-delay:0.98s"/>
      <g stroke="#2b2118" stroke-width="3.4" stroke-linejoin="round">
        <path d="M245 34 L196 8 Q178 30 196 50 Q220 58 245 44Z" fill="#f9a8c9"/>
        <path d="M245 34 L294 8 Q312 30 294 50 Q270 58 245 44Z" fill="#f9a8c9"/>
        <circle cx="245" cy="40" r="11" fill="#f472b6"/>
      </g>
      <path d="M245 -2 l5 11 12 1.4 -8.8 8.2 2.4 11.8 -10.6 -5.8 -10.6 5.8 2.4 -11.8 -8.8 -8.2 12 -1.4Z" fill="#ffd66b" stroke="#2b2118" stroke-width="2.6" stroke-linejoin="round" transform="translate(0 2)"/>
    </svg></div>
    <div id="wishSign">已收到<br/><b id="wishSignCount">0</b> 份祝福</div>
    <div id="ornamentLayer"></div>
  </div>
  <div id="skeleton"><div>正在打开旋转木马…</div><div class="sk-bar"></div><div class="sk-bar short"></div></div>
  <div id="netError"><div id="netErrorMsg">网络不太好，没打开。</div><button id="netRetryBtn">再试一次</button></div>
  <div id="snowLayer"></div>
  <div id="cityLights"></div>
  <div id="bigFwBadge">🎠 12 个朋友集齐了，零点旋转木马转起来</div>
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
      <button id="blessBtnHome" class="sub-action">给朋友送祝福</button>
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
    <div class="steps3"><span><span class="step-num">1</span>写下心愿</span><span class="step-arrow">›</span><span><span class="step-num">2</span>好友送祝福</span><span class="step-arrow">›</span><span><span class="step-num">3</span>零点拆开</span></div>
    <div class="dual-btns" id="dualBtns">
      <button id="giveBtn" class="primary main-action">给 TA 挂个祝福</button>
      <button id="inviteBtn" class="sub-action">邀请朋友</button>
      <button id="whoBtn" class="sub-action" style="display:none;">看谁来过</button>
      <button id="posterSmall">复制邀请链接</button>
      <button id="blessBtn" class="sub-action" style="order:4;">给朋友送祝福</button>
    </div>
  </div>


  <div id="blessBackdrop"></div>
  <div id="blessPanel" role="dialog" aria-label="给朋友送祝福">
    <div class="bless-grab"></div>
    <div class="bless-head"><h3>给朋友送祝福</h3><button type="button" id="blessClose" aria-label="关闭">✕</button></div>
    <div class="remind-row">
      <div><div class="remind-text">收到新祝福时提醒我</div>
      <div class="remind-sub">打开页面时检查，有新祝福就提醒你</div></div>
      <label class="switch"><input type="checkbox" id="remindToggle" /><span class="track"></span></label>
    </div>
    <div class="bless-cards">
      <button type="button" class="bless-card" id="blessFriendBtn"><span class="bc-icon">💌</span><span class="bc-title">写给好友</span><span class="bc-sub">写好发微信，一对一送</span></button>
      <button type="button" class="bless-card" id="blessGroupBtn"><span class="bc-icon">👨‍👩‍👧‍👦</span><span class="bc-title">发到微信群</span><span class="bc-sub">群友一起挂祝福</span></button>
      <button type="button" class="bless-card" id="blessCoBtn"><span class="bc-icon">🎠</span><span class="bc-title">共建旋转木马</span><span class="bc-sub">宿舍闺蜜一起建</span></button>
    </div>
    <div class="bless-visit">
      <input id="blessDoorInput" type="text" maxlength="12" placeholder="有木马号？输入去朋友的旋转木马" autocomplete="off" />
      <button type="button" id="blessPasteBtn">粘贴</button>
      <button type="button" id="blessGoBtn" class="primary">去看看</button>
    </div>
    <div class="bless-recent-title">最近逛过</div>
    <div id="recentList"></div>
    <button type="button" id="copyDoorCodeBtn">复制当前木马号</button>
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
  <button id="gloryBtn">🏆 荣耀墙</button>
  <button id="selfBtn">+ 写给自己</button>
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
      checkNewBlessings();
      recordRecentVisit();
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
  // 12 槽位绕场景边缘排布（百分比坐标），不遮挡旋转木马主体
  const CAROUSEL_ORNAMENT_SLOTS = [
    { x: 8, y: 12 }, { x: 30, y: 5 }, { x: 70, y: 5 }, { x: 92, y: 12 },
    { x: 5, y: 42 }, { x: 95, y: 42 }, { x: 7, y: 72 }, { x: 93, y: 72 },
    { x: 18, y: 94 }, { x: 40, y: 97 }, { x: 60, y: 97 }, { x: 82, y: 94 }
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
      el.style.left = pos.x + '%'; el.style.top = pos.y + '%';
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
        inviteBtn.textContent = '邀请朋友送祝福';
        inviteBtn.className = 'primary main-action';
        inviteBtn.style.order = '1';
        whoBtn.style.display = ''; whoBtn.style.order = '2';
        giveBtn.textContent = '写下新年心愿';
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
      giveBtn.textContent = '写下新年心愿';
      giveBtn.className = 'primary main-action'; giveBtn.style.order = '1';
      inviteBtn.textContent = '建我的旋转木马';
      inviteBtn.className = 'sub-action'; inviteBtn.style.order = '2';
      whoBtn.style.display = 'none';
    }
    document.getElementById('wishSignCount').textContent = viewMode === 'room' ? roomCount : 0;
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
    return new Promise(async (resolve) => {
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
      // 中间场景：优先用主图（同源 /assets/carousel.webp），加载失败降级原手绘
      const heroImg = await new Promise((done) => {
        const im = new Image();
        const timer = setTimeout(() => done(null), 4000);
        im.onload = () => { clearTimeout(timer); done(im); };
        im.onerror = () => { clearTimeout(timer); done(null); };
        im.src = '/assets/carousel.webp';
      });
      if (heroImg) {
        const hx = 90, hy = 590, hw = 900, hh = 970;
        g.save();
        roundRectPath(g, hx, hy, hw, hh, 40); g.clip();
        // cover 裁切：源图 720x1080，按目标框比例取中间一段
        const srcH = Math.min(heroImg.naturalHeight, heroImg.naturalWidth * hh / hw);
        const srcY = (heroImg.naturalHeight - srcH) / 2;
        g.drawImage(heroImg, 0, srcY, heroImg.naturalWidth, srcH, hx, hy, hw, hh);
        g.restore();
        g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 6;
        roundRectPath(g, hx, hy, hw, hh, 40); g.stroke();
        posterHouse(g, 918, 1572, 0.42);
      } else {
        // 降级：旋转木马大场景 + 两侧雪松灯笼 + 小窝在木马旁边
        posterPine(g, 56, 1560, 0.95, 1);
        posterPine(g, 1024, 1560, 0.95, -1);
        posterLantern(g, 132, 1160, 0.85);
        posterLantern(g, 948, 1160, 0.85);
        posterCarousel(g, 500, 604);
        posterHouse(g, 918, 1572, 0.42);
      }
      // 留言挂饰：最多 8 个（图标+署名牌），空位虚线 +
      const shown = wishesCache.slice(0, 8);
      const slots = [
        [220, 790], [540, 720], [860, 790],
        [190, 1040], [420, 1110], [660, 1110], [890, 1040],
        [540, 1330]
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

  // v4.2 旋转木马互动：转台 CSS 3D 缓慢匀速旋转不变速，点场景放音乐盒+彩灯闪；留言庆祝彩灯闪+音效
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
  // 点旋转木马场景：音乐盒音效 + 震动（旋转保持匀速，不加速）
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
    // 留言挂上：彩灯闪 + 音乐盒（旋转保持匀速）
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
      openBlessPanel(); // 邀请朋友送祝福面板（好友/微信群/共建，海报在群卡里）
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
  async function visitByCode(rawCode) {
    const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) { showToast('木马号是 6 位，再核对一下'); return false; }
    try {
      const d = await api('/api/door/' + encodeURIComponent(code));
      currentRoom = d.id; viewMode = 'room';
      roomDoorCode = d.doorCode || code;
      roomNestStyle = d.nestStyle || 'warm';
      if (Array.isArray(d.nestFurniture)) roomNestFurniture = d.nestFurniture;
      document.body.classList.remove('composer-open', 'who-open');
      safeReplaceState('?room=' + encodeURIComponent(d.id));
      await enterScope(true);
      showToast('到 ' + (d.owner || 'TA') + ' 的旋转木马了，挂个祝福吧');
      return true;
    } catch (err) { showToast(err.message); return false; }
  }
  async function visitByDoor() {
    const input = document.getElementById('doorInput');
    if (await visitByCode(input.value)) input.value = '';
  }
  document.getElementById('visitBtn').onclick = visitByDoor;
  document.getElementById('doorInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); visitByDoor(); }
  });

  // ===== v4.2 给朋友送祝福面板 =====
  function recentVisits() {
    try { const v = JSON.parse(lsGet('ny_recent_visits') || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  }
  function recordRecentVisit() {
    if (viewMode !== 'room' || !roomDoorCode || isCurrentUserOwner()) return;
    const list = recentVisits().filter(r => r && r.code !== roomDoorCode);
    list.unshift({ code: roomDoorCode, owner: roomOwnerName || 'TA' });
    lsSet('ny_recent_visits', JSON.stringify(list.slice(0, 8)));
  }
  function checkNewBlessings() {
    if (viewMode !== 'room' || !currentRoom || !isCurrentUserOwner()) return;
    const key = 'ny_seen_count_' + currentRoom;
    const seen = parseInt(lsGet(key) || '', 10);
    if (!isNaN(seen) && roomCount > seen && lsGet('ny_remind_blessing') === 'on') {
      showToast('🎠 有 ' + (roomCount - seen) + ' 个新祝福挂上来了，零点一起拆开');
      buzz([25, 40, 25]);
    }
    lsSet(key, String(roomCount));
  }
  function renderRecentList() {
    const box = document.getElementById('recentList');
    const list = recentVisits();
    if (!list.length) {
      box.innerHTML = '<div class="recent-empty">还没逛过朋友的旋转木马，输个木马号去看看。</div>';
      return;
    }
    box.innerHTML = '';
    list.forEach(r => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'recent-item';
      const left = document.createElement('span');
      left.textContent = '🎠 ' + (r.owner || 'TA') + ' 的旋转木马';
      const right = document.createElement('span');
      right.className = 'recent-code'; right.textContent = r.code;
      b.appendChild(left); b.appendChild(right);
      b.onclick = async () => { closeBlessPanel(); await visitByCode(r.code); };
      box.appendChild(b);
    });
  }
  function openBlessPanel() {
    document.getElementById('remindToggle').checked = lsGet('ny_remind_blessing') === 'on';
    document.getElementById('copyDoorCodeBtn').textContent =
      roomDoorCode ? '复制当前木马号 · ' + roomDoorCode : '先建一座旋转木马，就有木马号了';
    renderRecentList();
    document.getElementById('blessBackdrop').classList.add('open');
    document.getElementById('blessPanel').classList.add('open');
  }
  function closeBlessPanel() {
    document.getElementById('blessBackdrop').classList.remove('open');
    document.getElementById('blessPanel').classList.remove('open');
  }
  function needMyCarousel() {
    if (currentRoom && viewMode === 'room') return true;
    showToast('先建一座自己的旋转木马，再送祝福给朋友');
    return false;
  }
  document.getElementById('blessBtn').onclick = openBlessPanel;
  document.getElementById('blessBtnHome').onclick = openBlessPanel;
  document.getElementById('blessClose').onclick = closeBlessPanel;
  document.getElementById('blessBackdrop').onclick = closeBlessPanel;
  document.getElementById('remindToggle').onchange = (e) => {
    lsSet('ny_remind_blessing', e.target.checked ? 'on' : 'off');
    showToast(e.target.checked ? '开了：打开页面时有新祝福就提醒你' : '提醒关了');
  };
  document.getElementById('blessFriendBtn').onclick = () => {
    if (!needMyCarousel()) return;
    copyText(inviteText(), '写好了，粘贴发给好友吧');
  };
  document.getElementById('blessGroupBtn').onclick = async () => {
    if (!needMyCarousel()) return;
    const t = '🎠 跨年一起挂祝福！来我的旋转木马留一句话，零点前谁都看不到写了什么，1月1日零点一起拆开。' +
      (roomDoorCode ? '木马号 ' + roomDoorCode + '，输号也能串门。' : '') +
      '微信里点继续访问就能打开：' + roomLink();
    await copyText(t, '群文案复制好了，再发张海报更热闹');
    closeBlessPanel();
    openInvite();
  };
  document.getElementById('blessCoBtn').onclick = () => {
    if (!needMyCarousel()) return;
    const t = '🎠 我们一起共建一座跨年旋转木马吧！每个人来挂一句祝福，零点前互相看不到，1月1日零点一起拆开。' +
      (roomDoorCode ? '木马号 ' + roomDoorCode + '，输号就能进来。' : '') +
      '微信里点继续访问就能打开：' + roomLink();
    copyText(t, '共建邀请复制好了，发给宿舍闺蜜吧');
  };
  document.getElementById('blessPasteBtn').onclick = async () => {
    const input = document.getElementById('blessDoorInput');
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('no-clipboard');
      const t = await navigator.clipboard.readText();
      const m = String(t || '').toUpperCase().match(/[A-Z0-9]{6}/);
      if (m) { input.value = m[0]; showToast('粘贴好了，点去看看'); }
      else showToast('剪贴板里没找到 6 位木马号');
    } catch (e) { showToast('读不到剪贴板，长按输入框手动粘贴'); input.focus(); }
  };
  document.getElementById('blessGoBtn').onclick = async () => {
    const input = document.getElementById('blessDoorInput');
    if (await visitByCode(input.value)) { input.value = ''; closeBlessPanel(); }
  };
  document.getElementById('blessDoorInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('blessGoBtn').click(); }
  });
  document.getElementById('copyDoorCodeBtn').onclick = () => {
    if (!roomDoorCode) { showToast('先建一座旋转木马，就有木马号了'); return; }
    copyText(roomDoorCode, '木马号复制好了，发给朋友吧');
  };

  // 荣耀墙：已来朋友署名榜
  document.getElementById('gloryBtn').onclick = () => {
    const names = wishesCache.slice(0, 20);
    const list = names.length
      ? names.map((w, i) => '<div class="glory-item"><span class="glory-rank">' + (i + 1) + '</span><span>' +
          escapeHtml(w.author || '匿名好友') + (w.hasPhoto ? ' 📷' : '') + '</span></div>').join('')
      : '<p>还没有朋友来过，邀请第一个朋友来挂祝福吧。</p>';
    modalBox.innerHTML = '<h3>🏆 荣耀墙</h3>' +
      '<p>已经有 ' + roomCount + ' 个朋友来过。' + escapeHtml(milestoneText(roomCount)) + '</p>' + list +
      '<div class="modal-actions"><button class="primary" id="gloryInviteBtn">邀请朋友送祝福</button>' +
      '<button class="plain" id="gloryCloseBtn">关闭</button></div>';
    modalBg.classList.add('open');
    modalBox.querySelector('#gloryCloseBtn').onclick = closeModal;
    modalBox.querySelector('#gloryInviteBtn').onclick = () => { closeModal(); openBlessPanel(); };
  };
  // 写给自己：给自己留言封存，零点拆开
  document.getElementById('selfBtn').onclick = () => {
    if (!(viewMode === 'room' && isCurrentUserOwner())) {
      showToast('先建一座自己的旋转木马，再写给自己');
      return;
    }
    document.getElementById('composerTitle').textContent = '写给自己，零点拆开';
    const author = document.getElementById('authorInput');
    if (!author.value.trim()) author.value = roomOwnerName || '';
    document.body.classList.add('composer-open');
    setTimeout(() => document.getElementById('msgInput').focus(), 60);
  };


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
      hero.innerHTML = diff <= 0 ? '🎠 零点到了，祝福都打开了'
        : '距 2027 跨年 <b>' + d + '</b> 天 <b>' + h + '</b> 时 <b>' + m + '</b> 分 <b>' + s + '</b> 秒';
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
