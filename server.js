'use strict';
// Prumo Chat — servidor sem dependências externas (Node 22+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'prumo.db');
const SECURE = process.env.COOKIE_SECURE === '1'; // põe 1 quando estiver em HTTPS
// Os ficheiros da página ficam em ./public. Se essa pasta não existir (layout "solto", tudo na mesma pasta),
// servem-se da pasta da app, mas só os ficheiros desta lista: nunca o server.js, o package.json nem a base de dados.
const WEB_FILES = new Set(['index.html', 'app.css', 'app.js', 'voice.js', 'logo.svg', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']);
const FLAT = !fs.existsSync(path.join(__dirname, 'public'));
const PUBLIC = FLAT ? __dirname : path.join(__dirname, 'public');

const db = new DatabaseSync(DB_FILE);
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, color TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS servers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL, invite TEXT UNIQUE NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members(server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY(server_id,user_id));
CREATE TABLE IF NOT EXISTS bans(server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, PRIMARY KEY(server_id,user_id));
CREATE TABLE IF NOT EXISTS channels(id INTEGER PRIMARY KEY, server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, content TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS friends(requester INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, addressee INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL, PRIMARY KEY(requester,addressee));
CREATE INDEX IF NOT EXISTS msg_ch ON messages(channel_id,id);
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, server_id INTEGER NOT NULL, message_id INTEGER NOT NULL, reporter_id INTEGER NOT NULL, author_id INTEGER NOT NULL, reason TEXT, content TEXT, created INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0);
`);

const q = (sql) => db.prepare(sql);
if (!db.prepare('PRAGMA table_info(channels)').all().some((c) => c.name === 'kind')) db.exec("ALTER TABLE channels ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
db.exec(`CREATE TABLE IF NOT EXISTS roles(id INTEGER PRIMARY KEY, server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, color TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS member_roles(server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE, PRIMARY KEY(user_id,role_id));`);
if (!db.prepare('PRAGMA table_info(roles)').all().some((c) => c.name === 'admin')) db.exec('ALTER TABLE roles ADD COLUMN admin INTEGER NOT NULL DEFAULT 0');
for (const [tbl, col, ddl] of [['roles', 'perms', 'perms INTEGER NOT NULL DEFAULT 0'], ['roles', 'pos', 'pos INTEGER NOT NULL DEFAULT 0'], ['roles', 'hoist', 'hoist INTEGER NOT NULL DEFAULT 0'], ['servers', 'everyone', 'everyone INTEGER NOT NULL DEFAULT 896']]) {
  if (!db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${ddl}`);
}
if (!db.prepare('PRAGMA table_info(servers)').all().some((c) => c.name === 'color')) db.exec("ALTER TABLE servers ADD COLUMN color TEXT");
const now = () => Date.now();
const COLORS = ['#FF2D34', '#FF6B3D', '#F5B83D', '#3DDC97', '#3DB8FF', '#8B7BFF', '#E052C0', '#9AA5B1'];
// Permissões, como no Discord: cada tag (cargo) liga/desliga permissões; o @everyone é a base de todos.
const PERMS = ['administrator', 'manage_server', 'manage_roles', 'manage_channels', 'kick', 'ban', 'manage_messages', 'create_invite', 'send_messages', 'connect'];
const P = Object.fromEntries(PERMS.map((n, i) => [n, 1 << i]));
const ALL_PERMS = PERMS.reduce((a, n) => a | P[n], 0);
const EVERYONE_DEFAULT = P.create_invite | P.send_messages | P.connect;
const MOD_PERMS = P.kick | P.ban | P.manage_messages | P.manage_channels | P.create_invite | P.send_messages | P.connect;

function newInvite() { return crypto.randomBytes(5).toString('hex').toUpperCase(); }
function makeServer(name, ownerId, channels, color) {
  const s = q('INSERT INTO servers(name,owner_id,invite,created,color) VALUES(?,?,?,?,?)').run(name, ownerId, newInvite(), now(), color || null);
  const sid = Number(s.lastInsertRowid);
  q('INSERT INTO members(server_id,user_id,role) VALUES(?,?,?)').run(sid, ownerId, 'owner');
  q('INSERT INTO roles(server_id,name,color,perms,pos,hoist,created) VALUES(?,?,?,?,?,1,?)').run(sid, 'Moderador', '#3DB8FF', MOD_PERMS, 1, now());
  q('INSERT INTO roles(server_id,name,color,perms,pos,hoist,created) VALUES(?,?,?,?,?,1,?)').run(sid, 'Administrador', '#F5B83D', P.administrator, 2, now());
  for (const c of channels) { const o = typeof c === 'string' ? { name: c, kind: 'text' } : c; q('INSERT INTO channels(server_id,name,kind,created) VALUES(?,?,?,?)').run(sid, o.name, o.kind, now()); }
  return sid;
}

// ---------- utilitários ----------
const rl = new Map();
function limited(key, max, ms) {
  const t = now(); const arr = (rl.get(key) || []).filter((x) => t - x < ms);
  if (arr.length >= max) { rl.set(key, arr); return true; }
  arr.push(t); rl.set(key, arr); return false;
}
setInterval(() => { const t = now(); for (const [k, v] of rl) if (!v.some((x) => t - x < 600000)) rl.delete(k); }, 300000).unref();

function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 20000) { reject(new Error('big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('json')); } });
    req.on('error', reject);
  });
}
function cookies(req) {
  const out = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim(); } return out;
}
function authUser(req) {
  const tok = cookies(req).sid; if (!tok) return null;
  return q('SELECT u.id,u.username,u.color FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(tok) || null;
}
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
function startSession(res, uid, extra) {
  const tok = crypto.randomBytes(32).toString('hex');
  q('INSERT INTO sessions(token,user_id,created) VALUES(?,?,?)').run(tok, uid, now());
  return { 'Set-Cookie': `sid=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${SECURE ? '; Secure' : ''}` };
}
const roleOf = (sid, uid) => (q('SELECT role FROM members WHERE server_id=? AND user_id=?').get(sid, uid) || {}).role || null; // 'owner' | 'member' | null
function permsOf(sid, uid) {
  const r = roleOf(sid, uid); if (!r) return 0; if (r === 'owner') return ALL_PERMS;
  let p = (q('SELECT everyone FROM servers WHERE id=?').get(sid) || { everyone: 0 }).everyone;
  for (const x of q('SELECT r.perms FROM member_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.server_id=? AND mr.user_id=?').all(sid, uid)) p |= x.perms;
  return (p & P.administrator) ? ALL_PERMS : p;
}
const can = (sid, uid, perm) => (permsOf(sid, uid) & P[perm]) !== 0;
const permNames = (mask) => PERMS.filter((n) => mask & P[n]);
function topPos(sid, uid) { if (roleOf(sid, uid) === 'owner') return 1e9; const r = q('SELECT MAX(r.pos) p FROM member_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.server_id=? AND mr.user_id=?').get(sid, uid); return (r && r.p) || 0; }
function pushPerm(sid, perm, ev) { for (const m of q('SELECT user_id FROM members WHERE server_id=?').all(sid)) if (can(sid, m.user_id, perm)) push(m.user_id, ev); }
// migração: moderadores antigos passam a ter a tag "Moderador"; tags de administrador antigas ganham a permissão
db.exec("UPDATE roles SET perms=1 WHERE admin=1 AND perms=0");
for (const sv of db.prepare("SELECT DISTINCT server_id FROM members WHERE role='mod'").all()) {
  let r = db.prepare("SELECT id FROM roles WHERE server_id=? AND name='Moderador'").get(sv.server_id);
  if (!r) { const x = db.prepare('INSERT INTO roles(server_id,name,color,perms,pos,hoist,created) VALUES(?,?,?,?,?,1,?)').run(sv.server_id, 'Moderador', '#3DB8FF', MOD_PERMS, 1, Date.now()); r = { id: Number(x.lastInsertRowid) }; }
  for (const m of db.prepare("SELECT user_id FROM members WHERE server_id=? AND role='mod'").all(sv.server_id)) db.prepare('INSERT OR IGNORE INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)').run(sv.server_id, m.user_id, r.id);
}
db.exec("UPDATE members SET role='member' WHERE role='mod'");
for (const sv of db.prepare("SELECT DISTINCT server_id FROM roles WHERE pos=0").all()) { let i = 1; for (const r of db.prepare('SELECT id FROM roles WHERE server_id=? ORDER BY id').all(sv.server_id)) db.prepare('UPDATE roles SET pos=? WHERE id=?').run(i++, r.id); }
const publicUser = (u) => ({ id: u.id, username: u.username, color: u.color });

// ---------- tempo real (SSE) ----------
const clients = new Map(); // userId -> Set(res)
const isOnline = (uid) => (clients.get(uid) || new Set()).size > 0;
function push(uid, ev) { const set = clients.get(uid); if (!set) return; const d = `data: ${JSON.stringify(ev)}\n\n`; for (const r of set) r.write(d); }
function pushServer(sid, ev) { for (const m of q('SELECT user_id FROM members WHERE server_id=?').all(sid)) push(m.user_id, ev); }
function friendIds(uid) { return q("SELECT CASE WHEN requester=? THEN addressee ELSE requester END AS f FROM friends WHERE status='ok' AND (requester=? OR addressee=?)").all(uid, uid, uid).map((x) => x.f); }
function presence(uid, online) {
  for (const f of friendIds(uid)) push(f, { type: 'fpresence', user_id: uid, online });
  for (const s of q('SELECT server_id FROM members WHERE user_id=?').all(uid)) pushServer(s.server_id, { type: 'presence', server_id: s.server_id, user_id: uid, online });
}
setInterval(() => { for (const set of clients.values()) for (const r of set) r.write(': ping\n\n'); }, 25000).unref();

function msgOut(m) {
  return { id: m.id, channel_id: m.channel_id, user: { id: m.user_id, username: m.username, color: m.color }, content: m.content, created: m.created };
}
const MSG_SQL = 'SELECT m.id,m.channel_id,m.user_id,m.content,m.created,u.username,u.color FROM messages m JOIN users u ON u.id=m.user_id';

// ---------- rotas ----------
const routes = [];
const route = (method, re, fn) => routes.push({ method, re, fn });

route('POST', /^\/api\/register$/, async (req, res, u, b) => {
  const ip = req.socket.remoteAddress;
  if (limited('reg:' + ip, process.env.PRUMO_TEST ? 1000 : 5, 3600000)) return fail(res, 429, 'Demasiados registos. Tenta mais tarde.');
  const username = String(b.username || '').trim(); const pw = String(b.password || '');
  if (!/^[\p{L}\p{N}_.-]{3,20}$/u.test(username)) return fail(res, 400, 'Nome: 3 a 20 letras, números, _ . ou -');
  if (pw.length < 8 || pw.length > 100) return fail(res, 400, 'A palavra-passe precisa de 8 a 100 caracteres.');
  if (b.accept !== true) return fail(res, 400, 'Tens de aceitar as regras e confirmar que tens 13 anos ou mais.');
  if (q('SELECT 1 FROM users WHERE username=?').get(username)) return fail(res, 409, 'Esse nome já existe.');
  const salt = crypto.randomBytes(16).toString('hex');
  const r = q('INSERT INTO users(username,salt,hash,color,created) VALUES(?,?,?,?,?)').run(username, salt, hashPw(pw, salt), COLORS[Math.floor(Math.random() * COLORS.length)], now());
  const uid = Number(r.lastInsertRowid);
  send(res, 200, { ok: true }, startSession(res, uid));
});

route('POST', /^\/api\/login$/, async (req, res, u, b) => {
  const ip = req.socket.remoteAddress; const username = String(b.username || '').trim();
  if (limited('login:' + ip, 15, 600000) || limited('loginu:' + username.toLowerCase(), 8, 600000)) return fail(res, 429, 'Demasiadas tentativas. Espera uns minutos.');
  const row = q('SELECT * FROM users WHERE username=?').get(username);
  const given = Buffer.from(hashPw(String(b.password || ''), row ? row.salt : 'x'.repeat(32)), 'hex');
  const real = row ? Buffer.from(row.hash, 'hex') : Buffer.alloc(64);
  if (!row || !crypto.timingSafeEqual(given, real)) return fail(res, 401, 'Nome ou palavra-passe errados.');
  send(res, 200, { ok: true }, startSession(res, row.id));
});

route('POST', /^\/api\/logout$/, async (req, res) => {
  const tok = cookies(req).sid; if (tok) q('DELETE FROM sessions WHERE token=?').run(tok);
  send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
});

route('GET', /^\/api\/me$/, async (req, res, u) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  const servers = q('SELECT s.id,s.name,s.invite,s.color,m.role FROM members m JOIN servers s ON s.id=m.server_id WHERE m.user_id=? ORDER BY s.id').all(u.id).map((x) => ({ ...x, invite: can(x.id, u.id, 'create_invite') ? x.invite : null }));
  send(res, 200, { user: publicUser(u), servers });
});

