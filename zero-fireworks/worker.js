// 零点烟花 · 跨年留言平台（Cloudflare Workers 单文件版）
// 部署：把本文件全部代码粘贴到 Cloudflare Worker，并绑定 KV 命名空间，变量名必须是 MESSAGES。
// 可选环境变量 UNLOCK_AT（ISO 时间）仅供测试提前解锁，正式上线不要设置。

const DEFAULT_UNLOCK = '2026-12-31T16:00:00.000Z'; // 北京时间 2027-01-01 00:00
const MAX_MESSAGES = 200;
const POSITIONS = [
  [20,16],[68,12],[44,28],[82,32],[13,42],[58,46],[32,58],[78,60],
  [24,74],[52,72],[86,76],[10,24],[90,16],[36,12],[62,30],[16,60],
  [46,44],[72,46],[28,36],[88,52],[8,76],[40,84],[64,84],[84,88]
];
const BLOCKED = ['刷单','赌博','博彩','色情','裸聊','代开发票','办证','网贷','兼职日结','加我微信','加微信赚钱','http://','https://','www.'];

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
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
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
  items.sort((a, b) => a.created - b.created);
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

async function handleApi(request, env, url) {
  if (!env.MESSAGES) return json({ error: '服务器还没绑定 KV（变量名 MESSAGES），请先完成部署设置' }, 500);
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const now = Date.now();
  const unlock = unlockAt(env);

  if (url.pathname === '/api/health') return json({ ok: true, now, unlockAt: unlock });

  // POST /api/rooms  建夜空
  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    if (!(await rateLimit(env, request, 'room', 20))) return json({ error: '建得太频繁了，稍后再试' }, 429);
    const body = await readJson(request);
    const owner = clean(body.owner, 8);
    if (!owner) return json({ error: '填个昵称先' }, 400);
    if (hasBlocked(owner)) return json({ error: '昵称里有不能用的词，换一个' }, 400);
    const id = randId(8);
    const ownerCode = randId(16);
    const room = { id, owner, ownerCodeHash: await sha256(ownerCode), created: now };
    await env.MESSAGES.put('room:' + id, JSON.stringify(room));
    return json({ id, owner, ownerCode, unlockAt: unlock });
  }

  // GET /api/rooms/:id  读夜空（零点前不返回留言内容）
  if (request.method === 'GET' && parts.length === 3 && parts[1] === 'rooms') {
    const raw = await env.MESSAGES.get('room:' + parts[2]);
    if (!raw) return json({ error: '这片夜空不存在，链接可能抄错了' }, 404);
    const room = JSON.parse(raw);
    const unlocked = now >= unlock;
    const messages = (await listMessages(env, room.id)).map(m => {
      const pub = { id: m.id, from: m.from, color: m.color, x: m.x, y: m.y, created: m.created };
      if (unlocked) pub.text = m.text;
      return pub;
    });
    return json({ id: room.id, owner: room.owner, created: room.created, unlocked, unlockAt: unlock, now, messages });
  }

  // POST /api/rooms/:id/messages  留言
  if (request.method === 'POST' && parts.length === 4 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const raw = await env.MESSAGES.get('room:' + parts[2]);
    if (!raw) return json({ error: '这片夜空不存在，链接可能抄错了' }, 404);
    if (!(await rateLimit(env, request, 'msg', 30))) return json({ error: '留言太频繁了，歇一会儿再来' }, 429);
    const body = await readJson(request);
    const from = clean(body.from, 8) || '匿名';
    const text = clean(body.text, 200);
    const color = Number.isInteger(body.color) && body.color >= 0 && body.color <= 5 ? body.color : 0;
    if (!text) return json({ error: '先写一句话再封存' }, 400);
    if (hasBlocked(from) || hasBlocked(text)) return json({ error: '内容里有不能用的词，改一下再发' }, 400);
    const existing = await listMessages(env, parts[2]);
    if (existing.length >= MAX_MESSAGES) return json({ error: '这片夜空已经挂满了' }, 400);
    const pos = POSITIONS[existing.length % POSITIONS.length];
    const jitter = () => Math.round((Math.random() * 6 - 3) * 10) / 10;
    const msg = {
      id: randId(10), from, color, text,
      x: Math.min(92, Math.max(8, pos[0] + jitter())),
      y: Math.min(88, Math.max(8, pos[1] + jitter())),
      created: now
    };
    await env.MESSAGES.put('msg:' + parts[2] + ':' + msg.id, JSON.stringify(msg));
    return json({ ok: true, message: { id: msg.id, from, color, x: msg.x, y: msg.y, created: now }, count: existing.length + 1 });
  }

  // DELETE /api/rooms/:id/messages/:mid  主人删留言（带主人码）
  if (request.method === 'DELETE' && parts.length === 5 && parts[1] === 'rooms' && parts[3] === 'messages') {
    const raw = await env.MESSAGES.get('room:' + parts[2]);
    if (!raw) return json({ error: '这片夜空不存在' }, 404);
    const room = JSON.parse(raw);
    const code = request.headers.get('x-owner-code') || '';
    if (!code || (await sha256(code)) !== room.ownerCodeHash) return json({ error: '只有夜空主人能删留言' }, 403);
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
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>零点烟花 · 朋友的话，零点打开</title>
<meta name="description" content="朋友的话封存进烟花里，2027年1月1日零点一起绽放打开。">
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#070b1e;color:#f5eedd;min-height:100vh}
.sky{position:relative;min-height:100vh;background:radial-gradient(120% 70% at 50% 0%,#1b2a5e 0%,#0d1533 48%,#070b1e 100%);padding:30px 20px 128px;overflow:hidden}
.star{position:absolute;border-radius:50%;background:#fff;animation:tw 2.6s ease-in-out infinite;pointer-events:none}
@keyframes tw{0%,100%{opacity:.25}50%{opacity:.95}}
.moon{position:absolute;top:34px;right:28px;width:44px;height:44px;border-radius:50%;background:radial-gradient(circle at 38% 38%,#fff8e1,#f2d492);box-shadow:0 0 34px 8px rgba(242,212,146,.45)}
h1{font-size:29px;letter-spacing:2px;text-align:center}
h1 .gold{color:#f2c94c}
.sub{text-align:center;color:#b9c2e4;font-size:14px;margin-top:9px;line-height:1.65}
.count{text-align:center;margin:16px auto 2px;font-size:13px;color:#8fa0d0}
.count b{display:block;font-size:25px;color:#fff;letter-spacing:3px;margin-top:4px;font-variant-numeric:tabular-nums}
.stage{position:relative;height:440px;max-width:560px;margin:8px auto 0}
.city{position:absolute;left:-20px;right:-20px;bottom:-4px;height:96px;background:#0a0f26;clip-path:polygon(0 55%,6% 55%,6% 30%,13% 30%,13% 48%,20% 48%,20% 18%,27% 18%,27% 42%,35% 42%,35% 26%,43% 26%,43% 50%,52% 50%,52% 14%,60% 14%,60% 40%,68% 40%,68% 24%,76% 24%,76% 46%,84% 46%,84% 32%,92% 32%,92% 52%,100% 52%,100% 100%,0 100%)}
.windows{position:absolute;left:0;right:0;bottom:4px;height:58px;background-image:radial-gradient(circle,#ffd97a 1.6px,transparent 1.9px);background-size:26px 16px;opacity:.25;transition:opacity 1s}
.windows.lit{opacity:.85}
.orb{position:absolute;width:44px;height:44px;margin:-22px;border-radius:50%;border:none;cursor:pointer;font-size:15px;font-weight:700;color:#1a1405;box-shadow:0 0 18px 4px currentColor;animation:float 3.4s ease-in-out infinite;z-index:2}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
.orb small{position:absolute;bottom:-18px;left:50%;transform:translateX(-50%);font-size:11px;color:#cfd7f5;font-weight:400;white-space:nowrap}
.milestone{text-align:center;font-size:13px;color:#f2c94c;min-height:20px;margin-top:8px}
.empty{text-align:center;color:#8fa0d0;font-size:14px;line-height:1.7;position:absolute;left:0;right:0;top:38%}
.bar{position:fixed;left:0;right:0;bottom:0;padding:26px 18px calc(14px + env(safe-area-inset-bottom));background:linear-gradient(transparent,rgba(7,11,30,.95) 38%);display:none;gap:10px;z-index:5;max-width:600px;margin:0 auto}
.bar.on{display:flex}
.btn{flex:1;border:none;border-radius:999px;padding:15px 10px;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit}
.btn-main{background:linear-gradient(135deg,#f2c94c,#f2994a);color:#241703}
.btn-ghost{background:rgba(255,255,255,.1);color:#f5eedd;border:1px solid rgba(255,255,255,.25)}
.btn:disabled{opacity:.55}
.mask{position:fixed;inset:0;background:rgba(3,5,16,.72);display:none;align-items:flex-end;justify-content:center;z-index:10}
.mask.on{display:flex}
.sheet{background:#121a3d;width:100%;max-width:540px;border-radius:22px 22px 0 0;padding:24px 22px calc(24px + env(safe-area-inset-bottom));animation:up .25s ease;max-height:88vh;overflow:auto}
@keyframes up{from{transform:translateY(40px);opacity:0}to{transform:none;opacity:1}}
.sheet h2{font-size:19px;margin-bottom:6px}
.sheet p{color:#b9c2e4;font-size:14px;line-height:1.65}
.colors{display:flex;gap:12px;margin:16px 0 4px}
.c{width:40px;height:40px;border-radius:50%;border:3px solid transparent;cursor:pointer}
.c.sel{border-color:#fff;transform:scale(1.12)}
input,textarea{width:100%;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);border-radius:12px;color:#fff;padding:13px 14px;font-size:15px;margin-top:12px;font-family:inherit;outline:none}
textarea{height:96px;resize:none}
.toast{position:fixed;top:22px;left:50%;transform:translateX(-50%) translateY(-90px);background:#f2c94c;color:#241703;font-weight:700;font-size:14px;padding:11px 20px;border-radius:999px;transition:.35s;z-index:30;white-space:nowrap;max-width:92vw;overflow:hidden;text-overflow:ellipsis}
.toast.on{transform:translateX(-50%)}
.burst{position:absolute;width:6px;height:6px;border-radius:50%;pointer-events:none;animation:burst 1.15s ease-out forwards;z-index:4}
@keyframes burst{to{transform:translate(var(--dx),var(--dy)) scale(.2);opacity:0}}
.letter{background:linear-gradient(160deg,#fff8e7,#f7e8c3);color:#3a2c10;border-radius:16px;padding:20px;margin-top:14px;line-height:1.85;font-size:16px;word-break:break-word}
.card{max-width:440px;margin:22px auto 0;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:20px;padding:22px;position:relative;z-index:2}
.card h2{font-size:18px;text-align:center}
.steps{max-width:440px;margin:18px auto 0;color:#b9c2e4;font-size:14px;line-height:2;position:relative;z-index:2}
.steps b{color:#f2c94c}
.snow{position:absolute;top:-10px;color:#fff;pointer-events:none;animation:fall linear infinite;z-index:3}
@keyframes fall{to{transform:translateY(105vh) translateX(30px)}}
.linkbox{background:rgba(255,255,255,.08);border:1px dashed rgba(255,255,255,.3);border-radius:12px;padding:12px;margin-top:12px;font-size:13px;word-break:break-all;color:#cfd7f5}
</style>
</head>
<body>
<div class="sky" id="sky">
  <div class="moon"></div>
  <h1 id="title">零点<span class="gold">烟花</span></h1>
  <p class="sub" id="subtitle">朋友的话先封存进烟花里<br>2027 年 1 月 1 日零点，一起绽放打开</p>
  <div class="count" id="countWrap">距离零点解锁还有<b id="cd">--</b></div>
  <div class="stage" id="stage">
    <div class="city"></div><div class="windows" id="windows"></div>
    <div class="empty" id="empty" style="display:none">夜空还空着<br>分享给朋友，让他们来放第一枚烟花</div>
  </div>
  <p class="milestone" id="milestone"></p>
  <div id="landing" style="display:none">
    <div class="card">
      <h2>10 秒建你的夜空</h2>
      <input id="myname" maxlength="8" placeholder="你的昵称">
      <button class="btn btn-main" id="createBtn" style="width:100%;margin-top:14px">生成我的零点烟花</button>
    </div>
    <div class="steps">
      <b>1</b> 建好夜空，把链接发给朋友<br>
      <b>2</b> 朋友选一枚烟花，写下想对你说的话<br>
      <b>3</b> 零点前你只能看到谁来过，看不到内容<br>
      <b>4</b> 跨年零点，烟花绽放，逐个打开他们的祝福
    </div>
  </div>
</div>
<div class="bar" id="bar">
  <button class="btn btn-ghost" id="shareBtn">分享给朋友</button>
  <button class="btn btn-main" id="writeBtn">给 TA 放一枚烟花</button>
</div>
<div class="mask" id="mask"><div class="sheet" id="sheet"></div></div>
<div class="toast" id="toast"></div>
<script>
var COLORS = ['#f2c94c','#eb5757','#f299c2','#56ccf2','#bb6bd9','#6fcf97'];
var roomId = '';
var room = null;
var selColor = 0;
var unlockAt = Date.parse('2026-12-31T16:00:00.000Z');
var stage = document.getElementById('stage');
var sky = document.getElementById('sky');
(function(){
  var m = location.pathname.match(/\/r\/([a-z0-9]+)/i);
  if (m) roomId = m[1];
  else { var q = new URLSearchParams(location.search); roomId = q.get('r') || ''; }
  for (var i = 0; i < 70; i++) {
    var s = document.createElement('div'); s.className = 'star';
    var z = Math.random() * 2 + 1;
    s.style.cssText = 'left:' + (Math.random()*100) + '%;top:' + (Math.random()*55) + '%;width:' + z + 'px;height:' + z + 'px;animation-delay:' + (Math.random()*2.6) + 's';
    sky.appendChild(s);
  }
})();
function esc(t){ return String(t).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function toast(t){ var e = document.getElementById('toast'); e.textContent = t; e.classList.add('on'); setTimeout(function(){ e.classList.remove('on'); }, 2600); }
function sheet(html){ document.getElementById('sheet').innerHTML = html; document.getElementById('mask').classList.add('on'); }
function closeSheet(){ document.getElementById('mask').classList.remove('on'); }
document.getElementById('mask').addEventListener('click', function(e){ if (e.target === this) closeSheet(); });
function api(path, opts){
  return fetch(path, opts).then(function(r){
    return r.json().catch(function(){ return {}; }).then(function(data){
      if (!r.ok) throw new Error(data.error || '出了点问题，稍后再试');
      return data;
    });
  });
}
function tick(){
  var t = unlockAt - Date.now();
  var el = document.getElementById('cd');
  if (t <= 0) { el.textContent = '零点到了'; return; }
  var d = Math.floor(t/864e5), h = Math.floor(t/36e5)%24, m = Math.floor(t/6e4)%60, s = Math.floor(t/1e3)%60;
  function p(n){ return (n < 10 ? '0' : '') + n; }
  el.textContent = d + '天 ' + p(h) + ':' + p(m) + ':' + p(s);
}
setInterval(tick, 1000);
function render(){
  if (!room) return;
  document.getElementById('title').innerHTML = esc(room.owner) + ' 的<span class="gold">零点烟花</span>';
  document.title = room.owner + ' 的零点烟花 · 朋友的话，零点打开';
  stage.querySelectorAll('.orb').forEach(function(e){ e.remove(); });
  room.messages.forEach(function(m, i){
    var b = document.createElement('button'); b.className = 'orb';
    b.style.cssText = 'left:' + m.x + '%;top:' + m.y + '%;background:radial-gradient(circle at 35% 35%,#fff,' + COLORS[m.color] + ' 62%);color:' + COLORS[m.color] + ';animation-delay:' + (i*0.3) + 's';
    b.innerHTML = esc(m.from.charAt(0)) + '<small>' + esc(m.from) + '</small>';
    b.onclick = function(){ openMsg(i); };
    stage.appendChild(b);
  });
  var n = room.messages.length;
  document.getElementById('empty').style.display = n === 0 ? 'block' : 'none';
  document.getElementById('windows').className = 'windows' + (n >= 3 ? ' lit' : '');
  document.getElementById('milestone').textContent =
    room.unlocked ? '零点到了，点开每一枚烟花读祝福' :
    n >= 12 ? '已封存 ' + n + ' 枚烟花 · 零点大烟花已解锁预告' :
    n >= 7 ? '已封存 ' + n + ' 枚烟花 · 再来 ' + (12-n) + ' 枚解锁零点大烟花' :
    n >= 3 ? '已封存 ' + n + ' 枚烟花 · 城市灯光已点亮' :
    '已封存 ' + n + ' 枚烟花 · 满 3 枚点亮城市灯光';
  if (n >= 7 && !document.querySelector('.snow')) {
    for (var i = 0; i < 26; i++) {
      var f = document.createElement('div'); f.className = 'snow'; f.textContent = '❄';
      f.style.cssText = 'left:' + (Math.random()*100) + '%;font-size:' + (9+Math.random()*9) + 'px;opacity:' + (0.35+Math.random()*0.5) + ';animation-duration:' + (6+Math.random()*7) + 's;animation-delay:-' + (Math.random()*8) + 's';
      sky.appendChild(f);
    }
  }
}
function loadRoom(){
  return api('/api/rooms/' + roomId).then(function(data){
    room = data; unlockAt = data.unlockAt; tick(); render();
    document.getElementById('bar').classList.add('on');
    if (sessionStorage.getItem('justCreated') === roomId) {
      sessionStorage.removeItem('justCreated');
      setTimeout(openShare, 500);
    }
  }).catch(function(e){
    document.getElementById('subtitle').textContent = e.message;
    document.getElementById('landing').style.display = 'block';
  });
}
function ownerCode(){ try { return localStorage.getItem('owner:' + roomId) || ''; } catch(e){ return ''; } }
function openMsg(i){
  var m = room.messages[i];
  var del = ownerCode() ? '<button class="btn btn-ghost" style="width:100%;margin-top:10px" onclick="deleteMsg(\'' + m.id + '\')">删除这枚烟花（主人）</button>' : '';
  if (!room.unlocked) {
    sheet('<h2>来自 ' + esc(m.from) + ' 的烟花</h2><p>内容已封存，2027 年 1 月 1 日零点才能打开。<br>现在只能知道：有人惦记着你。</p>' +
      '<button class="btn btn-main" style="width:100%;margin-top:18px" onclick="closeSheet()">继续等零点</button>' + del);
  } else {
    burstAt(m);
    sheet('<h2>来自 ' + esc(m.from) + '</h2><div class="letter">' + esc(m.text || '') + '</div>' +
      '<button class="btn btn-main" style="width:100%;margin-top:18px" onclick="closeSheet()">收好这份祝福</button>' + del);
  }
}
function deleteMsg(mid){
  if (!confirm('确定删除这枚烟花？删了就没了。')) return;
  api('/api/rooms/' + roomId + '/messages/' + mid, { method:'DELETE', headers:{ 'x-owner-code': ownerCode() } })
    .then(function(){ closeSheet(); toast('已删除'); loadRoom(); })
    .catch(function(e){ toast(e.message); });
}
function burstAt(m){
  for (var i = 0; i < 36; i++) {
    var p = document.createElement('div'); p.className = 'burst';
    var a = Math.random()*Math.PI*2, d = 60 + Math.random()*110;
    p.style.cssText = 'left:' + m.x + '%;top:' + m.y + '%;background:' + COLORS[m.color] + ';--dx:' + (Math.cos(a)*d) + 'px;--dy:' + (Math.sin(a)*d) + 'px';
    stage.appendChild(p);
    (function(el){ setTimeout(function(){ el.remove(); }, 1200); })(p);
  }
}
function openWrite(){
  selColor = Math.floor(Math.random()*6);
  var dots = COLORS.map(function(c, i){
    return '<div class="c' + (i === selColor ? ' sel' : '') + '" style="background:' + c + '" onclick="pick(' + i + ',this)"></div>';
  }).join('');
  sheet('<h2>选一枚烟花，写下你的话</h2><p>零点之前，对方只能看到你来过，看不到内容。</p>' +
    '<div class="colors">' + dots + '</div>' +
    '<input id="nick" maxlength="8" placeholder="你的昵称（留空就是匿名）">' +
    '<textarea id="txt" maxlength="200" placeholder="想对 TA 说的话，最多 200 字…"></textarea>' +
    '<button class="btn btn-main" id="sendBtn" style="width:100%;margin-top:18px" onclick="submitMsg()">封存进烟花，零点绽放</button>');
}
function pick(i, el){ selColor = i; document.querySelectorAll('.c').forEach(function(e){ e.classList.remove('sel'); }); el.classList.add('sel'); }
function submitMsg(){
  var txt = document.getElementById('txt').value.trim();
  if (!txt) { toast('先写一句话再封存'); return; }
  var btn = document.getElementById('sendBtn'); btn.disabled = true; btn.textContent = '封存中…';
  api('/api/rooms/' + roomId + '/messages', {
    method:'POST', headers:{ 'content-type':'application/json' },
    body: JSON.stringify({ from: document.getElementById('nick').value.trim(), color: selColor, text: txt })
  }).then(function(){
    return loadRoom();
  }).then(function(){
    var last = room.messages[room.messages.length - 1];
    if (last) burstAt(last);
    sheet('<h2>封存成功</h2><p>你的话已经变成 ' + esc(room.owner) + ' 夜空里的一枚烟花，零点才会绽放。</p>' +
      '<button class="btn btn-main" style="width:100%;margin-top:18px" onclick="createMine()">我也要一片自己的夜空</button>' +
      '<button class="btn btn-ghost" style="width:100%;margin-top:10px" onclick="closeSheet()">先逛逛</button>');
  }).catch(function(e){ toast(e.message); btn.disabled = false; btn.textContent = '封存进烟花，零点绽放'; });
}
function createMine(){
  sheet('<h2>10 秒建你的夜空</h2><p>不用注册。建好后把链接发给朋友，等他们来放烟花。</p>' +
    '<input id="myname2" maxlength="8" placeholder="你的昵称">' +
    '<button class="btn btn-main" style="width:100%;margin-top:18px" onclick="doCreate(document.getElementById(\'myname2\').value)">生成我的零点烟花</button>');
}
function doCreate(name){
  name = String(name || '').trim();
  if (!name) { toast('填个昵称先'); return; }
  api('/api/rooms', { method:'POST', headers:{ 'content-type':'application/json' }, body: JSON.stringify({ owner: name }) })
    .then(function(data){
      try { localStorage.setItem('owner:' + data.id, data.ownerCode); } catch(e){}
      sessionStorage.setItem('justCreated', data.id);
      location.href = '/r/' + data.id;
    }).catch(function(e){ toast(e.message); });
}
function roomUrl(){ return location.origin + '/r/' + roomId; }
function openShare(){
  sheet('<h2>邀请朋友来放烟花</h2><p>把链接发到微信群、朋友圈，朋友点开就能留言，不用下载、不用注册。</p>' +
    '<div class="linkbox">' + esc(roomUrl()) + '</div>' +
    '<button class="btn btn-main" style="width:100%;margin-top:16px" onclick="copyLink()">复制邀请链接</button>' +
    '<button class="btn btn-ghost" style="width:100%;margin-top:10px" onclick="makePoster()">生成分享海报</button>');
}
function copyLink(){
  var text = '我的零点烟花：朋友的话，零点打开。来给我放一枚烟花吧 ' + roomUrl();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function(){ toast('链接已复制，去粘贴给朋友'); })
      .catch(function(){ prompt('复制这段发给朋友', text); });
  } else prompt('复制这段发给朋友', text);
}
function makePoster(){
  toast('海报生成中…');
  var cv = document.createElement('canvas'); cv.width = 750; cv.height = 1334;
  var ctx = cv.getContext('2d');
  var g = ctx.createLinearGradient(0, 0, 0, 1334);
  g.addColorStop(0, '#1b2a5e'); g.addColorStop(0.55, '#0d1533'); g.addColorStop(1, '#070b1e');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 750, 1334);
  for (var i = 0; i < 130; i++) {
    ctx.fillStyle = 'rgba(255,255,255,' + (0.3 + Math.random()*0.7) + ')';
    ctx.beginPath(); ctx.arc(Math.random()*750, Math.random()*760, Math.random()*2 + 0.6, 0, 7); ctx.fill();
  }
  ctx.fillStyle = '#f2d492'; ctx.beginPath(); ctx.arc(640, 130, 42, 0, 7); ctx.fill();
  (room ? room.messages : []).slice(0, 24).forEach(function(m){
    var x = m.x/100*750, y = 300 + m.y/100*520;
    ctx.fillStyle = COLORS[m.color]; ctx.shadowColor = COLORS[m.color]; ctx.shadowBlur = 34;
    ctx.beginPath(); ctx.arc(x, y, 24, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
    ctx.fillStyle = '#1a1405'; ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(m.from.charAt(0), x, y + 8);
  });
  ctx.fillStyle = '#0a0f26'; ctx.fillRect(0, 1120, 750, 214);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f5eedd'; ctx.font = 'bold 54px sans-serif';
  ctx.fillText((room ? room.owner : '') + ' 的零点烟花', 375, 190);
  ctx.fillStyle = '#b9c2e4'; ctx.font = '30px sans-serif';
  ctx.fillText('朋友的话，零点打开', 375, 246);
  ctx.fillStyle = '#f2c94c'; ctx.font = 'bold 32px sans-serif';
  ctx.fillText('扫码给我放一枚烟花', 375, 1196);
  var img = new Image(); img.crossOrigin = 'anonymous';
  var done = false;
  function finish(){
    if (done) return; done = true;
    var a = document.createElement('a');
    a.download = '零点烟花海报.png'; a.href = cv.toDataURL('image/png'); a.click();
    toast('海报已保存，去发朋友圈吧');
  }
  img.onload = function(){
    ctx.fillStyle = '#fff'; ctx.fillRect(300, 1220, 150, 150);
    ctx.drawImage(img, 308, 1228, 134, 134);
    finish();
  };
  img.onerror = function(){
    ctx.fillStyle = '#cfd7f5'; ctx.font = '24px sans-serif';
    ctx.fillText(roomUrl(), 375, 1280);
    finish();
  };
  img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=0&data=' + encodeURIComponent(roomUrl());
  setTimeout(function(){ if (!done) img.onerror(); }, 6000);
}
document.getElementById('writeBtn').onclick = openWrite;
document.getElementById('shareBtn').onclick = openShare;
document.getElementById('createBtn').onclick = function(){ doCreate(document.getElementById('myname').value); };
tick();
if (roomId) loadRoom();
else {
  document.getElementById('landing').style.display = 'block';
  document.getElementById('stage').style.height = '240px';
  var demo = [[20,30,0,'明'],[68,22,2,'琳'],[44,52,3,'匿'],[82,58,1,'周'],[14,72,4,'鱼'],[58,80,0,'妈']];
  demo.forEach(function(d, i){
    var b = document.createElement('button'); b.className = 'orb';
    b.style.cssText = 'left:' + d[0] + '%;top:' + d[1] + '%;background:radial-gradient(circle at 35% 35%,#fff,' + COLORS[d[2]] + ' 62%);color:' + COLORS[d[2]] + ';animation-delay:' + (i*0.3) + 's';
    b.textContent = d[3];
    b.onclick = function(){ toast('建好你的夜空，朋友的留言就会挂在这里'); };
    stage.appendChild(b);
  });
}
</script>
</body>
</html>
`;
