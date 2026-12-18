// 零点烟花 v4 · 跨年留言（Cloudflare Workers 单文件版）
// 视觉：暖白纸面、衬线标题、砖红一色、等宽数字。留言是纸条，烟花只留细线放射图。
// 数据全部走服务器 KV：留言跨手机同步，封存留言零点前服务端不下发正文。API 与 v3 完全一致。
// 部署：粘贴本文件全部代码到 Cloudflare Worker，并绑定 KV，变量名必须是 MESSAGES。
// 可选环境变量 UNLOCK_AT（ISO 时间）仅供测试提前解锁，正式上线不要设置。

const DEFAULT_UNLOCK = '2026-12-31T16:00:00.000Z'; // 北京时间 2027-01-01 00:00
const SQUARE_ID = 'square';
const MAX_MESSAGES = 200;      // 私密房间上限
const MAX_SQUARE = 500;        // 广场上限
const TAGS = ['砖红', '墨色', '灰线', '米纸'];
const BLOCKED = ['刷单', '赌博', '博彩', '色情', '裸聊', '代开发票', '办证', '网贷', '兼职日结', '加我微信', '加微信赚钱', 'http://', 'https://', 'www.'];
const SQUARE_SEED = [
  { author: '星河', colorIdx: 0, tag: '砖红', text: '新的一年，愿望都落地。', likes: 9, capsule: false },
  { author: '晚风', colorIdx: 3, tag: '米纸', text: '身边的人都健康平安，就够了。', likes: 14, capsule: false },
  { author: '匿名好友', colorIdx: 1, tag: '墨色', text: '零点见。这句先封存。', likes: 5, capsule: true },
  { author: '远行客', colorIdx: 2, tag: '灰线', text: '遗憾留在去年。明年见。', likes: 7, capsule: false }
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
    from: m.from || m.author || '匿名好友',
    author: m.author || m.from || '匿名好友',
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
    if (!room) return json({ error: '这一页不存在，链接可能抄错了' }, 404);
    const messages = (await listMessages(env, room.id)).map(m => pubMessage(m, unlocked));
    const count = messages.length;
    const nextMilestone = [3, 7, 12].find(t => count < t) || null;
    return json({ id: room.id, owner: room.owner, square: !!room.square, created: room.created, unlocked, unlockAt: unlock, now, count, nextMilestone, remainingToMilestone: nextMilestone ? nextMilestone - count : 0, messages });
  }

  // POST /api/rooms/:id/messages  留言（私密房间一律封存到零点；广场尊重胶囊勾选）
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这一页不存在，链接可能抄错了' }, 404);
    if (!(await rateLimit(env, request, 'msg', 30))) return json({ error: '留言太频繁了，歇一会儿再来' }, 429);
    const body = await readJson(request);
    const author = clean(body.author != null ? body.author : body.from, 12) || '匿名好友';
    const text = clean(body.text, 200);
    const rawColor = body.colorIdx != null ? body.colorIdx : body.color;
    const colorIdx = Number.isInteger(rawColor) && rawColor >= 0 && rawColor <= 3 ? rawColor : 0;
    const tag = TAGS.includes(body.tag) ? body.tag : TAGS[colorIdx];
    const capsule = room.square ? body.capsule === true : true;
    if (!text) return json({ error: '先写一句话再封存' }, 400);
    if (hasBlocked(author) || hasBlocked(text)) return json({ error: '内容里有不能用的词，改一下再发' }, 400);
    const existing = await listMessages(env, parts[2]);
    if (existing.length >= (room.square ? MAX_SQUARE : MAX_MESSAGES)) return json({ error: '这一页已经收满了' }, 400);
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
    if (!room) return json({ error: '这一页不存在' }, 404);
    const body = await readJson(request);
    if (!(await ownerCodeOk(room, body.code))) return json({ ok: false, error: '主人码不对' }, 403);
    return json({ ok: true });
  }

  // DELETE /api/rooms/:id/messages/:mid  主人删留言（带主人码；广场无主人，不可删）
  if (request.method === 'DELETE' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const room = await getRoom(env, parts[2], now);
    if (!room) return json({ error: '这一页不存在' }, 404);
    const code = request.headers.get('x-owner-code') || '';
    if (!(await ownerCodeOk(room, code))) return json({ error: '只有这一页的主人能删留言' }, 403);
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
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>零点烟花 · 跨年留言</title>
<style>
  :root{
    --paper:#F9F8F6; --paper2:#F4F3EF; --ink:#1A1A1A; --ink2:#5C5A55;
    --line:#E5E5E5; --line2:#D8D5CE; --accent:#B84A39;
    --serif:"Songti SC","STSong","Noto Serif SC","SimSun",serif;
    --sans:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
    --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html{-webkit-text-size-adjust:100%}
  body{
    background:var(--paper);color:var(--ink);font-family:var(--sans);
    font-size:15px;line-height:1.7;
    background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)' opacity='0.035'/%3E%3C/svg%3E");
  }
  .wrap{max-width:880px;margin:0 auto;padding:0 20px 120px}
  a{color:var(--ink);text-decoration:none}
  button{font-family:inherit;cursor:pointer}
  .mono{font-family:var(--mono)}

  /* 页眉 */
  header{border-bottom:1px solid var(--ink);padding:18px 0 12px;display:flex;justify-content:space-between;align-items:baseline;gap:12px}
  .brand{font-family:var(--serif);font-size:19px;font-weight:700;letter-spacing:.14em}
  .brand small{display:block;font-family:var(--mono);font-size:10px;font-weight:400;letter-spacing:.22em;color:var(--ink2);margin-top:2px}
  .headnav{display:flex;gap:18px;font-size:13px;color:var(--ink2)}
  .headnav button{background:none;border:0;font-size:13px;color:var(--ink2);padding:2px 0;border-bottom:1px solid transparent}
  .headnav button.on{color:var(--ink);border-bottom-color:var(--accent)}
  .headnav button:hover{color:var(--accent)}

  /* 标题区：左对齐，非对称 */
  .masthead{display:grid;grid-template-columns:1fr auto;gap:24px;align-items:end;padding:44px 0 28px;border-bottom:1px solid var(--line)}
  .kicker{font-family:var(--mono);font-size:11px;letter-spacing:.24em;color:var(--accent);margin-bottom:14px}
  h1{font-family:var(--serif);font-size:44px;line-height:1.18;font-weight:700;letter-spacing:.01em}
  .lede{margin-top:16px;color:var(--ink2);max-width:34em;font-size:15px}
  .burst{width:104px;height:104px;flex:none}
  .burst line{stroke:var(--ink);stroke-width:1}
  .burst .r{stroke:var(--accent)}
  .burst circle{fill:var(--accent)}

  /* 倒计时与计数：等宽数字，细线分隔 */
  .figures{display:grid;grid-template-columns:1.4fr 1fr 1fr;border-bottom:1px solid var(--line)}
  .fig{padding:18px 18px 16px 0}
  .fig + .fig{border-left:1px solid var(--line);padding-left:18px}
  .fig .lab{font-family:var(--mono);font-size:10px;letter-spacing:.22em;color:var(--ink2)}
  .fig .num{font-family:var(--mono);font-size:27px;line-height:1.3;margin-top:4px;white-space:nowrap}
  .fig .sub{font-size:12px;color:var(--ink2)}

  /* 里程碑刻度 */
  .scale{padding:20px 0 6px}
  .scale .track{position:relative;height:1px;background:var(--line2);margin:26px 2px 10px}
  .scale .fill{position:absolute;left:0;top:0;height:1px;background:var(--accent);width:0}
  .scale .mark{position:absolute;top:-4px;width:1px;height:9px;background:var(--ink2)}
  .scale .mark span{position:absolute;top:-22px;left:50%;transform:translateX(-50%);font-family:var(--mono);font-size:11px;color:var(--ink2);white-space:nowrap}
  .scale .mark.hit{background:var(--accent)}
  .scale .mark.hit span{color:var(--accent)}
  .scale p{font-size:13px;color:var(--ink2)}

  /* 建页表单（首页） */
  .create{display:grid;grid-template-columns:1fr 1.2fr;gap:32px;padding:34px 0;border-bottom:1px solid var(--line)}
  .create h2,.section h2{font-family:var(--serif);font-size:24px;font-weight:700;line-height:1.3}
  .create p{color:var(--ink2);font-size:14px;margin-top:10px}
  label.lab{display:block;font-family:var(--mono);font-size:10px;letter-spacing:.22em;color:var(--ink2);margin:0 0 8px}
  input[type=text],textarea,select{
    width:100%;background:#fff;border:1px solid var(--line2);border-radius:2px;
    padding:12px 14px;font-size:15px;font-family:inherit;color:var(--ink);line-height:1.6;
  }
  input:focus,textarea:focus,select:focus{outline:none;border-color:var(--ink)}
  .btn{
    display:inline-block;background:var(--ink);color:var(--paper);border:1px solid var(--ink);
    border-radius:2px;padding:13px 26px;font-size:15px;line-height:1.2;
  }
  .btn:hover{background:var(--accent);border-color:var(--accent)}
  .btn.ghost{background:transparent;color:var(--ink)}
  .btn.ghost:hover{color:var(--accent);border-color:var(--accent);background:transparent}
  .btn:disabled{opacity:.45;cursor:default}
  .create .btn{margin-top:16px;width:100%}
  .altlink{margin-top:14px;font-size:13px;color:var(--ink2)}
  .altlink button{background:none;border:0;color:var(--ink);font-size:13px;border-bottom:1px solid var(--line2);padding:0 0 1px}
  .altlink button:hover{color:var(--accent);border-bottom-color:var(--accent)}

  /* 三步：编号列表，不用卡片 */
  .steps{padding:30px 0 8px;border-bottom:1px solid var(--line)}
  .step{display:grid;grid-template-columns:56px 180px 1fr;gap:16px;padding:14px 0;border-top:1px solid var(--line);align-items:baseline}
  .step:first-of-type{border-top:0}
  .step .no{font-family:var(--mono);font-size:13px;color:var(--accent)}
  .step .t{font-family:var(--serif);font-size:17px;font-weight:700}
  .step .d{color:var(--ink2);font-size:14px}

  /* 留言纸条 */
  .section{padding:34px 0 0}
  .section .head{display:flex;justify-content:space-between;align-items:baseline;gap:16px;border-bottom:1px solid var(--ink);padding-bottom:10px}
  .section .head .mono{font-size:11px;letter-spacing:.2em;color:var(--ink2)}
  .notes{display:grid;grid-template-columns:1fr 1fr;gap:0 28px;padding-top:8px}
  .note{
    text-align:left;background:transparent;border:0;border-bottom:1px solid var(--line);
    padding:18px 2px 16px;width:100%;color:var(--ink);position:relative;
  }
  .note:nth-child(even){transform:translateY(14px)}
  .note:hover .who{color:var(--accent)}
  .note .who{font-family:var(--serif);font-size:17px;font-weight:700;display:flex;align-items:baseline;gap:10px}
  .note .who .idx{font-family:var(--mono);font-size:10px;color:var(--ink2);font-weight:400;letter-spacing:.14em}
  .note .seal{
    display:inline-block;margin-top:8px;font-family:var(--mono);font-size:10px;letter-spacing:.18em;
    color:var(--accent);border:1px solid var(--accent);border-radius:2px;padding:2px 7px;
  }
  .note .body{margin-top:8px;font-size:15px;color:var(--ink);word-break:break-word}
  .note .meta{margin-top:10px;font-family:var(--mono);font-size:11px;color:var(--ink2);display:flex;gap:16px}
  .empty{padding:36px 0;color:var(--ink2);font-size:14px;border-bottom:1px solid var(--line)}
  .empty b{font-family:var(--serif);color:var(--ink);font-size:17px;display:block;margin-bottom:6px}

  /* 留言表单 */
  .formbox{border:1px solid var(--line2);border-radius:2px;background:var(--paper2);padding:24px;margin-top:26px}
  .formbox h3{font-family:var(--serif);font-size:20px;margin-bottom:4px}
  .formbox .hint{font-size:13px;color:var(--ink2);margin-bottom:18px}
  .frow{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
  .check{display:flex;gap:10px;align-items:flex-start;font-size:14px;color:var(--ink2);margin:4px 0 18px;cursor:pointer}
  .check input{margin-top:5px;accent-color:var(--accent)}
  .formbox .btn{width:100%}
  .inspire{background:none;border:0;font-size:13px;color:var(--ink2);border-bottom:1px solid var(--line2);padding:0 0 1px;margin-bottom:16px}
  .inspire:hover{color:var(--accent)}

  /* 页脚目录 */
  footer{margin-top:64px;border-top:1px solid var(--ink);padding-top:18px;display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:24px;font-size:13px;color:var(--ink2)}
  footer .fh{font-family:var(--mono);font-size:10px;letter-spacing:.22em;color:var(--ink);margin-bottom:10px}
  footer button{display:block;background:none;border:0;font-size:13px;color:var(--ink2);padding:2px 0;text-align:left}
  footer button:hover{color:var(--accent)}
  footer .fine{font-family:var(--mono);font-size:11px;line-height:1.9}

  /* 底部操作区 */
  .dock{
    position:fixed;left:0;right:0;bottom:0;background:var(--paper);
    border-top:1px solid var(--ink);padding:12px 20px calc(12px + env(safe-area-inset-bottom));
    display:none;gap:12px;z-index:30;
  }
  .dock.show{display:flex}
  .dock .btn{flex:1;text-align:center;padding:14px 10px}
  .dock .inner{max-width:880px;margin:0 auto;display:flex;gap:12px;width:100%}

  /* 弹窗 */
  .modalbg{position:fixed;inset:0;background:rgba(26,26,26,.45);display:none;z-index:50;padding:20px}
  .modalbg.open{display:flex;align-items:flex-end;justify-content:center}
  .modal{background:var(--paper);border:1px solid var(--ink);border-radius:2px;width:100%;max-width:520px;max-height:88vh;overflow:auto;padding:26px 24px}
  .modal .kicker{margin-bottom:8px}
  .modal h3{font-family:var(--serif);font-size:23px;line-height:1.35}
  .modal p{color:var(--ink2);font-size:14px;margin-top:10px}
  .modal .bigcode{font-family:var(--mono);font-size:30px;letter-spacing:.28em;color:var(--accent);margin:16px 0 4px}
  .modal .linkline{font-family:var(--mono);font-size:12px;word-break:break-all;background:var(--paper2);border:1px solid var(--line);border-radius:2px;padding:10px 12px;margin-top:14px}
  .modal .acts{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}
  .modal .acts .btn{padding:11px 18px;font-size:14px}
  .modal img.poster{width:100%;border:1px solid var(--line2);border-radius:2px;margin-top:16px;display:block}
  .modal input[type=text]{margin-top:14px}
  .toast{
    position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:60;
    background:var(--ink);color:var(--paper);font-size:13px;padding:10px 18px;border-radius:2px;
    opacity:0;pointer-events:none;transition:opacity .25s;max-width:88vw;text-align:center;
  }
  .toast.show{opacity:1}

  @media (max-width:640px){
    .wrap{padding:0 18px 116px}
    h1{font-size:34px}
    .masthead{grid-template-columns:1fr auto;gap:14px;padding:32px 0 22px}
    .burst{width:72px;height:72px}
    .figures{grid-template-columns:1.3fr 1fr}
    .fig:nth-child(3){display:none}
    .fig .num{font-size:21px}
    .create{grid-template-columns:1fr;gap:20px}
    .step{grid-template-columns:44px 1fr;grid-template-rows:auto auto}
    .step .d{grid-column:2}
    .notes{grid-template-columns:1fr}
    .note:nth-child(even){transform:none}
    .frow{grid-template-columns:1fr}
    footer{grid-template-columns:1fr 1fr}
    .modalbg{align-items:flex-end;padding:0}
    .modal{border-left:0;border-right:0;border-bottom:0;max-width:none}
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">零点烟花<small>NEW YEAR NOTES · 2027</small></div>
    <nav class="headnav">
      <button id="navHome" type="button">我的留言页</button>
      <button id="navSquare" type="button">广场</button>
      <button id="navOwner" type="button">主人码</button>
    </nav>
  </header>

  <section class="masthead">
    <div>
      <div class="kicker" id="kicker">跨年留言 · 零点打开</div>
      <h1 id="pageTitle">把话留到零点</h1>
      <p class="lede" id="lede">朋友写给你的话先封存。谁来过看得见，写了什么看不见。1 月 1 日 00:00，一起打开。</p>
    </div>
    <svg class="burst" viewBox="0 0 100 100" aria-hidden="true" id="burstSvg"></svg>
  </section>

  <section class="figures">
    <div class="fig">
      <div class="lab">距零点</div>
      <div class="num" id="countdown">-- 天 --:--:--</div>
      <div class="sub">2027 年 1 月 1 日 00:00 打开</div>
    </div>
    <div class="fig">
      <div class="lab">已收到</div>
      <div class="num"><span id="countNum">0</span> 条</div>
      <div class="sub" id="countSub">还没有人来</div>
    </div>
    <div class="fig">
      <div class="lab">状态</div>
      <div class="num" id="stateNum" style="font-size:20px;padding-top:5px">封存中</div>
      <div class="sub">正文由服务器保管</div>
    </div>
  </section>

  <section class="scale" id="scaleBox" style="display:none">
    <div class="track">
      <div class="fill" id="scaleFill"></div>
      <div class="mark" data-t="3" style="left:25%"><span>3 条</span></div>
      <div class="mark" data-t="7" style="left:58.3%"><span>7 条</span></div>
      <div class="mark" data-t="12" style="left:100%"><span>12 条</span></div>
    </div>
    <p id="scaleText"></p>
  </section>

  <section class="create" id="createBox">
    <div>
      <h2>建一页自己的</h2>
      <p>填名字，生成一页。链接发给朋友，他们留言，你零点读。不用注册。</p>
    </div>
    <form id="createForm">
      <label class="lab" for="ownerName">你的名字</label>
      <input type="text" id="ownerName" maxlength="12" placeholder="如：小明" autocomplete="off" />
      <button class="btn" type="submit" id="createBtn">建我的留言页</button>
      <div class="altlink">先看看别人怎么写，<button type="button" id="goSquare">去广场</button></div>
    </form>
  </section>

  <section class="steps" id="stepsBox">
    <div class="step"><span class="no">01</span><span class="t">建一页</span><span class="d">填名字，拿到专属链接和主人码。</span></div>
    <div class="step"><span class="no">02</span><span class="t">朋友留言</span><span class="d">署名挂在页面上，正文封存，谁也提前看不了。</span></div>
    <div class="step"><span class="no">03</span><span class="t">零点打开</span><span class="d">1 月 1 日 00:00，全部留言一起打开。</span></div>
  </section>

  <section class="section" id="notesSection">
    <div class="head">
      <h2 id="notesTitle">留言</h2>
      <span class="mono" id="notesMeta">—</span>
    </div>
    <div class="notes" id="notesList"></div>
    <div class="empty" id="notesEmpty" style="display:none">
      <b>还没有留言</b>
      把链接发出去。第一条到了，署名会出现在这里。
    </div>

    <div class="formbox" id="formBox">
      <h3 id="formTitle">留一句话</h3>
      <p class="hint" id="formHint">写完封存，零点打开。署名会显示，正文不会。</p>
      <form id="wishForm">
        <div class="frow">
          <div>
            <label class="lab" for="authorInput">署名</label>
            <input type="text" id="authorInput" maxlength="12" placeholder="不填就是匿名好友" autocomplete="off" />
          </div>
          <div>
            <label class="lab" for="colorSelect">纸条样式</label>
            <select id="colorSelect">
              <option value="0" data-tag="砖红">砖红印</option>
              <option value="1" data-tag="墨色">墨色</option>
              <option value="2" data-tag="灰线">灰线</option>
              <option value="3" data-tag="米纸">米纸</option>
            </select>
          </div>
        </div>
        <label class="lab" for="msgInput">正文 · 最多 200 字</label>
        <textarea id="msgInput" maxlength="200" rows="3" placeholder="写给对方的话"></textarea>
        <div style="height:12px"></div>
        <button class="inspire" type="button" id="inspireBtn">没想好，换一句参考</button>
        <label class="check" id="capsuleRow">
          <input type="checkbox" id="capsuleCheck" />
          <span id="capsuleText">封存到零点再打开。不勾选则立即公开。</span>
        </label>
        <button class="btn" type="submit" id="sendBtn">封存这句话</button>
      </form>
    </div>
  </section>

  <footer>
    <div>
      <div class="fh">零点烟花</div>
      <p>跨年留言。封存、计数、零点打开。</p>
      <p class="fine" style="margin-top:10px">LINGDIAN2027.TOP<br />2026 — 2027</p>
    </div>
    <div>
      <div class="fh">目录</div>
      <button type="button" id="footHome">我的留言页</button>
      <button type="button" id="footSquare">广场</button>
      <button type="button" id="footOwner">主人码</button>
      <button type="button" id="footInvite">邀请朋友</button>
    </div>
    <div>
      <div class="fh">说明</div>
      <p>封存的正文零点前不下发到任何手机。改系统时间也看不到。</p>
    </div>
  </footer>
</div>

<div class="dock" id="dock">
  <div class="inner">
    <button class="btn" type="button" id="dockWrite">留一句话</button>
    <button class="btn ghost" type="button" id="dockInvite">邀请朋友</button>
  </div>
</div>

<div class="modalbg" id="modalBg"><div class="modal" id="modalBox"></div></div>
<div class="toast" id="toast"></div>

<script>
  var APP_CONFIG = { unlockTimestamp: Date.parse('2026-12-31T16:00:00.000Z') };
  var params = new URLSearchParams(location.search);
  var currentRoom = params.get('room') ? params.get('room').trim() : null;
  var roomData = null;
  var wishesCache = [];

  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(m){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]; }); }
  function isSquare(){ return !currentRoom || currentRoom === 'square'; }
  function scopeId(){ return currentRoom || 'square'; }
  function storedOwnerCode(){ return currentRoom ? localStorage.getItem('ny_owner_code_' + currentRoom) : null; }
  function isOwner(){ return Boolean(currentRoom && currentRoom !== 'square' && storedOwnerCode()); }

  var toastTimer = null;
  function toast(msg){
    var el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ el.classList.remove('show'); }, 2600);
  }

  // 细线放射图：单色线条，几根砖红
  (function drawBurst(){
    var svg = $('burstSvg'), html = '';
    for (var i = 0; i < 28; i++){
      var a = (Math.PI * 2 * i) / 28;
      var r1 = 10 + (i % 3) * 4, r2 = 34 + ((i * 7) % 13);
      var x1 = 50 + Math.cos(a) * r1, y1 = 50 + Math.sin(a) * r1;
      var x2 = 50 + Math.cos(a) * r2, y2 = 50 + Math.sin(a) * r2;
      html += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' + (i % 7 === 0 ? ' class="r"' : '') + '/>';
    }
    html += '<circle cx="50" cy="50" r="2.4"/>';
    svg.innerHTML = html;
  })();

  function api(path, opts){
    return fetch(path, opts).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(data){
        if (!r.ok) throw new Error(data.error || '请求失败，稍后再试');
        return data;
      });
    });
  }

  function daysLeft(){ return Math.max(0, Math.ceil((APP_CONFIG.unlockTimestamp - Date.now()) / 86400000)); }
  function tick(){
    var diff = APP_CONFIG.unlockTimestamp - Date.now();
    if (diff <= 0){ $('countdown').textContent = '已打开'; $('stateNum').textContent = '已打开'; return; }
    var d = Math.floor(diff / 86400000);
    var h = String(Math.floor(diff % 86400000 / 3600000)).padStart(2, '0');
    var m = String(Math.floor(diff % 3600000 / 60000)).padStart(2, '0');
    var s = String(Math.floor(diff % 60000 / 1000)).padStart(2, '0');
    $('countdown').textContent = d + ' 天 ' + h + ':' + m + ':' + s;
  }
  tick(); setInterval(tick, 1000);

  function fmtDate(ts){
    var d = new Date(ts || Date.now());
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function render(){
    var square = isSquare();
    var owner = roomData ? roomData.owner : '';
    $('navSquare').className = square ? 'on' : '';
    $('navHome').className = square ? '' : 'on';

    if (square){
      $('kicker').textContent = '广场 · 公开留言';
      $('pageTitle').textContent = currentRoom === 'square' ? '跨年广场' : '把话留到零点';
      $('lede').textContent = currentRoom === 'square'
        ? '这里的话分两种。不封存的立即公开，封存的零点打开。想收自己的，建一页。'
        : '朋友写给你的话先封存。谁来过看得见，写了什么看不见。1 月 1 日 00:00，一起打开。';
      $('notesTitle').textContent = '广场留言';
      $('formTitle').textContent = '在广场留一句话';
      $('formHint').textContent = '不勾选封存，立即公开。勾选后，零点打开。';
      $('capsuleCheck').disabled = false;
      $('capsuleText').textContent = '封存到零点再打开。不勾选则立即公开。';
      $('sendBtn').textContent = '发到广场';
      $('dock').className = 'dock';
    } else {
      $('kicker').textContent = '跨年留言 · 第 ' + String(roomData && roomData.count || 0) + ' 条之前';
      $('pageTitle').textContent = (owner || '朋友') + ' 的跨年留言';
      $('lede').textContent = '写给 ' + (owner || 'TA') + ' 的话先封存。署名挂在这里，正文零点打开。';
      $('notesTitle').textContent = '已收到的留言';
      $('formTitle').textContent = '给 ' + (owner || 'TA') + ' 留一句话';
      $('formHint').textContent = '这一页的留言全部封存。' + (owner || 'TA') + ' 零点才能读。';
      $('capsuleCheck').checked = true;
      $('capsuleCheck').disabled = true;
      $('capsuleText').textContent = '这一页的留言一律封存到零点。';
      $('sendBtn').textContent = '封存这句话';
      $('dockWrite').textContent = '给 ' + (owner || 'TA') + ' 留一句话';
      $('dock').className = 'dock show';
    }

    $('createBox').style.display = currentRoom ? 'none' : '';
    $('stepsBox').style.display = currentRoom === 'square' ? 'none' : '';

    var count = roomData ? roomData.count : 0;
    $('countNum').textContent = count;
    $('countSub').textContent = count ? '署名在下方，正文封存中' : '还没有人来';
    $('notesMeta').textContent = count + ' 条 · ' + (roomData && roomData.unlocked ? '已打开' : '封存中');
    if (roomData && roomData.unlocked) $('stateNum').textContent = '已打开';

    // 里程碑刻度
    if (!square && roomData){
      $('scaleBox').style.display = '';
      var pct = Math.min(100, count / 12 * 100);
      $('scaleFill').style.width = pct + '%';
      var marks = document.querySelectorAll('.scale .mark');
      marks.forEach(function(mk){ mk.className = 'mark' + (count >= Number(mk.dataset.t) ? ' hit' : ''); });
      if (roomData.nextMilestone){
        $('scaleText').textContent = '再来 ' + roomData.remainingToMilestone + ' 条，到 ' + roomData.nextMilestone + ' 条。把链接再发一次。';
      } else {
        $('scaleText').textContent = '已过 12 条。零点打开时，这一页会很热闹。';
      }
    } else {
      $('scaleBox').style.display = 'none';
    }

    // 纸条列表
    var list = $('notesList');
    $('notesEmpty').style.display = wishesCache.length ? 'none' : '';
    list.innerHTML = wishesCache.map(function(w, i){
      var idx = String(wishesCache.length - i).padStart(2, '0');
      var body = w.locked
        ? '<span class="seal">封存 · 零点打开</span>'
        : '<div class="body">' + esc(w.text) + '</div>';
      return '<button type="button" class="note" data-id="' + esc(w.id) + '">' +
        '<span class="who"><span class="idx">NO.' + idx + '</span>' + esc(w.author || '匿名好友') + '</span>' +
        body +
        '<span class="meta"><span>' + esc(w.tag || '') + '</span><span>' + fmtDate(w.createdAt) + '</span><span>赞 ' + (w.likes || 0) + '</span></span>' +
      '</button>';
    }).join('');
    list.querySelectorAll('.note').forEach(function(el){
      el.addEventListener('click', function(){ openWish(el.dataset.id); });
    });
  }

  function fetchRoom(){
    return api('/api/rooms/' + encodeURIComponent(scopeId())).then(function(data){
      roomData = data;
      wishesCache = data.messages || [];
      render();
    }).catch(function(e){ toast(e.message); });
  }

  function go(room){
    currentRoom = room;
    history.replaceState(null, '', room ? '?room=' + encodeURIComponent(room) : location.pathname);
    window.scrollTo(0, 0);
    fetchRoom();
  }

  function roomLink(){ return location.origin + location.pathname + '?room=' + encodeURIComponent(currentRoom); }
  function copyText(t, msg){
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(t).then(function(){ toast(msg); }, function(){ toast('复制失败，手动长按链接复制'); });
    } else { toast('复制失败，手动长按链接复制'); }
  }

  // 弹窗
  function openModal(html){ $('modalBox').innerHTML = html; $('modalBg').classList.add('open'); }
  function closeModal(){ $('modalBg').classList.remove('open'); }
  $('modalBg').addEventListener('click', function(e){ if (e.target === $('modalBg')) closeModal(); });

  function openWish(id){
    var w = wishesCache.find(function(x){ return x.id === id; });
    if (!w) return;
    var canDelete = isOwner();
    openModal(
      '<div class="kicker">' + esc(w.tag || '') + ' · ' + fmtDate(w.createdAt) + '</div>' +
      '<h3>' + esc(w.author || '匿名好友') + ' 的留言</h3>' +
      (w.locked
        ? '<p>封存中。1 月 1 日 00:00 打开，现在谁也看不到正文。</p>'
        : '<p style="color:var(--ink);font-size:16px">' + esc(w.text) + '</p>') +
      '<div class="acts">' +
        '<button class="btn ghost" id="mLike">赞（' + (w.likes || 0) + '）</button>' +
        (w.locked ? '' : '<button class="btn ghost" id="mCard">存为图片</button>') +
        (canDelete ? '<button class="btn ghost" id="mDel" style="color:var(--accent);border-color:var(--accent)">删除</button>' : '') +
        '<button class="btn" id="mClose">关闭</button>' +
      '</div>'
    );
    $('mClose').onclick = closeModal;
    $('mLike').onclick = function(){
      api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages/' + encodeURIComponent(id) + '/like', { method: 'POST' })
        .then(function(){ return fetchRoom(); }).then(function(){ openWish(id); })
        .catch(function(e){ toast(e.message); });
    };
    var cardBtn = $('mCard');
    if (cardBtn) cardBtn.onclick = function(){ exportCard(w); };
    var delBtn = $('mDel');
    if (delBtn) delBtn.onclick = function(){
      api('/api/rooms/' + encodeURIComponent(currentRoom) + '/messages/' + encodeURIComponent(id), {
        method: 'DELETE', headers: { 'x-owner-code': storedOwnerCode() || '' }
      }).then(function(){ closeModal(); toast('已删除'); fetchRoom(); })
        .catch(function(e){ toast(e.message); });
    };
  }

  function openOwner(){
    if (isSquare()){
      openModal(
        '<div class="kicker">主人码</div><h3>广场没有主人</h3>' +
        '<p>广场的留言谁也不能删。建自己的留言页时，会生成一串主人码，用来删留言、换手机找回。</p>' +
        '<div class="acts"><button class="btn" id="mClose">知道了</button></div>'
      );
      $('mClose').onclick = closeModal;
      return;
    }
    var code = storedOwnerCode();
    openModal(
      '<div class="kicker">主人码</div><h3>' + (code ? '这台手机已认主' : '输入主人码认主') + '</h3>' +
      (code ? '<div class="bigcode">' + esc(code) + '</div><p>记在别处。换手机时输这串码，就能删留言。</p>' : '<p>建页时生成的那串 8 位码。输对后，这台手机可以删留言。</p>') +
      '<input type="text" id="recoverInput" maxlength="20" placeholder="输入主人码" autocomplete="off" />' +
      '<div class="acts">' +
        '<button class="btn" id="mRecover">认主</button>' +
        (code ? '<button class="btn ghost" id="mCopyCode">复制主人码</button>' : '') +
        '<button class="btn ghost" id="mClose">关闭</button>' +
      '</div>'
    );
    $('mClose').onclick = closeModal;
    if (code) $('mCopyCode').onclick = function(){ copyText(code, '主人码已复制'); };
    $('mRecover').onclick = function(){
      var val = $('recoverInput').value.trim().toUpperCase();
      if (!val) return;
      api('/api/rooms/' + encodeURIComponent(currentRoom) + '/owner/verify', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: val })
      }).then(function(){
        localStorage.setItem('ny_owner_code_' + currentRoom, val);
        closeModal(); toast('已认主，可以删留言了'); render();
      }).catch(function(e){ toast(e.message); });
    };
  }

  function drawPoster(){
    var w = 1080, h = 1440;
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d');
    var owner = roomData ? roomData.owner : '朋友';
    var count = roomData ? roomData.count : 0;
    g.fillStyle = '#F9F8F6'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#1A1A1A'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(90, 120); g.lineTo(w - 90, 120); g.stroke();
    g.fillStyle = '#B84A39'; g.font = '28px ui-monospace, monospace';
    g.fillText('NEW YEAR NOTES · 2027', 90, 190);
    g.fillStyle = '#1A1A1A'; g.font = 'bold 84px "Songti SC", "SimSun", serif';
    g.fillText(owner + ' 的', 90, 320);
    g.fillText('跨年留言', 90, 430);
    g.font = '34px "PingFang SC", sans-serif'; g.fillStyle = '#5C5A55';
    g.fillText('写一句话给我。先封存，零点打开。', 90, 520);
    g.fillText('已收到 ' + count + ' 条，还差你一条。', 90, 580);
    // 细线放射
    var cx = w - 240, cy = 300;
    for (var i = 0; i < 28; i++){
      var a = Math.PI * 2 * i / 28;
      var r1 = 26 + (i % 3) * 10, r2 = 88 + ((i * 7) % 34);
      g.strokeStyle = i % 7 === 0 ? '#B84A39' : '#1A1A1A'; g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      g.stroke();
    }
    g.fillStyle = '#B84A39'; g.beginPath(); g.arc(cx, cy, 6, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#E5E5E5'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(90, 660); g.lineTo(w - 90, 660); g.stroke();
    g.fillStyle = '#1A1A1A'; g.font = '30px ui-monospace, monospace';
    g.fillText('距零点 ' + daysLeft() + ' 天', 90, 730);
    g.fillStyle = '#5C5A55'; g.font = '28px "PingFang SC", sans-serif';
    g.fillText('扫码打开，留一句话', 90, 790);
    var finish = function(qrOk){
      if (!qrOk){
        g.fillStyle = '#1A1A1A'; g.font = '26px ui-monospace, monospace';
        g.fillText(roomLink(), 90, 900);
      }
      g.fillStyle = '#5C5A55'; g.font = '24px ui-monospace, monospace';
      g.fillText('LINGDIAN2027.TOP', 90, h - 90);
      var img = $('posterImg');
      if (img) img.src = c.toDataURL('image/png');
    };
    var qr = new Image();
    qr.crossOrigin = 'anonymous';
    qr.onload = function(){
      g.drawImage(qr, 90, 840, 320, 320);
      g.strokeStyle = '#D8D5CE'; g.strokeRect(90, 840, 320, 320);
      finish(true);
    };
    qr.onerror = function(){ finish(false); };
    qr.src = 'https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=0&color=1A1A1A&bgcolor=F9F8F6&data=' + encodeURIComponent(roomLink());
  }

  function openInvite(){
    if (isSquare()){ toast('先建自己的留言页，再邀请朋友'); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    var owner = roomData ? roomData.owner : '朋友';
    openModal(
      '<div class="kicker">邀请</div><h3>把链接发给朋友</h3>' +
      '<p>他们打开就能给 ' + esc(owner) + ' 留言。署名会挂在页面上，正文零点打开。</p>' +
      '<div class="linkline">' + esc(roomLink()) + '</div>' +
      '<img class="poster" id="posterImg" alt="邀请海报" />' +
      '<p>海报可长按保存，发朋友圈。</p>' +
      '<div class="acts">' +
        '<button class="btn" id="mCopyLink">复制链接</button>' +
        '<button class="btn ghost" id="mDown">下载海报</button>' +
        '<button class="btn ghost" id="mClose">关闭</button>' +
      '</div>'
    );
    $('mClose').onclick = closeModal;
    $('mCopyLink').onclick = function(){ copyText(roomLink(), '链接已复制'); };
    $('mDown').onclick = function(){
      var img = $('posterImg');
      if (!img || !img.src) return;
      var a = document.createElement('a');
      a.download = '跨年留言-邀请海报.png'; a.href = img.src; a.click();
    };
    drawPoster();
  }

  function exportCard(w){
    var W = 1080, H = 1440;
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    g.fillStyle = '#F9F8F6'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#1A1A1A'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(90, 140); g.lineTo(W - 90, 140); g.stroke();
    g.fillStyle = '#B84A39'; g.font = '28px ui-monospace, monospace';
    g.fillText('NEW YEAR NOTES · 2027', 90, 210);
    g.fillStyle = '#1A1A1A'; g.font = '46px "Songti SC", "SimSun", serif';
    var maxW = W - 180, lines = [], line = '';
    var text = String(w.text || '');
    for (var i = 0; i < text.length; i++){
      if (g.measureText(line + text[i]).width > maxW){ lines.push(line); line = text[i]; }
      else line += text[i];
      if (lines.length >= 8) break;
    }
    if (line && lines.length < 8) lines.push(line);
    var y = 360;
    lines.forEach(function(l){ g.fillText(l, 90, y); y += 76; });
    g.fillStyle = '#5C5A55'; g.font = '32px "PingFang SC", sans-serif';
    g.fillText('—— ' + (w.author || '匿名好友'), 90, y + 60);
    g.strokeStyle = '#E5E5E5';
    g.beginPath(); g.moveTo(90, H - 200); g.lineTo(W - 90, H - 200); g.stroke();
    g.fillStyle = '#5C5A55'; g.font = '24px ui-monospace, monospace';
    g.fillText('零点烟花 · LINGDIAN2027.TOP', 90, H - 130);
    var a = document.createElement('a');
    a.download = '跨年留言-' + (w.author || '匿名好友') + '.png';
    a.href = c.toDataURL('image/png'); a.click();
    toast('图片已生成。手机上没自动保存的话，长按图片存');
  }

  function createMySky(ownerName){
    return api('/api/rooms', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: ownerName })
    }).then(function(data){
      localStorage.setItem('ny_owner_code_' + data.id, data.ownerCode);
      localStorage.setItem('ny_my_room', data.id);
      currentRoom = data.id;
      history.replaceState(null, '', '?room=' + encodeURIComponent(data.id));
      return fetchRoom().then(function(){ return data; });
    });
  }

  function showCreated(data){
    openModal(
      '<div class="kicker">建好了</div><h3>' + esc(data.owner) + ' 的跨年留言</h3>' +
      '<p>主人码记下来。换手机、删留言都要用它。</p>' +
      '<div class="bigcode">' + esc(data.ownerCode) + '</div>' +
      '<div class="linkline">' + esc(roomLink()) + '</div>' +
      '<div class="acts">' +
        '<button class="btn" id="mCopyLink">复制邀请链接</button>' +
        '<button class="btn ghost" id="mPoster">生成海报</button>' +
        '<button class="btn ghost" id="mClose">先看看</button>' +
      '</div>'
    );
    $('mClose').onclick = closeModal;
    $('mCopyLink').onclick = function(){ copyText(roomLink(), '链接已复制，发给朋友吧'); };
    $('mPoster').onclick = openInvite;
  }

  $('createForm').addEventListener('submit', function(e){
    e.preventDefault();
    var name = $('ownerName').value.trim();
    if (!name){ toast('先填名字'); return; }
    $('createBtn').disabled = true;
    createMySky(name).then(function(data){
      $('createBtn').disabled = false;
      showCreated(data);
    }).catch(function(err){ $('createBtn').disabled = false; toast(err.message); });
  });

  var inspirations = [
    '新的一年，少熬夜，多吃饭。',
    '去年没说出口的话，今年补上。',
    '愿你忙的事都有结果。',
    '下次见面，别再隔这么久。'
  ];
  $('inspireBtn').addEventListener('click', function(){
    $('msgInput').value = inspirations[Math.floor(Math.random() * inspirations.length)];
  });

  $('wishForm').addEventListener('submit', function(e){
    e.preventDefault();
    var author = $('authorInput').value.trim() || '匿名好友';
    var sel = $('colorSelect');
    var colorIdx = Number(sel.value);
    var tag = sel.options[sel.selectedIndex].dataset.tag;
    var text = $('msgInput').value.trim();
    if (!text){ toast('先写一句话'); return; }
    var capsule = isSquare() ? $('capsuleCheck').checked : true;
    var wasGuest = !isSquare() && !isOwner();
    $('sendBtn').disabled = true;
    api('/api/rooms/' + encodeURIComponent(scopeId()) + '/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ author: author, colorIdx: colorIdx, tag: tag, text: text, capsule: capsule })
    }).then(function(){
      $('sendBtn').disabled = false;
      $('msgInput').value = '';
      return fetchRoom().then(function(){
        if (wasGuest){
          openModal(
            '<div class="kicker">已封存</div><h3>你的话挂上了</h3>' +
            '<p>署名已经在页面上。正文零点打开，对方现在看不到。</p>' +
            '<p>你也可以建一页，让朋友写给你。</p>' +
            '<div class="acts">' +
              '<button class="btn" id="mMine">我也要建一页</button>' +
              '<button class="btn ghost" id="mMore">再写一条</button>' +
            '</div>'
          );
          $('mMore').onclick = closeModal;
          $('mMine').onclick = function(){
            createMySky(author === '匿名好友' ? '朋友' : author)
              .then(showCreated)
              .catch(function(err){ toast(err.message); });
          };
        } else {
          toast(capsule ? '已封存，零点打开' : '已发到广场');
        }
      });
    }).catch(function(err){ $('sendBtn').disabled = false; toast(err.message); });
  });

  $('navSquare').onclick = function(){ go('square'); };
  $('goSquare').onclick = function(){ go('square'); };
  $('footSquare').onclick = function(){ go('square'); };
  function goMine(){
    var mine = localStorage.getItem('ny_my_room');
    if (mine) go(mine);
    else { go(null); setTimeout(function(){ $('ownerName').focus(); }, 300); }
  }
  $('navHome').onclick = goMine;
  $('footHome').onclick = goMine;
  $('navOwner').onclick = openOwner;
  $('footOwner').onclick = openOwner;
  $('footInvite').onclick = openInvite;
  $('dockInvite').onclick = openInvite;
  $('dockWrite').onclick = function(){
    $('formBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(function(){ $('msgInput').focus(); }, 450);
  };

  fetchRoom();
  setInterval(fetchRoom, 30000);
</script>
</body>
</html>
`;