const TEMPLATES = {
  own: ['geral'],
  gaming: ['geral', 'jogos', 'clips', 'off-topic'],
  friends: ['geral', 'memes', 'planos', 'fotos'],
  study: ['geral', 'duvidas', 'recursos', 'off-topic'],
  club: ['geral', 'anuncios', 'eventos', 'off-topic'],
  creators: ['geral', 'partilhas', 'feedback', 'off-topic'],
  local: ['geral', 'anuncios', 'eventos', 'off-topic'],
};
const VOICE_DEFAULT = { name: 'Geral', kind: 'voice' };
const SRV_COLORS = ['#FF2D34', '#FF6B3D', '#F5B83D', '#3DDC97', '#3DB8FF', '#8B7BFF', '#E052C0', '#9AA5B1'];
const okName = (n) => n.length >= 2 && n.length <= 40;
route('POST', /^\/api\/servers$/, async (req, res, u, b) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  const name = String(b.name || '').trim();
  if (!okName(name)) return fail(res, 400, 'Nome do servidor: 2 a 40 caracteres.');
  if (q("SELECT COUNT(*) c FROM servers WHERE owner_id=?").get(u.id).c >= 5) return fail(res, 400, 'Máximo de 5 servidores por conta.');
  const base = TEMPLATES[b.template] || TEMPLATES.own; const chans = [...(b.audience === 'community' ? ['regras', ...base.filter((c) => c !== 'regras')] : base), ...(b.template && TEMPLATES[b.template] && b.template !== 'own' ? [VOICE_DEFAULT] : [])];
  const color = SRV_COLORS.includes(b.color) ? b.color : null;
  const sid = makeServer(name, u.id, chans, color);
  send(res, 200, { id: sid });
});
route('PATCH', /^\/api\/servers\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]);
  if (!can(sid, u.id, 'manage_server')) return fail(res, 403, 'Precisas da permissão "Gerir servidor".');
  const cur = q('SELECT name,color,invite FROM servers WHERE id=?').get(sid);
  const name = b.name === undefined ? cur.name : String(b.name).trim();
  if (!okName(name)) return fail(res, 400, 'Nome do servidor: 2 a 40 caracteres.');
  const color = b.color === undefined ? cur.color : (SRV_COLORS.includes(b.color) ? b.color : cur.color);
  q('UPDATE servers SET name=?,color=? WHERE id=?').run(name, color, sid);
  pushServer(sid, { type: 'server_update', server_id: sid, name, color }); send(res, 200, { ok: true });
});
route('POST', /^\/api\/servers\/(\d+)\/invite$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]);
  if (!can(sid, u.id, 'manage_server')) return fail(res, 403, 'Precisas da permissão "Gerir servidor".');
  if (q('SELECT invite FROM servers WHERE id=?').get(sid).invite === 'PRUMO') return fail(res, 400, 'O código do servidor principal não muda.');
  const invite = newInvite(); q('UPDATE servers SET invite=? WHERE id=?').run(invite, sid);
  pushPerm(sid, 'create_invite', { type: 'server_update', server_id: sid, invite }); send(res, 200, { invite });
});
route('PATCH', /^\/api\/channels\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const ch = q('SELECT id,server_id FROM channels WHERE id=?').get(Number(m[1]));
  if (!ch) return fail(res, 404, 'Canal não encontrado.');
  if (!can(ch.server_id, u.id, 'manage_channels')) return fail(res, 403, 'Precisas da permissão "Gerir canais".');
  const kind = q('SELECT kind FROM channels WHERE id=?').get(ch.id).kind; const name = chName(b.name, kind);
  if (!name) return fail(res, 400, 'Nome de canal inválido (2 a 30 caracteres).');
  q('UPDATE channels SET name=? WHERE id=?').run(name, ch.id);
  pushServer(ch.server_id, { type: 'channel_update', server_id: ch.server_id, channel: { id: ch.id, name, kind } }); send(res, 200, { id: ch.id, name });
});

route('POST', /^\/api\/join$/, async (req, res, u, b) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  if (limited('join:' + u.id, 10, 600000)) return fail(res, 429, 'Demasiadas tentativas.');
  const s = q('SELECT id,name FROM servers WHERE invite=?').get(String(b.invite || '').trim().toUpperCase());
  if (!s) return fail(res, 404, 'Convite inválido.');
  if (q('SELECT 1 FROM bans WHERE server_id=? AND user_id=?').get(s.id, u.id)) return fail(res, 403, 'Foste banido deste servidor.');
  if (!roleOf(s.id, u.id)) {
    q('INSERT INTO members(server_id,user_id,role) VALUES(?,?,?)').run(s.id, u.id, 'member');
    pushServer(s.id, { type: 'member_join', server_id: s.id, member: { ...publicUser(u), role: 'member', online: isOnline(u.id) } });
  }
  send(res, 200, { id: s.id });
});

route('POST', /^\/api\/servers\/(\d+)\/leave$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); const role = roleOf(sid, u.id);
  if (!role) return fail(res, 404, 'Não és membro.'); if (role === 'owner') return fail(res, 400, 'O dono não pode sair: apaga o servidor.');
  dropVoiceFromServer(u.id, sid); q('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(sid, u.id);
  q('DELETE FROM members WHERE server_id=? AND user_id=?').run(sid, u.id);
  pushServer(sid, { type: 'member_leave', server_id: sid, user_id: u.id }); push(u.id, { type: 'server_removed', server_id: sid });
  send(res, 200, { ok: true });
});

route('DELETE', /^\/api\/servers\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]);
  if (roleOf(sid, u.id) !== 'owner') return fail(res, 403, 'Só o dono pode apagar.');
  const ids = q('SELECT user_id FROM members WHERE server_id=?').all(sid).map((x) => x.user_id);
  if (q('SELECT invite FROM servers WHERE id=?').get(sid).invite === 'PRUMO') return fail(res, 400, 'O servidor principal não pode ser apagado.');
  q('DELETE FROM servers WHERE id=?').run(sid);
  for (const id of ids) push(id, { type: 'server_removed', server_id: sid });
  send(res, 200, { ok: true });
});

route('GET', /^\/api\/servers\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); const role = roleOf(sid, u.id);
  if (!role) return fail(res, 403, 'Não és membro.');
  const channels = q('SELECT id,name,kind FROM channels WHERE server_id=? ORDER BY id').all(sid);
  const members = q('SELECT u.id,u.username,u.color,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.server_id=? ORDER BY u.username').all(sid)
    .map((x) => ({ ...x, online: isOnline(x.id), tags: q('SELECT role_id FROM member_roles WHERE server_id=? AND user_id=? ORDER BY role_id').all(sid, x.id).map((r) => r.role_id) }));
  const roles = q('SELECT id,name,color,perms,pos,hoist FROM roles WHERE server_id=? ORDER BY pos DESC').all(sid);
  const everyone = q('SELECT everyone FROM servers WHERE id=?').get(sid).everyone;
  const voiceNow = {}; for (const c of channels) if (c.kind === 'voice') voiceNow[c.id] = [...(voice.get(c.id) || [])];
  const reports = can(sid, u.id, 'manage_messages') ? q('SELECT r.id,r.message_id,r.reason,r.content,r.created,r.author_id,a.username author,p.username reporter FROM reports r JOIN users a ON a.id=r.author_id JOIN users p ON p.id=r.reporter_id WHERE r.server_id=? AND r.resolved=0 ORDER BY r.id DESC').all(sid) : [];
  send(res, 200, { role, owner: role === 'owner', perms: permNames(permsOf(sid, u.id)), top: topPos(sid, u.id), everyone, permList: PERMS, channels, members, reports, roles, voice: voiceNow });
});

function chName(raw, kind) {
  let n = String(raw || '').trim();
  if (kind === 'voice') return /^[\p{L}\p{N}_ -]{2,30}$/u.test(n) ? n.replace(/\s+/g, ' ') : null;
  n = n.toLowerCase().replace(/\s+/g, '-'); return /^[\p{L}\p{N}_-]{2,30}$/u.test(n) ? n : null;
}
route('POST', /^\/api\/servers\/(\d+)\/channels$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]);
  if (!can(sid, u.id, 'manage_channels')) return fail(res, 403, 'Precisas da permissão "Gerir canais".');
  const kind = b.kind === 'voice' ? 'voice' : 'text'; const name = chName(b.name, kind);
  if (!name) return fail(res, 400, kind === 'voice' ? 'Canal de voz: 2 a 30 letras, números, espaços ou -' : 'Canal: 2 a 30 letras, números ou -');
  if (q('SELECT COUNT(*) c FROM channels WHERE server_id=?').get(sid).c >= 30) return fail(res, 400, 'Máximo de 30 canais.');
  const r = q('INSERT INTO channels(server_id,name,kind,created) VALUES(?,?,?,?)').run(sid, name, kind, now());
  const ch = { id: Number(r.lastInsertRowid), name, kind };
  pushServer(sid, { type: 'channel_new', server_id: sid, channel: ch }); send(res, 200, ch);
});

route('DELETE', /^\/api\/channels\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const ch = q('SELECT * FROM channels WHERE id=?').get(Number(m[1]));
  if (!ch) return fail(res, 404, 'Canal não existe.'); if (!can(ch.server_id, u.id, 'manage_channels')) return fail(res, 403, 'Precisas da permissão "Gerir canais".');
  if (ch.kind === 'text' && q("SELECT COUNT(*) c FROM channels WHERE server_id=? AND kind='text'").get(ch.server_id).c <= 1) return fail(res, 400, 'Tem de existir pelo menos um canal de texto.');
  dropVoiceChannel(ch.id);
  q('DELETE FROM channels WHERE id=?').run(ch.id); pushServer(ch.server_id, { type: 'channel_delete', server_id: ch.server_id, channel_id: ch.id }); send(res, 200, { ok: true });
});

route('GET', /^\/api\/channels\/(\d+)\/messages$/, async (req, res, u, b, m, url) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const ch = q('SELECT * FROM channels WHERE id=?').get(Number(m[1]));
  if (!ch || !roleOf(ch.server_id, u.id)) return fail(res, 403, 'Sem acesso.');
  const before = Number(url.searchParams.get('before')) || 9e15;
  const rows = q(MSG_SQL + ' WHERE m.channel_id=? AND m.id<? ORDER BY m.id DESC LIMIT 50').all(ch.id, before).reverse();
  send(res, 200, { messages: rows.map(msgOut), more: rows.length === 50 });
});

route('POST', /^\/api\/channels\/(\d+)\/messages$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const ch = q('SELECT * FROM channels WHERE id=?').get(Number(m[1]));
  if (!ch || !roleOf(ch.server_id, u.id)) return fail(res, 403, 'Sem acesso.');
  if (ch.kind === 'voice') return fail(res, 400, 'Este é um canal de voz.');
  if (!can(ch.server_id, u.id, 'send_messages')) return fail(res, 403, 'Não tens permissão para escrever neste servidor.');
  const content = String(b.content || '').replace(/\r/g, '').trim();
  if (!content || content.length > 2000) return fail(res, 400, 'Mensagem: 1 a 2000 caracteres.');
  if (limited('msg:' + u.id, 6, 8000)) return fail(res, 429, 'Estás a escrever depressa demais.');
  const r = q('INSERT INTO messages(channel_id,user_id,content,created) VALUES(?,?,?,?)').run(ch.id, u.id, content, now());
  const msg = msgOut(q(MSG_SQL + ' WHERE m.id=?').get(Number(r.lastInsertRowid)));
  pushServer(ch.server_id, { type: 'message', server_id: ch.server_id, message: msg }); send(res, 200, msg);
});

function msgContext(id) {
  return q('SELECT m.id,m.user_id,m.content,m.channel_id,c.server_id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE m.id=?').get(id);
}
route('DELETE', /^\/api\/messages\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const msg = msgContext(Number(m[1])); if (!msg) return fail(res, 404, 'Não existe.');
  const mine = roleOf(msg.server_id, u.id); if (!mine) return fail(res, 403, 'Sem acesso.');
  const ok = msg.user_id === u.id || can(msg.server_id, u.id, 'manage_messages');
  if (!ok) return fail(res, 403, 'Sem permissão.');
  q('DELETE FROM messages WHERE id=?').run(msg.id);
  pushServer(msg.server_id, { type: 'message_delete', server_id: msg.server_id, channel_id: msg.channel_id, id: msg.id }); send(res, 200, { ok: true });
});

route('POST', /^\/api\/messages\/(\d+)\/report$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const msg = msgContext(Number(m[1])); if (!msg || !roleOf(msg.server_id, u.id)) return fail(res, 404, 'Não existe.');
  if (msg.user_id === u.id) return fail(res, 400, 'Não podes denunciar a tua mensagem.');
  if (limited('rep:' + u.id, 10, 3600000)) return fail(res, 429, 'Demasiadas denúncias.');
  q('INSERT INTO reports(server_id,message_id,reporter_id,author_id,reason,content,created) VALUES(?,?,?,?,?,?,?)').run(msg.server_id, msg.id, u.id, msg.user_id, String(b.reason || '').slice(0, 200), msg.content, now());
  pushPerm(msg.server_id, 'manage_messages', { type: 'report_new', server_id: msg.server_id });
  send(res, 200, { ok: true });
});

route('POST', /^\/api\/reports\/(\d+)\/resolve$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const r = q('SELECT * FROM reports WHERE id=?').get(Number(m[1]));
  if (!r || !can(r.server_id, u.id, 'manage_messages')) return fail(res, 403, 'Sem permissão.');
  q('UPDATE reports SET resolved=1 WHERE id=?').run(r.id); send(res, 200, { ok: true });
});

function modAction(kind) {
  return async (req, res, u, b, m) => {
    if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); const tid = Number(m[2]);
    const mine = roleOf(sid, u.id); const theirs = roleOf(sid, tid);
    if (!mine || !theirs) return fail(res, 404, 'Membro não encontrado.');
    if (tid === u.id) return fail(res, 400, 'Não podes fazer isso a ti.');
    if (!can(sid, u.id, kind)) return fail(res, 403, 'Precisas da permissão "' + (kind === 'ban' ? 'Banir' : 'Expulsar') + ' membros".');
    if (theirs === 'owner' || (mine !== 'owner' && topPos(sid, tid) >= topPos(sid, u.id))) return fail(res, 403, 'Essa pessoa tem uma tag igual ou acima da tua.');
    if (kind === 'ban') q('INSERT OR IGNORE INTO bans(server_id,user_id) VALUES(?,?)').run(sid, tid);
    dropVoiceFromServer(tid, sid); q('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(sid, tid);
    pushServer(sid, { type: 'member_leave', server_id: sid, user_id: tid });
    q('DELETE FROM members WHERE server_id=? AND user_id=?').run(sid, tid); push(tid, { type: 'server_removed', server_id: sid, reason: kind });
    send(res, 200, { ok: true });
  };
}
route('POST', /^\/api\/servers\/(\d+)\/members\/(\d+)\/kick$/, modAction('kick'));
route('POST', /^\/api\/servers\/(\d+)\/members\/(\d+)\/ban$/, modAction('ban'));
// ---------- amigos ----------
function friendList(uid) {
  const row = (f) => ({ id: f.id, username: f.username, color: f.color, online: isOnline(f.id) });
  const U = 'SELECT u.id,u.username,u.color FROM friends f JOIN users u ON u.id=';
  const friends = [...q(U + "(CASE WHEN f.requester=? THEN f.addressee ELSE f.requester END) WHERE f.status='ok' AND (f.requester=? OR f.addressee=?)").all(uid, uid, uid)].map(row).sort((a, b) => (b.online - a.online) || a.username.localeCompare(b.username));
  const incoming = q(U + "f.requester WHERE f.status='pending' AND f.addressee=? ORDER BY f.created").all(uid).map(row);
  const outgoing = q(U + "f.addressee WHERE f.status='pending' AND f.requester=? ORDER BY f.created").all(uid).map(row);
  return { friends, incoming, outgoing };
}
const ping = (...ids) => { for (const i of ids) push(i, { type: 'friends' }); };
route('GET', /^\/api\/friends$/, async (req, res, u) => { if (!u) return fail(res, 401, 'Sem sessão.'); send(res, 200, friendList(u.id)); });
route('POST', /^\/api\/friends$/, async (req, res, u, b) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  if (limited('fr:' + u.id, 20, 3600000)) return fail(res, 429, 'Demasiados pedidos. Tenta mais tarde.');
  const name = String(b.username || '').trim().replace(/^@/, ''); const t = q('SELECT id FROM users WHERE username=? AND salt<>?').get(name, 'x');
  if (!t) return fail(res, 404, 'Não encontrei ninguém com esse nome.');
  if (t.id === u.id) return fail(res, 400, 'Não podes adicionar-te a ti próprio.');
  const ex = q('SELECT requester,status FROM friends WHERE (requester=? AND addressee=?) OR (requester=? AND addressee=?)').get(u.id, t.id, t.id, u.id);
  if (ex) {
    if (ex.status === 'ok') return fail(res, 409, 'Já são amigos.');
    if (ex.requester === u.id) return fail(res, 409, 'Já enviaste um pedido a essa pessoa.');
    q("UPDATE friends SET status='ok' WHERE requester=? AND addressee=?").run(t.id, u.id); ping(u.id, t.id); return send(res, 200, { ok: true, accepted: true });
  }
  q('INSERT INTO friends(requester,addressee,status,created) VALUES(?,?,?,?)').run(u.id, t.id, 'pending', now()); ping(u.id, t.id); send(res, 200, { ok: true });
});
route('POST', /^\/api\/friends\/(\d+)\/accept$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const id = Number(m[1]);
  const r = q("UPDATE friends SET status='ok' WHERE requester=? AND addressee=? AND status='pending'").run(id, u.id);
  if (!r.changes) return fail(res, 404, 'Pedido não encontrado.'); ping(u.id, id); send(res, 200, { ok: true });
});
route('POST', /^\/api\/friends\/(\d+)\/decline$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const id = Number(m[1]);
  q("DELETE FROM friends WHERE status='pending' AND ((requester=? AND addressee=?) OR (requester=? AND addressee=?))").run(id, u.id, u.id, id); ping(u.id, id); send(res, 200, { ok: true });
});
route('DELETE', /^\/api\/friends\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const id = Number(m[1]);
  q("DELETE FROM friends WHERE status='ok' AND ((requester=? AND addressee=?) OR (requester=? AND addressee=?))").run(id, u.id, u.id, id); ping(u.id, id); send(res, 200, { ok: true });
});

// ---------- voz (sinalização WebRTC; o áudio vai direto entre os utilizadores) ----------
const voice = new Map(); // channelId -> Set(userId)
const inVoice = new Map(); // userId -> channelId
const VOICE_MAX = 8;
function voiceBroadcast(cid) {
  const ch = q('SELECT server_id FROM channels WHERE id=?').get(cid); if (!ch) return;
  pushServer(ch.server_id, { type: 'voice', server_id: ch.server_id, channel_id: cid, users: [...(voice.get(cid) || [])] });
}
function leaveVoice(uid) {
  const cid = inVoice.get(uid); if (cid === undefined) return;
  inVoice.delete(uid); const set = voice.get(cid); if (set) { set.delete(uid); if (!set.size) voice.delete(cid); }
  voiceBroadcast(cid);
}
function dropVoiceChannel(cid) { const set = voice.get(cid); if (!set) return; for (const uid of [...set]) inVoice.delete(uid); voice.delete(cid); }
function dropVoiceFromServer(uid, sid) { const cid = inVoice.get(uid); if (cid === undefined) return; const ch = q('SELECT server_id FROM channels WHERE id=?').get(cid); if (!ch || ch.server_id === sid) leaveVoice(uid); }
route('POST', /^\/api\/voice\/(\d+)\/join$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const cid = Number(m[1]);
  const ch = q('SELECT * FROM channels WHERE id=?').get(cid);
  if (!ch || ch.kind !== 'voice' || !roleOf(ch.server_id, u.id)) return fail(res, 403, 'Sem acesso a este canal de voz.');
  if (!can(ch.server_id, u.id, 'connect')) return fail(res, 403, 'Não tens permissão para ligar-te a canais de voz.');
  if (limited('vj:' + u.id, 30, 60000)) return fail(res, 429, 'Estás a entrar e sair depressa demais.');
  if (inVoice.get(u.id) === cid) return send(res, 200, { peers: [...(voice.get(cid) || [])].filter((x) => x !== u.id) });
  if ((voice.get(cid) || new Set()).size >= VOICE_MAX) return fail(res, 409, 'Canal de voz cheio (máximo ' + VOICE_MAX + ').');
  leaveVoice(u.id);
  const peers = [...(voice.get(cid) || [])]; if (!voice.has(cid)) voice.set(cid, new Set()); voice.get(cid).add(u.id); inVoice.set(u.id, cid);
  voiceBroadcast(cid); send(res, 200, { peers });
});
route('POST', /^\/api\/voice\/leave$/, async (req, res, u) => { if (!u) return fail(res, 401, 'Sem sessão.'); leaveVoice(u.id); send(res, 200, { ok: true }); });
route('POST', /^\/api\/voice\/signal$/, async (req, res, u, b) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  const to = Number(b.to); const cid = inVoice.get(u.id);
  if (cid === undefined || inVoice.get(to) !== cid || to === u.id) return fail(res, 403, 'Não estão no mesmo canal de voz.');
  if (!b.data || typeof b.data !== 'object' || !['offer', 'answer', 'candidate'].includes(b.data.kind)) return fail(res, 400, 'Sinal inválido.');
  if (limited('vs:' + u.id, 600, 60000)) return fail(res, 429, 'Demasiados sinais.');
  push(to, { type: 'voice_signal', from: u.id, data: b.data }); send(res, 200, { ok: true });
});

// ---------- tags (cargos) com permissões e hierarquia, como no Discord ----------
const TAG_MAX = 25, TAGS_PER_MEMBER = 10;
const okTagName = (n) => /^[\p{L}\p{N}_ .-]{1,24}$/u.test(n) && n.trim().length > 0;
const okColor = (c) => /^#[0-9a-fA-F]{6}$/.test(c || '');
const tagsChanged = (sid) => pushServer(sid, { type: 'tags_update', server_id: sid });
const cleanPerms = (v) => (Number.isInteger(v) ? v & ALL_PERMS : null);
// só se mexe nos bits de permissão que se tem (o dono tem todos)
const bitsOk = (actor, oldP, newP) => ((newP ^ oldP) & ~actor) === 0;
function needRoles(sid, u, res) { if (!can(sid, u.id, 'manage_roles')) { fail(res, 403, 'Precisas da permissão "Gerir tags".'); return false; } return true; }
const below = (sid, uid, pos) => roleOf(sid, uid) === 'owner' || pos < topPos(sid, uid);
route('POST', /^\/api\/servers\/(\d+)\/tags$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); if (!needRoles(sid, u, res)) return;
  const name = String(b.name || '').trim(); if (!okTagName(name)) return fail(res, 400, 'Tag: 1 a 24 letras, números ou espaços.');
  if (!okColor(b.color)) return fail(res, 400, 'Cor inválida.');
  const perms = b.perms === undefined ? 0 : cleanPerms(b.perms); if (perms === null) return fail(res, 400, 'Permissões inválidas.');
  if (!bitsOk(permsOf(sid, u.id), 0, perms)) return fail(res, 403, 'Não podes dar permissões que tu não tens.');
  if (q('SELECT COUNT(*) c FROM roles WHERE server_id=?').get(sid).c >= TAG_MAX) return fail(res, 400, 'Máximo de ' + TAG_MAX + ' tags.');
  q('UPDATE roles SET pos=pos+1 WHERE server_id=?').run(sid); // a nova tag entra no fundo, logo acima do @everyone
  const r = q('INSERT INTO roles(server_id,name,color,perms,pos,hoist,created) VALUES(?,?,?,?,1,?,?)').run(sid, name, b.color.toUpperCase(), perms, b.hoist ? 1 : 0, now());
  tagsChanged(sid); send(res, 200, { id: Number(r.lastInsertRowid) });
});
route('PATCH', /^\/api\/tags\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const t = q('SELECT * FROM roles WHERE id=?').get(Number(m[1]));
  if (!t || !needRoles(t.server_id, u, res)) { if (!t) fail(res, 404, 'Tag não encontrada.'); return; }
  if (!below(t.server_id, u.id, t.pos)) return fail(res, 403, 'Só podes editar tags abaixo da tua mais alta.');
  const name = b.name === undefined ? t.name : String(b.name).trim(); const color = b.color === undefined ? t.color : b.color;
  if (!okTagName(name) || !okColor(color)) return fail(res, 400, 'Nome ou cor inválidos.');
  const perms = b.perms === undefined ? t.perms : cleanPerms(b.perms); if (perms === null) return fail(res, 400, 'Permissões inválidas.');
  if (!bitsOk(permsOf(t.server_id, u.id), t.perms, perms)) return fail(res, 403, 'Não podes dar ou tirar permissões que tu não tens.');
  const hoist = b.hoist === undefined ? t.hoist : (b.hoist ? 1 : 0);
  q('UPDATE roles SET name=?,color=?,perms=?,hoist=? WHERE id=?').run(name, color.toUpperCase(), perms, hoist, t.id); tagsChanged(t.server_id); send(res, 200, { ok: true });
});
route('DELETE', /^\/api\/tags\/(\d+)$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const t = q('SELECT * FROM roles WHERE id=?').get(Number(m[1]));
  if (!t) return fail(res, 404, 'Tag não encontrada.'); if (!needRoles(t.server_id, u, res)) return;
  if (!below(t.server_id, u.id, t.pos)) return fail(res, 403, 'Só podes apagar tags abaixo da tua mais alta.');
  q('DELETE FROM roles WHERE id=?').run(t.id); tagsChanged(t.server_id); send(res, 200, { ok: true });
});
route('POST', /^\/api\/tags\/(\d+)\/move$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const t = q('SELECT * FROM roles WHERE id=?').get(Number(m[1]));
  if (!t) return fail(res, 404, 'Tag não encontrada.'); if (!needRoles(t.server_id, u, res)) return;
  if (!below(t.server_id, u.id, t.pos)) return fail(res, 403, 'Só podes mover tags abaixo da tua mais alta.');
  const up = b.dir === 'up'; const n = up ? q('SELECT * FROM roles WHERE server_id=? AND pos>? ORDER BY pos ASC LIMIT 1').get(t.server_id, t.pos) : q('SELECT * FROM roles WHERE server_id=? AND pos<? ORDER BY pos DESC LIMIT 1').get(t.server_id, t.pos);
  if (!n) return send(res, 200, { ok: true });
  if (up && !below(t.server_id, u.id, n.pos)) return fail(res, 403, 'Não podes subir acima da tua tag mais alta.');
  q('UPDATE roles SET pos=? WHERE id=?').run(n.pos, t.id); q('UPDATE roles SET pos=? WHERE id=?').run(t.pos, n.id); tagsChanged(t.server_id); send(res, 200, { ok: true });
});
route('PATCH', /^\/api\/servers\/(\d+)\/everyone$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); if (!needRoles(sid, u, res)) return;
  const perms = cleanPerms(b.perms); if (perms === null) return fail(res, 400, 'Permissões inválidas.');
  const cur = q('SELECT everyone FROM servers WHERE id=?').get(sid).everyone;
  if (!bitsOk(permsOf(sid, u.id), cur, perms)) return fail(res, 403, 'Não podes dar ou tirar permissões que tu não tens.');
  q('UPDATE servers SET everyone=? WHERE id=?').run(perms, sid); tagsChanged(sid); send(res, 200, { ok: true });
});
route('POST', /^\/api\/servers\/(\d+)\/members\/(\d+)\/tags$/, async (req, res, u, b, m) => {
  if (!u) return fail(res, 401, 'Sem sessão.'); const sid = Number(m[1]); const tid = Number(m[2]); if (!needRoles(sid, u, res)) return;
  if (!roleOf(sid, tid)) return fail(res, 404, 'Membro não encontrado.');
  const owner = roleOf(sid, u.id) === 'owner';
  if (!owner && tid !== u.id && topPos(sid, tid) >= topPos(sid, u.id)) return fail(res, 403, 'Essa pessoa tem uma tag igual ou acima da tua.');
  const ids = [...new Set((Array.isArray(b.tags) ? b.tags : []).map(Number))];
  if (ids.length > TAGS_PER_MEMBER) return fail(res, 400, 'Máximo de ' + TAGS_PER_MEMBER + ' tags por pessoa.');
  for (const id of ids) if (!q('SELECT 1 FROM roles WHERE id=? AND server_id=?').get(id, sid)) return fail(res, 400, 'Tag inválida.');
  const cur = q('SELECT role_id FROM member_roles WHERE server_id=? AND user_id=?').all(sid, tid).map((x) => x.role_id);
  for (const id of [...ids.filter((x) => !cur.includes(x)), ...cur.filter((x) => !ids.includes(x))]) {
    const r = q('SELECT pos FROM roles WHERE id=?').get(id); if (!r || !below(sid, u.id, r.pos)) return fail(res, 403, 'Só podes dar ou tirar tags abaixo da tua mais alta.');
  }
  q('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(sid, tid);
  for (const id of ids) q('INSERT INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)').run(sid, tid, id);
  tagsChanged(sid); send(res, 200, { ok: true });
});

route('GET', /^\/api\/stream$/, async (req, res, u) => {
  if (!u) return fail(res, 401, 'Sem sessão.');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const was = isOnline(u.id); if (!clients.has(u.id)) clients.set(u.id, new Set()); clients.get(u.id).add(res);
  if (!was) presence(u.id, true);
  req.on('close', () => { const s = clients.get(u.id); if (s) { s.delete(res); if (!s.size) { clients.delete(u.id); leaveVoice(u.id); presence(u.id, false); } } });
});

// ---------- ficheiros estáticos ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403, SEC); return res.end(); }
  const NF = { 'Content-Type': 'text/plain; charset=utf-8', ...SEC };
  if (FLAT && (path.dirname(file) !== __dirname || !WEB_FILES.has(path.basename(file)))) { res.writeHead(404, NF); return res.end('Não encontrado'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, NF); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC }); res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, decodeURIComponent(url.pathname));
  if (req.method !== 'GET' && req.headers['x-prumo'] !== '1') return fail(res, 403, 'Pedido inválido.');
  for (const r of routes) {
    const m = r.method === req.method && url.pathname.match(r.re); if (!m) continue;
    try {
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
      return await r.fn(req, res, authUser(req), body, m, url);
    } catch (e) { if (!res.headersSent) fail(res, e.message === 'big' ? 413 : 400, 'Pedido inválido.'); return; }
  }
  fail(res, 404, 'Não existe.');
});

// servidor inicial da comunidade
if (!q("SELECT 1 FROM servers WHERE invite='PRUMO'").get()) {
  const sys = q('INSERT INTO users(username,salt,hash,color,created) VALUES(?,?,?,?,?)').run('Prumo', 'x', 'x', '#FF2D34', now());
  const sid = makeServer('Prumo', Number(sys.lastInsertRowid), ['geral', 'ajuda', 'sugestoes']);
  q("UPDATE servers SET invite='PRUMO' WHERE id=?").run(sid);
  const first = q('SELECT id FROM channels WHERE server_id=? ORDER BY id LIMIT 1').get(sid);
  q('INSERT INTO messages(channel_id,user_id,content,created) VALUES(?,?,?,?)').run(first.id, Number(sys.lastInsertRowid), 'Bem-vindo ao Prumo! Sê simpático, não faças spam e usa "Denunciar" se vires algo que não devia estar aqui.', now());
}
server.listen(PORT, () => console.log('Prumo Chat em http://localhost:' + PORT));
