'use strict';
const $ = (id) => document.getElementById(id);
const S = { me: null, servers: [], sid: null, cid: null, chans: [], members: [], role: 'member', reports: [], msgs: [], more: false, unread: new Set(), es: null, cache: {}, roles: [], perms: [], isOwner: false, top: 0, everyone: 0, permList: [], voice: {}, view: 'home', vcid: null, tab: 'online', fr: { friends: [], incoming: [], outgoing: [] } };
const PL = {
  administrator: ['Administrador', 'Tem todas as permissões e ignora restrições. Dá com muito cuidado.'],
  manage_server: ['Gerir servidor', 'Muda o nome, a cor e o código de convite.'],
  manage_roles: ['Gerir tags', 'Cria, edita e atribui tags abaixo da sua mais alta.'],
  manage_channels: ['Gerir canais', 'Cria, renomeia e apaga canais.'],
  kick: ['Expulsar membros', 'Tira pessoas do servidor (podem voltar com o convite).'],
  ban: ['Banir membros', 'Tira pessoas e impede-as de voltar.'],
  manage_messages: ['Gerir mensagens', 'Apaga mensagens de outras pessoas e vê as denúncias.'],
  create_invite: ['Criar convite', 'Vê e partilha o código de convite.'],
  send_messages: ['Enviar mensagens', 'Escreve nos canais de texto.'],
  connect: ['Ligar à voz', 'Entra nos canais de voz.'],
};
const can = (p) => S.isOwner || (S.perms || []).includes(p);
const bit = (p) => 1 << S.permList.indexOf(p);
const hasBit = (mask, p) => (mask & bit(p)) !== 0;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'style') Object.assign(e.style, v); else if (v === false || v == null) continue; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
}
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Prumo': '1' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let data = {}; try { data = await r.json(); } catch {}
  if (!r.ok) { if (r.status === 401 && S.me) location.reload(); throw new Error(data.error || 'Erro ' + r.status); }
  return data;
}
let tt; function toast(t) { const x = $('toast'); x.textContent = t; x.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => x.classList.remove('on'), 2800); }
function avatar(u, size) { const a = el('span', { class: 'av', text: (u.username || '?')[0].toUpperCase() }); a.style.background = u.color; if (size) { a.style.width = a.style.height = size + 'px'; } return a; }
function fmt(ts) { const d = new Date(ts), n = new Date(); const h = d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === n.toDateString() ? 'Hoje ' + h : d.toLocaleDateString('pt-PT') + ' ' + h; }

/* ---------- autenticação ---------- */
let registering = false;
function setAuthMode(reg) {
  registering = reg; $('authBtn').textContent = reg ? 'Criar conta' : 'Entrar';
  $('authSwitch').textContent = reg ? 'Já tens conta? Entrar' : 'Ainda não tens conta? Criar conta';
  $('acceptRow').hidden = !reg; $('fPass').autocomplete = reg ? 'new-password' : 'current-password'; $('authErr').textContent = '';
  $('authSub').textContent = reg ? 'Cria a tua conta em segundos.' : 'Entra na conversa.';
}
$('authSwitch').onclick = () => setAuthMode(!registering);
$('authForm').onsubmit = async (e) => {
  e.preventDefault(); $('authErr').textContent = ''; $('authBtn').disabled = true;
  try {
    await api('POST', registering ? '/api/register' : '/api/login', { username: $('fUser').value, password: $('fPass').value, accept: $('fAccept').checked });
    await boot();
  } catch (er) { $('authErr').textContent = er.message; } finally { $('authBtn').disabled = false; }
};
$('logout').onclick = async () => { try { await api('POST', '/api/logout'); } catch {} location.reload(); };

/* ---------- arranque ---------- */
async function boot() {
  let d; try { d = await api('GET', '/api/me'); } catch { $('auth').hidden = false; $('app').hidden = true; return; }
  S.me = d.user; S.servers = d.servers; $('auth').hidden = true; $('app').hidden = false;
  $('meName').textContent = S.me.username; const old = $('meAv'); const na = avatar(S.me); na.id = 'meAv'; old.replaceWith(na);
  renderRail(); connect();
  await openHome();
}
function connect() {
  if (S.es) S.es.close(); const es = new EventSource('/api/stream'); S.es = es; es.onmessage = (e) => onEvent(JSON.parse(e.data));
  es.onopen = () => { if (S.opened && V.cid !== null) { leaveVoice(true); toast('A ligação caiu e saíste da chamada de voz.'); } if (S.sid && S.cid && S.opened && S.view === 'text') { loadMessages(); } S.opened = true; };
}

/* ---------- servidores ---------- */
function ico(s) { const w = s.name.trim().split(/\s+/); return (w.length > 1 ? w[0][0] + w[1][0] : s.name.slice(0, 2)).toUpperCase(); }
function sc(s) { return s.color || hue(s.id); }
function hue(id) { return 'hsl(' + ((id * 67) % 360) + ',55%,48%)'; }
const chanEl = document.getElementById('chanList');
function renderRail() {
  const r = $('rail'); $('sideBody').append(chanEl); r.replaceChildren();
  r.append(el('button', { class: 'sv home' + (S.sid === null ? ' on' : ''), onclick: openHome }, el('img', { class: 'sico logo', src: 'logo.svg', alt: '', width: 22, height: 22 }), el('span', { class: 'snm', text: 'Início e amigos' })), el('div', { class: 'lbl', text: 'Servidores' }));
  for (const s of S.servers) {
    const on = s.id === S.sid; const ic = el('span', { class: 'sico', text: ico(s) }); ic.style.background = sc(s);
    r.append(el('button', { class: 'sv' + (on ? ' on' : '') + (!on && S.unreadSrv && S.unreadSrv.has(s.id) ? ' unr' : ''), title: s.name, onclick: () => openServer(s.id) }, ic, el('span', { class: 'snm', text: s.name }), el('span', { class: 'udot' })));
    if (on) r.append(chanEl);
  }
  r.append(el('button', { class: 'sv add', onclick: serverModal }, el('span', { class: 'sico', text: '+' }), el('span', { class: 'snm', text: 'Criar ou entrar' })));
}
function showView(v) { $('home').hidden = v !== 'home'; $('main').hidden = v !== 'text'; $('voiceRoom').hidden = v !== 'voice'; S.view = v; }
function setMode(home) {
  showView(home ? 'home' : 'text'); $('homeNav').hidden = !home; chanEl.hidden = home;
  $('btnMembers').hidden = home; if (home) { $('btnReports').hidden = true; $('srvMenu').hidden = true; closeDrop(); document.body.classList.remove('show-mem'); }
  document.body.classList.toggle('is-home', home); if (home) document.body.classList.remove('show-side');
}
async function loadFriends() { try { S.fr = await api('GET', '/api/friends'); } catch {} }
async function openHome() {
  S.sid = null; S.cid = null; setMode(true); $('srvName').textContent = 'Início'; $('cTitle').textContent = 'Amigos'; renderRail();
  await Promise.all([loadFriends(), ...S.servers.map(async (s) => { try { const d = await api('GET', '/api/servers/' + s.id); S.cache[s.id] = d.members; } catch {} })]);
  renderHome();
}
async function frAct(method, url, ok) { try { await api(method, url); if (ok) toast(ok); await loadFriends(); renderHome(); } catch (e) { toast(e.message); } }
function frRow(p, ...btns) { const a = avatar(p); a.append(el('span', { class: 'st' })); return el('div', { class: 'row2' + (p.online ? '' : ' off') }, a, el('div', { class: 'info' }, el('b', { text: p.username }), el('small', { text: p.online ? 'Online' : 'Offline' })), ...btns); }
function renderHome() {
  const hs = $('homeSrv'); hs.replaceChildren();
  for (const s of S.servers) { const b = el('button', { class: 'nav', onclick: () => openServer(s.id) }, el('span', { class: 'si', text: ico(s) }), el('span', { class: 'nm', text: s.name })); b.firstChild.style.background = sc(s); hs.append(b); }
  if (!S.servers.length) hs.append(el('p', { class: 'hint', text: 'Ainda não estás em nenhum servidor.' }));
  const { friends, incoming, outgoing } = S.fr; const box = $('homeList'); box.replaceChildren();
  const pend = incoming.length + outgoing.length; if (S.tab === 'pending' && !pend) S.tab = 'online'; const tab = (id, label, extra) => el('button', { class: 'pill' + (S.tab === id ? ' on' : '') + (id === 'add' ? ' addf' : ''), onclick: () => { S.tab = id; renderHome(); } }, label, extra || null);
  box.append(el('div', { class: 'tabs' }, el('b', { text: 'Amigos' }), tab('online', 'Online'), tab('all', 'Todos'), pend ? tab('pending', 'Pendentes', incoming.length ? el('span', { class: 'bdg', text: String(incoming.length) }) : null) : null, tab('add', 'Adicionar amigo')));
  if (S.tab === 'add') {
    const inp = el('input', { placeholder: 'Nome de utilizador do teu amigo', maxlength: '20', autocomplete: 'off' });
    const go = async () => { const v = inp.value.trim(); if (!v) return; try { const d = await api('POST', '/api/friends', { username: v }); toast(d.accepted ? 'Agora são amigos!' : 'Pedido enviado a ' + v + '.'); inp.value = ''; S.tab = d.accepted ? 'all' : 'pending'; await loadFriends(); renderHome(); } catch (e) { toast(e.message); } };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    box.append(el('div', { class: 'addbox' }, el('h2', { text: 'Adicionar amigo' }), el('p', { text: 'Escreve o nome de utilizador exato da pessoa. Ela recebe o pedido e só passam a ser amigos quando aceitar.' }), el('div', { class: 'addrow' }, inp, el('button', { class: 'btn primary', text: 'Enviar pedido', onclick: go }))));
    return renderSide();
  }
  if (S.tab === 'pending') {
    if (incoming.length) box.append(el('div', { class: 'cnt', text: 'Pedidos recebidos · ' + incoming.length }));
    for (const p of incoming) box.append(frRow(p, el('button', { class: 'btn small primary', text: 'Aceitar', onclick: () => frAct('POST', `/api/friends/${p.id}/accept`, 'Agora são amigos!') }), el('button', { class: 'btn small', text: 'Recusar', onclick: () => frAct('POST', `/api/friends/${p.id}/decline`) })));
    if (outgoing.length) box.append(el('div', { class: 'cnt', text: 'Pedidos enviados · ' + outgoing.length }));
    for (const p of outgoing) box.append(frRow(p, el('button', { class: 'btn small', text: 'Cancelar', onclick: () => frAct('POST', `/api/friends/${p.id}/decline`) })));
    return renderSide();
  }
  const list = S.tab === 'online' ? friends.filter((p) => p.online) : friends;
  box.append(el('div', { class: 'cnt', text: (S.tab === 'online' ? 'Online' : 'Todos os amigos') + ' · ' + list.length }));
  if (!friends.length) box.append(el('div', { class: 'empty' }, el('p', { text: 'Ainda não tens amigos adicionados.' }), el('button', { class: 'btn primary', text: 'Adicionar o primeiro amigo', onclick: () => { S.tab = 'add'; renderHome(); } })));
  else if (!list.length) box.append(el('p', { class: 'empty', text: 'Nenhum amigo online de momento.' }));
  for (const p of list) box.append(frRow(p, el('button', { class: 'icon', title: 'Remover amigo', text: '✕', onclick: () => confirmModal('Remover ' + p.username + ' dos teus amigos?', async () => { await api('DELETE', '/api/friends/' + p.id); await loadFriends(); renderHome(); }) })));
  renderSide();
}
function renderSide() {
  const cards = $('homeCards'); cards.replaceChildren();
  for (const s of S.servers) { const n = (S.cache[s.id] || []); const on = n.filter((m) => m.online).length; const c = el('button', { class: 'scard', onclick: () => openServer(s.id) }, el('span', { class: 'si', text: ico(s) }), el('div', {}, el('b', { text: s.name }), el('small', { text: on + ' online · ' + n.length + ' membros' }))); c.firstChild.style.background = sc(s); cards.append(c); }
  cards.append(el('button', { class: 'btn small', text: 'Criar ou entrar num servidor', onclick: serverModal }));
}
async function openServer(id) {
  S.sid = id; localStorage.setItem('sid', id); const srv = S.servers.find((s) => s.id === id); if (S.unreadSrv) S.unreadSrv.delete(id);
  const d = await api('GET', '/api/servers/' + id); S.cache[id] = d.members; Object.assign(S, { chans: d.channels, members: d.members, role: d.role, reports: d.reports, roles: d.roles || [], voice: d.voice || {}, perms: d.perms || [], isOwner: !!d.owner, top: d.top || 0, everyone: d.everyone || 0, permList: d.permList || [] });
  setMode(false); $('srvName').textContent = srv.name; $('srvMenu').hidden = false; renderRail(); renderChans(); renderMembers(); renderReportsBtn();
  const keep = S.chans.find((c) => c.id === S.cid && c.kind !== 'voice'); await openChannel((keep || S.chans.find((c) => c.kind !== 'voice')).id, true);
}
function chLabel(text, kind) { return el('div', { class: 'lbl' }, el('span', { text }), can('manage_channels') ? el('button', { class: 'icon', text: '+', title: 'Novo canal', onclick: () => newChannelModal(kind) }) : null); }
function renderChans() {
  const l = chanEl; l.replaceChildren(); const texts = S.chans.filter((c) => c.kind !== 'voice'), voices = S.chans.filter((c) => c.kind === 'voice');
  l.append(chLabel('Canais de texto', 'text'));
  for (const c of texts) l.append(el('button', { class: 'nav ch' + (S.view === 'text' && c.id === S.cid ? ' on' : '') + (S.unread.has(c.id) ? ' unread' : ''), onclick: () => openChannel(c.id) }, el('span', { class: 'hash', text: '#' }), el('span', { class: 'nm', text: c.name })));
  if (voices.length || can('manage_channels')) l.append(chLabel('Canais de voz', 'voice'));
  for (const c of voices) {
    l.append(el('button', { class: 'nav ch vc' + (S.view === 'voice' && c.id === S.vcid ? ' on' : ''), onclick: () => openVoice(c.id) }, el('span', { class: 'hash', text: '🔊' }), el('span', { class: 'nm', text: c.name })));
    for (const uid of S.voice[c.id] || []) { const m = S.members.find((x) => x.id === uid); if (!m) continue; const a = avatar(m, 22); l.append(el('div', { class: 'vp' + (V.speaking.has(uid) ? ' speaking' : '') }, a, el('span', { class: 'nm', text: m.username, style: { color: nameColor(m) } }))); }
  }
}
async function openVoice(id) {
  S.vcid = id; showView('voice'); document.body.classList.remove('show-side'); const c = S.chans.find((x) => x.id === id); $('cTitle').textContent = '🔊 ' + c.name; renderChans(); renderVoiceRoom();
  if (V.cid !== id) { await joinVoice(id); renderChans(); renderVoiceRoom(); }
}
function tagsOf(m) { return (m.tags || []).map((id) => S.roles.find((r) => r.id === id)).filter(Boolean).sort((a, b) => b.pos - a.pos); }
function nameColor(m) { const t = tagsOf(m)[0]; return t ? t.color : m.color; }
function topOf(m) { return m.role === 'owner' ? 1e9 : Math.max(0, ...tagsOf(m).map((t) => t.pos)); }
function chips(m, n) { return tagsOf(m).slice(0, n).map((t) => { const c = el('span', { class: 'chip', text: t.name }); c.style.color = t.color; c.style.borderColor = t.color; return c; }); }
function updateComposer() { const ok = can('send_messages'); const c = S.chans.find((x) => x.id === S.cid); $('input').disabled = !ok; $('composer').querySelector('button').disabled = !ok; $('input').placeholder = ok ? 'Escrever em #' + (c ? c.name : '') : 'Não tens permissão para escrever aqui.'; }
async function reloadServerData() {
  if (S.sid === null) return; const sid = S.sid;
  const [d, me] = await Promise.all([api('GET', '/api/servers/' + sid), api('GET', '/api/me')]); if (sid !== S.sid) return;
  S.servers = me.servers; Object.assign(S, { roles: d.roles, members: d.members, reports: d.reports, perms: d.perms, isOwner: !!d.owner, top: d.top, everyone: d.everyone, permList: d.permList }); S.cache[sid] = d.members;
  renderMembers(); renderReportsBtn(); renderChans(); updateComposer(); if (S.view === 'text') renderMsgs(false); if (S.view === 'voice') renderVoiceRoom();
  if (S.settingsOpen) renderSettings();
}
async function openChannel(id, keepSide) {
  S.cid = id; S.unread.delete(id); showView('text'); renderChans(); const cn = S.chans.find((c) => c.id === id).name; $('cTitle').textContent = '# ' + cn; if (!keepSide) document.body.classList.remove('show-side'); updateComposer(); await loadMessages(); $('input').focus({ preventScroll: true });
}
async function loadMessages() {
  const cid = S.cid; const d = await api('GET', `/api/channels/${cid}/messages`); if (cid !== S.cid) return;
  S.msgs = d.messages; S.more = d.more; renderMsgs(true);
}
async function loadOlder() {
  const first = S.msgs[0]; if (!first) return; const box = $('msgs'); const h = box.scrollHeight;
  const d = await api('GET', `/api/channels/${S.cid}/messages?before=${first.id}`); S.msgs = d.messages.concat(S.msgs); S.more = d.more; renderMsgs(false); box.scrollTop = box.scrollHeight - h;
}

/* ---------- mensagens ---------- */
function canDelete(msg) { return msg.user.id === S.me.id || can('manage_messages'); }
function renderMsgs(stick) {
  const box = $('msgs'); const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80; box.replaceChildren();
  if (S.more) box.append(el('button', { class: 'btn small more', text: 'Carregar mensagens anteriores', onclick: loadOlder }));
  let prev = null;
  for (const m of S.msgs) {
    const first = !prev || prev.user.id !== m.user.id || m.created - prev.created > 300000; prev = m;
    const mine = m.user.id === S.me.id; const acts = el('div', { class: 'acts' });
    if (m.user.id !== S.me.id) acts.append(el('button', { class: 'icon', title: 'Denunciar', text: '⚑', onclick: () => reportModal(m) }));
    if (canDelete(m)) acts.append(el('button', { class: 'icon', title: 'Apagar', text: '🗑', onclick: async () => { try { await api('DELETE', '/api/messages/' + m.id); } catch (e) { toast(e.message); } } }));
    const body = el('div', { class: 'body' });
    if (first) body.append(el('div', { class: 'meta' }, mine ? null : el('span', { class: 'who', text: m.user.username, style: { color: (() => { const mm = S.members.find((x) => x.id === m.user.id); return mm ? nameColor(mm) : m.user.color; })() } }), ...(() => { const mm = S.members.find((x) => x.id === m.user.id); return mm ? chips(mm, 2) : []; })(), el('span', { class: 't', text: fmt(m.created) })));
    body.append(el('div', { class: 'bub' }, el('div', { class: 'txt', text: m.content })));
    box.append(el('div', { class: 'm' + (first ? ' first' : '') + (mine ? ' mine' : ''), 'data-id': m.id }, mine ? null : (first ? avatar(m.user) : el('span', { class: 'gap' })), body, acts));
  }
  if (stick || near) box.scrollTop = box.scrollHeight;
}
$('composer').onsubmit = async (e) => {
  e.preventDefault(); const t = $('input').value.trim(); if (!t) return; $('input').value = ''; autoGrow();
  try { await api('POST', `/api/channels/${S.cid}/messages`, { content: t }); } catch (er) { $('input').value = t; toast(er.message); }
};
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
function autoGrow() { const i = $('input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 140) + 'px'; }
$('input').addEventListener('input', autoGrow);

/* ---------- membros ---------- */
function renderMembers() {
  const l = $('memList'); l.replaceChildren(); $('onCount').textContent = '· ' + S.members.filter((x) => x.online).length + ' online';
  const sortN = (a, b) => a.username.localeCompare(b.username); const online = S.members.filter((m) => m.online), offline = S.members.filter((m) => !m.online); const used = new Set(); const groups = [];
  for (const r of S.roles.filter((x) => x.hoist)) { const g = online.filter((m) => !used.has(m.id) && (m.tags || []).includes(r.id)).sort(sortN); g.forEach((m) => used.add(m.id)); if (g.length) groups.push([r.name + ' — ' + g.length, r.color, g]); }
  const rest = online.filter((m) => !used.has(m.id)).sort(sortN); if (rest.length) groups.push(['Online — ' + rest.length, null, rest]);
  if (offline.length) groups.push(['Offline — ' + offline.length, null, offline.sort(sortN)]);
  for (const [title, color, list] of groups) {
    const h = el('h4', { class: 'mgrp', text: title }); if (color) h.style.color = color; l.append(h);
    for (const m of list) { const a = avatar(m); a.append(el('span', { class: 'st' })); l.append(el('button', { class: 'mem' + (m.online ? '' : ' off'), onclick: () => memberModal(m) }, a, el('span', { class: 'nm', text: m.username, style: { color: nameColor(m) } }), m.role === 'owner' ? el('span', { class: 'badge', text: 'dono' }) : null)); }
  }
}
function memberModal(m) {
  const b = [el('h2', { text: m.username }), el('p', { text: (m.online ? 'Online' : 'Offline') + (m.role === 'owner' ? ' · Dono' : '') })];
  const row = el('div', { class: 'row' }); const mine = S.me.id === m.id; const lower = m.role !== 'owner' && (S.isOwner || topOf(m) < S.top);
  if (!mine && lower && can('kick')) row.append(el('button', { class: 'btn', text: 'Expulsar', onclick: () => act(`/api/servers/${S.sid}/members/${m.id}/kick`, 'Expulso.') }));
  if (!mine && lower && can('ban')) row.append(el('button', { class: 'btn danger', text: 'Banir', onclick: () => act(`/api/servers/${S.sid}/members/${m.id}/ban`, 'Banido.') }));
  if (can('manage_roles') && m.role !== 'owner' && (mine || lower)) {
    const sel = new Set(m.tags || []); const wrap = el('div', { class: 'tagpick' });
    const draw = () => wrap.replaceChildren(...S.roles.map((r) => { const ok = S.isOwner || r.pos < S.top; const bt = el('button', { class: 'chip pick' + (sel.has(r.id) ? ' on' : '') + (ok ? '' : ' lock'), type: 'button', title: ok ? '' : 'Esta tag está acima da tua', text: (sel.has(r.id) ? '✓ ' : '') + r.name, onclick: () => { if (!ok) return toast('Só podes dar ou tirar tags abaixo da tua mais alta.'); sel.has(r.id) ? sel.delete(r.id) : sel.add(r.id); draw(); } }); bt.style.color = r.color; bt.style.borderColor = r.color; return bt; }));
    draw(); b.push(el('h3', { class: 'h3b', text: 'Tags' }), S.roles.length ? wrap : el('p', { class: 'hint2', text: 'Cria tags em Definições do servidor.' }));
    if (S.roles.length) row.append(el('button', { class: 'btn primary', text: 'Guardar tags', onclick: () => act(`/api/servers/${S.sid}/members/${m.id}/tags`, 'Tags atualizadas.', { tags: [...sel] }) }));
  } else if (tagsOf(m).length) b.push(el('div', { class: 'tagpick' }, ...chips(m, 6)));
  row.append(el('button', { class: 'btn', text: 'Fechar', onclick: closeModal }));
  show(...b, row);
}
async function act(url, ok, body) { try { await api('POST', url, body || {}); toast(ok); closeModal(); } catch (e) { toast(e.message); } }

/* ---------- modais ---------- */
function show(...kids) { S.settingsOpen = false; $('modalBox').classList.remove('wide'); const b = $('modalBox'); b.replaceChildren(...kids); $('modal').hidden = false; const f = b.querySelector('input,button'); if (f) f.focus(); }
function closeModal() { S.settingsOpen = false; $('modal').hidden = true; }
$('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
const TPL = [['own', 'Criar o meu', '✦'], ['gaming', 'Jogos', '🎮'], ['friends', 'Amigos', '👋'], ['study', 'Grupo de estudo', '📚'], ['club', 'Clube escolar', '🏫'], ['creators', 'Artistas e criadores', '🎨'], ['local', 'Comunidade local', '📍']];
const SW = ['#FF2D34', '#FF6B3D', '#F5B83D', '#3DDC97', '#3DB8FF', '#8B7BFF', '#E052C0', '#9AA5B1'];
function serverModal() { wizStart({}); }
function wizStart(st) {
  show(el('h2', { text: 'Cria o teu servidor' }), el('p', { text: 'O teu servidor é onde tu e os teus amigos convivem. Cria o teu e começa a conversar.' }),
    ...TPL.map(([id, label, ic]) => el('button', { class: 'opt', onclick: () => wizAudience({ ...st, template: id, tplName: label }) }, el('span', { class: 'oi', text: ic }), el('span', { class: 'ol', text: label }), el('span', { text: '›' }))),
    el('h3', { class: 'h3b', text: 'Já tens um convite?' }), el('button', { class: 'btn', text: 'Entrar num servidor', onclick: wizJoin }), el('button', { class: 'link', text: 'Fechar', onclick: closeModal }));
}
function wizJoin() {
  const inv = el('input', { placeholder: 'Código de convite', maxlength: '20', autocomplete: 'off' });
  const go = async () => { try { const d = await api('POST', '/api/join', { invite: inv.value }); await refreshServers(d.id); closeModal(); } catch (e) { toast(e.message); } };
  inv.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  show(el('h2', { text: 'Entrar num servidor' }), el('p', { text: 'Escreve o código de convite que recebeste.' }), inv, el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Entrar', onclick: go }), el('button', { class: 'btn', text: 'Voltar', onclick: () => wizStart({}) })));
}
function wizAudience(st) {
  const pick = (a) => wizName({ ...st, audience: a });
  show(el('h2', { text: 'Este servidor é para quem?' }), el('p', { text: 'Assim configuramos os canais certos para começares.' }),
    el('button', { class: 'opt', onclick: () => pick('community') }, el('span', { class: 'oi', text: '🏘' }), el('span', { class: 'ol', text: 'Para um clube ou comunidade' }), el('span', { text: '›' })),
    el('button', { class: 'opt', onclick: () => pick('friends') }, el('span', { class: 'oi', text: '👥' }), el('span', { class: 'ol', text: 'Para mim e para os meus amigos' }), el('span', { text: '›' })),
    el('p', { class: 'hint2', text: 'Não tens a certeza? Podes saltar esta pergunta.' }),
    el('div', { class: 'row' }, el('button', { class: 'btn', text: 'Voltar', onclick: () => wizStart(st) }), el('button', { class: 'link', text: 'Saltar esta pergunta', onclick: () => pick('') })));
}
function swatches(cur, onPick) {
  const w = el('div', { class: 'swatches' }); const draw = () => { w.replaceChildren(...SW.map((c) => { const b = el('button', { class: 'sw' + (c === cur ? ' on' : ''), type: 'button', title: c, onclick: () => { cur = c; onPick(c); draw(); } }); b.style.background = c; return b; })); }; draw(); return w;
}
function wizName(st) {
  let color = st.color || SW[0]; const nm = el('input', { maxlength: '40', value: st.name || 'Servidor de ' + S.me.username });
  const prev = el('span', { class: 'si big', text: '' }); const upd = () => { prev.style.background = color; prev.textContent = ico({ name: nm.value || '?' }); }; nm.addEventListener('input', upd); upd();
  const go = async () => { try { const d = await api('POST', '/api/servers', { name: nm.value, template: st.template, audience: st.audience, color }); await refreshServers(d.id); closeModal(); } catch (e) { toast(e.message); } };
  nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  show(el('h2', { text: 'Personaliza o teu servidor' }), el('p', { text: 'Dá uma personalidade ao teu servidor com um nome e uma cor. Podes mudar isto mais tarde.' }), el('div', { class: 'center' }, prev), swatches(color, (c) => { color = c; upd(); }),
    el('label', {}, 'Nome do servidor', nm), el('p', { class: 'hint2', text: 'Ao criar um servidor, aceitas as regras da comunidade.' }),
    el('div', { class: 'row' }, el('button', { class: 'btn', text: 'Voltar', onclick: () => wizAudience({ ...st, name: nm.value, color }) }), el('button', { class: 'btn primary', text: 'Criar', onclick: go })));
}
async function refreshServers(openId) { const d = await api('GET', '/api/me'); S.servers = d.servers; renderRail(); if (openId) await openServer(openId); }
function newChannelModal(kind0) {
  let kind = kind0 === 'voice' ? 'voice' : 'text'; const n = el('input', { maxlength: '30', autocomplete: 'off' }); const seg = el('div', { class: 'segs' }); const hint = el('p', { class: 'hint2' });
  const draw = () => { seg.replaceChildren(el('button', { class: 'opt' + (kind === 'text' ? ' sel' : ''), type: 'button', onclick: () => { kind = 'text'; draw(); } }, el('span', { class: 'oi', text: '#' }), el('span', { class: 'ol', text: 'Texto' })), el('button', { class: 'opt' + (kind === 'voice' ? ' sel' : ''), type: 'button', onclick: () => { kind = 'voice'; draw(); } }, el('span', { class: 'oi', text: '🔊' }), el('span', { class: 'ol', text: 'Voz' }))); n.placeholder = kind === 'voice' ? 'Sala de conversa' : 'nome-do-canal'; hint.textContent = kind === 'voice' ? 'Fala por voz com quem entrar. Máximo de 8 pessoas.' : 'Mensagens, ligações e ideias, tudo escrito.'; };
  draw(); const go = async () => { try { await api('POST', `/api/servers/${S.sid}/channels`, { name: n.value, kind }); closeModal(); } catch (e) { toast(e.message); } };
  n.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  show(el('h2', { text: 'Criar canal' }), el('h3', { class: 'h3b', text: 'Tipo de canal' }), seg, hint, el('label', {}, 'Nome do canal', n), el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Criar canal', onclick: go }), el('button', { class: 'btn', text: 'Cancelar', onclick: closeModal })));
}
function copyText(t) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Copiado!'), () => toast('Seleciona o código e copia à mão.')); }
function closeDrop() { $('srvDrop').hidden = true; }
function inviteModal() {
  const srv = S.servers.find((s) => s.id === S.sid); if (!srv.invite) return toast('Não tens permissão para ver o convite.');
  show(el('h2', { text: 'Convidar amigos para ' + srv.name }), el('p', { text: 'Envia este código. Quem o tiver entra em "Entrar num servidor".' }), el('div', { class: 'code', text: srv.invite }),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Copiar código', onclick: () => copyText(srv.invite) }), el('button', { class: 'btn', text: 'Fechar', onclick: closeModal })));
}
/* ---------- Definições do servidor (como no Discord) ---------- */
const SET = { sec: 'tags', sel: null, tab: 'view', draft: null };
function secs() { const s = []; if (can('manage_server')) s.push(['geral', 'Visão geral']); if (can('manage_roles')) s.push(['tags', 'Tags']); if (can('manage_channels')) s.push(['canais', 'Canais']); if (can('create_invite')) s.push(['convites', 'Convites']); return s; }
function settingsModal(sec) { SET.sel = null; SET.draft = null; SET.tab = 'view'; if (sec) SET.sec = sec; renderSettings(); }
function renderSettings() {
  const srv = S.servers.find((s) => s.id === S.sid); const sections = secs(); if (!sections.length) return closeModal(); if (!sections.some((x) => x[0] === SET.sec)) SET.sec = sections[0][0];
  const old = document.querySelector('.setpane'); const keep = old ? old.scrollTop : 0;
  const nav = el('div', { class: 'setnav' }, el('h3', { text: srv.name }), ...sections.map(([id, l]) => el('button', { class: 'snav' + (SET.sec === id ? ' on' : ''), text: l, onclick: () => { SET.sec = id; SET.sel = null; SET.draft = null; renderSettings(); } })), el('button', { class: 'snav close', text: 'Fechar', onclick: closeModal }));
  const pane = el('div', { class: 'setpane' }); ({ geral: paneGeral, tags: paneTags, canais: paneCanais, convites: paneConvites })[SET.sec](pane, srv);
  show(el('div', { class: 'setwrap' }, nav, pane)); $('modalBox').classList.add('wide'); S.settingsOpen = true; pane.scrollTop = keep;
}
function paneGeral(p, srv) {
  let color = srv.color || hue(srv.id); const nm = el('input', { maxlength: '40', value: srv.name });
  p.append(el('h2', { text: 'Visão geral' }), swatches(color, (c) => { color = c; }), el('label', {}, 'Nome do servidor', nm),
    el('button', { class: 'btn primary', text: 'Guardar alterações', onclick: async () => { try { await api('PATCH', '/api/servers/' + S.sid, { name: nm.value, color }); toast('Guardado.'); } catch (e) { toast(e.message); } } }));
  if (S.isOwner && srv.invite !== 'PRUMO') p.append(el('h3', { class: 'h3b', text: 'Zona de perigo' }), el('button', { class: 'btn danger', text: 'Apagar servidor', onclick: () => confirmModal('Apagar este servidor e todas as mensagens?', async () => { await api('DELETE', '/api/servers/' + S.sid); }) }));
}
function paneConvites(p, srv) {
  p.append(el('h2', { text: 'Convites' }), el('p', { class: 'hint2', text: 'Quem tiver este código entra no servidor.' }), el('div', { class: 'code', text: srv.invite || '—' }),
    el('div', { class: 'row' }, el('button', { class: 'btn', text: 'Copiar', onclick: () => copyText(srv.invite) }),
      can('manage_server') && srv.invite !== 'PRUMO' ? el('button', { class: 'btn', text: 'Gerar novo código', onclick: () => confirmModal('O código antigo deixa de funcionar. Continuar?', async () => { await api('POST', `/api/servers/${S.sid}/invite`); toast('Novo código criado.'); }) }) : null));
}
function paneCanais(p) {
  p.append(el('h2', { text: 'Canais' }));
  for (const c of S.chans) {
    const i = el('input', { value: c.name, maxlength: '30' });
    p.append(el('div', { class: 'chrow' }, el('span', { class: 'hash', text: c.kind === 'voice' ? '🔊' : '#' }), i, el('button', { class: 'btn small', text: 'Guardar', onclick: async () => { try { await api('PATCH', '/api/channels/' + c.id, { name: i.value }); toast('Canal renomeado.'); } catch (e) { toast(e.message); } } }),
      (c.kind === 'voice' || S.chans.filter((x) => x.kind !== 'voice').length > 1) ? el('button', { class: 'icon', title: 'Apagar canal', text: '🗑', onclick: () => confirmModal('Apagar o canal ' + (c.kind === 'voice' ? '' : '#') + c.name + '?', async () => { await api('DELETE', '/api/channels/' + c.id); }) }) : null));
  }
  p.append(el('button', { class: 'btn small', text: '+ Novo canal', onclick: () => newChannelModal() }));
}
function paneTags(p) {
  const manageable = (r) => S.isOwner || r.pos < S.top; p.append(el('h2', { text: 'Tags' }), el('p', { class: 'hint2', text: 'As tags dão cor e permissões. Uma pessoa pode ter várias; a de cima na lista decide a cor do nome. Só mexes em tags abaixo da tua mais alta.' }));
  const list = el('div', { class: 'rlist' });
  for (const r of S.roles) {
    const row = el('div', { class: 'rrow' + (SET.sel === r.id ? ' on' : ''), onclick: () => { SET.sel = r.id; SET.draft = null; SET.tab = 'view'; renderSettings(); } }, el('span', { class: 'dot' }), el('span', { class: 'rn', text: r.name }));
    row.firstChild.style.background = r.color;
    if (manageable(r)) for (const [dir, ic] of [['up', '▲'], ['down', '▼']]) row.append(el('button', { class: 'icon mv', title: dir === 'up' ? 'Subir' : 'Descer', text: ic, onclick: async (e) => { e.stopPropagation(); try { await api('POST', `/api/tags/${r.id}/move`, { dir }); await reloadServerData(); } catch (er) { toast(er.message); } } }));
    list.append(row);
  }
  list.append(el('div', { class: 'rrow' + (SET.sel === 'everyone' ? ' on' : ''), onclick: () => { SET.sel = 'everyone'; SET.draft = null; SET.tab = 'perms'; renderSettings(); } }, el('span', { class: 'dot', style: { background: '#9AA5B1' } }), el('span', { class: 'rn', text: '@everyone' })));
  list.append(el('button', { class: 'btn small primary', text: '+ Criar tag', onclick: async () => { try { const d = await api('POST', `/api/servers/${S.sid}/tags`, { name: 'Nova tag', color: '#9AA5B1', perms: 0 }); SET.sel = d.id; SET.draft = null; SET.tab = 'view'; await reloadServerData(); } catch (e) { toast(e.message); } } }));
  const ed = el('div', { class: 'redit' });
  p.append(el('div', { class: 'rwrap' }, list, ed));
  const ev = SET.sel === 'everyone'; const r = ev ? { id: 'everyone', name: '@everyone', color: '#9AA5B1', perms: S.everyone, pos: -1, hoist: 0 } : S.roles.find((x) => x.id === SET.sel);
  if (!r) { ed.append(el('p', { class: 'hint2', text: 'Escolhe uma tag à esquerda, ou cria uma nova.' })); return; }
  const editable = ev || manageable(r); if (!SET.draft || SET.draft.id !== r.id) SET.draft = { id: r.id, name: r.name, color: r.color, hoist: !!r.hoist, perms: r.perms }; const d = SET.draft;
  const tabs = el('div', { class: 'tabs2' }); for (const [id, l] of [['view', 'Visualização'], ['perms', 'Permissões']]) { if (ev && id === 'view') continue; tabs.append(el('button', { class: 'pill' + (SET.tab === id ? ' on' : ''), text: l, onclick: () => { SET.tab = id; renderSettings(); } })); }
  ed.append(el('h3', { class: 'h3b', text: 'Editar tag — ' + r.name }), tabs);
  if (!editable) ed.append(el('p', { class: 'hint2', text: 'Esta tag está acima da tua, por isso só a podes ver.' }));
  if (SET.tab === 'view' && !ev) {
    const prev = el('span', { class: 'chip big', text: d.name || ' ' }); const paint = () => { prev.textContent = d.name || ' '; prev.style.color = d.color; prev.style.borderColor = d.color; }; paint();
    const nm = el('input', { value: d.name, maxlength: '24', disabled: !editable }); nm.addEventListener('input', () => { d.name = nm.value; paint(); });
    const ci = el('input', { type: 'color', value: d.color, class: 'colorin', disabled: !editable }); ci.addEventListener('input', () => { d.color = ci.value.toUpperCase(); paint(); });
    const hc = el('input', { type: 'checkbox', class: 'chk', disabled: !editable }); hc.checked = d.hoist; hc.addEventListener('change', () => { d.hoist = hc.checked; });
    ed.append(el('label', {}, 'Nome da tag', nm), el('label', {}, 'Cor da tag', el('div', { class: 'chrow' }, ci, el('span', { class: 'hint2', text: 'Escolhe qualquer cor' }))), el('label', { class: 'check' }, hc, 'Mostrar as pessoas com esta tag separadas na lista de membros'), prev);
  } else {
    for (const pn of S.permList) {
      const cb = el('input', { type: 'checkbox', class: 'chk' }); cb.checked = hasBit(d.perms, pn); cb.disabled = !editable || !(S.isOwner || (S.perms || []).includes(pn));
      cb.addEventListener('change', () => { d.perms = cb.checked ? d.perms | bit(pn) : d.perms & ~bit(pn); });
      ed.append(el('label', { class: 'permrow' + (cb.disabled ? ' dis' : '') }, el('div', {}, el('b', { text: PL[pn][0] }), el('small', { text: PL[pn][1] })), cb));
    }
  }
  if (editable) ed.append(el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Guardar alterações', onclick: async () => {
    try { if (ev) await api('PATCH', `/api/servers/${S.sid}/everyone`, { perms: d.perms }); else await api('PATCH', '/api/tags/' + r.id, { name: d.name, color: d.color, hoist: d.hoist, perms: d.perms }); SET.draft = null; toast('Guardado.'); await reloadServerData(); } catch (e) { toast(e.message); } } }),
    !ev ? el('button', { class: 'btn danger', text: 'Apagar tag', onclick: () => confirmModal('Apagar a tag "' + r.name + '"?', async () => { await api('DELETE', '/api/tags/' + r.id); SET.sel = null; SET.draft = null; }) }) : null));
}
function openDrop() {
  const d = $('srvDrop'); if (!d.hidden) return closeDrop(); d.replaceChildren();
  const item = (ic, label, fn, danger) => el('button', { class: 'dd' + (danger ? ' danger' : ''), onclick: () => { closeDrop(); fn(); } }, el('span', { text: label }), el('span', { class: 'di', text: ic }));
  const srv = S.servers.find((s) => s.id === S.sid);
  if (srv.invite) d.append(item('👤+', 'Convidar pessoas', inviteModal));
  if (secs().length) d.append(item('⚙', 'Definições do servidor', () => settingsModal()));
  if (can('manage_channels')) d.append(item('+', 'Criar canal', () => newChannelModal()));
  d.append(el('div', { class: 'ddsep' }));
  if (!S.isOwner) d.append(item('↩', 'Sair do servidor', () => confirmModal('Sair deste servidor?', async () => { await api('POST', `/api/servers/${S.sid}/leave`); }), true));
  else if (srv.invite !== 'PRUMO') d.append(item('🗑', 'Apagar servidor', () => confirmModal('Apagar este servidor e todas as mensagens?', async () => { await api('DELETE', '/api/servers/' + S.sid); }), true));
  d.hidden = false;
}
$('sideHead').onclick = (e) => { if (S.sid !== null && !e.target.closest('#srvDrop')) openDrop(); };
document.addEventListener('click', (e) => { if (!e.target.closest('#sideHead')) closeDrop(); });
function confirmModal(text, fn) { show(el('h2', { text: 'Confirmar' }), el('p', { text }), el('div', { class: 'row' }, el('button', { class: 'btn danger', text: 'Sim', onclick: async () => { try { await fn(); closeModal(); } catch (e) { toast(e.message); } } }), el('button', { class: 'btn', text: 'Cancelar', onclick: closeModal }))); }
function reportModal(m) {
  const r = el('input', { placeholder: 'Motivo (opcional)', maxlength: '200' });
  show(el('h2', { text: 'Denunciar mensagem' }), el('p', { text: m.user.username + ': ' + m.content.slice(0, 120) }), r,
    el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Enviar denúncia', onclick: async () => { try { await api('POST', `/api/messages/${m.id}/report`, { reason: r.value }); toast('Denúncia enviada aos moderadores.'); closeModal(); } catch (e) { toast(e.message); } } }), el('button', { class: 'btn', text: 'Cancelar', onclick: closeModal })));
}
function renderReportsBtn() { const n = S.reports.length; $('btnReports').hidden = !can('manage_messages'); $('repCount').textContent = n ? '(' + n + ')' : ''; }
$('btnReports').onclick = () => {
  const kids = [el('h2', { text: 'Denúncias' })];
  if (!S.reports.length) kids.push(el('p', { text: 'Sem denúncias por tratar.' }));
  for (const r of S.reports) kids.push(el('div', { class: 'rep' }, el('b', { text: r.author + ' (denunciado por ' + r.reporter + ')' }), el('q', { text: r.content }), r.reason ? el('p', { text: 'Motivo: ' + r.reason }) : null,
    el('div', { class: 'row' }, el('button', { class: 'btn small', text: 'Apagar mensagem', onclick: async () => { try { await api('DELETE', '/api/messages/' + r.message_id); } catch {} await resolveRep(r.id); } }), el('button', { class: 'btn small', text: 'Ignorar', onclick: () => resolveRep(r.id) }))));
  kids.push(el('button', { class: 'btn', text: 'Fechar', onclick: closeModal })); show(...kids);
};
async function resolveRep(id) { try { await api('POST', `/api/reports/${id}/resolve`); S.reports = S.reports.filter((r) => r.id !== id); renderReportsBtn(); $('btnReports').click(); } catch (e) { toast(e.message); } }

/* ---------- eventos em tempo real ---------- */
function onEvent(ev) {
  if (S.settingsOpen && ev.server_id === S.sid && ['channel_new', 'channel_update', 'channel_delete'].includes(ev.type)) setTimeout(() => { if (S.settingsOpen) settingsModal(); }, 50);
  switch (ev.type) {
    case 'message':
      if (ev.server_id === S.sid && ev.message.channel_id === S.cid) { if (!S.msgs.some((m) => m.id === ev.message.id)) { S.msgs.push(ev.message); renderMsgs(ev.message.user.id === S.me.id); } }
      else if (ev.message.user.id !== S.me.id) { if (ev.server_id === S.sid) { S.unread.add(ev.message.channel_id); renderChans(); } else { (S.unreadSrv = S.unreadSrv || new Set()).add(ev.server_id); renderRail(); } }
      break;
    case 'message_delete': if (ev.channel_id === S.cid) { S.msgs = S.msgs.filter((m) => m.id !== ev.id); renderMsgs(false); } break;
    case 'server_update': { const s = S.servers.find((x) => x.id === ev.server_id); if (s) { if (ev.name !== undefined) s.name = ev.name; if (ev.color !== undefined) s.color = ev.color; if (ev.invite !== undefined) s.invite = ev.invite; renderRail(); if (ev.server_id === S.sid) $('srvName').textContent = s.name; if (S.sid === null) renderHome(); } break; }
    case 'channel_update': if (ev.server_id === S.sid) { const c = S.chans.find((x) => x.id === ev.channel.id); if (c) { c.name = ev.channel.name; renderChans(); if (c.id === S.vcid && S.view === 'voice') $('cTitle').textContent = '🔊 ' + c.name; if (V.cid === c.id) { V.name = c.name; renderVoice(); } if (c.id === S.cid && S.view === 'text') { $('cTitle').textContent = '# ' + c.name; $('input').placeholder = 'Escrever em #' + c.name; } } } break;
    case 'friends': loadFriends().then(() => { if (S.sid === null) renderHome(); }); break;
    case 'fpresence': { const f = S.fr.friends.find((x) => x.id === ev.user_id); if (f) { f.online = ev.online; S.fr.friends.sort((a, b) => (b.online - a.online) || a.username.localeCompare(b.username)); if (S.sid === null) renderHome(); } break; }
    case 'presence': { const m = (S.cache[ev.server_id] || []).find((x) => x.id === ev.user_id); if (m) { m.online = ev.online; if (ev.server_id === S.sid) renderMembers(); if (S.sid === null) renderHome(); } break; }
    case 'member_join': { const c = S.cache[ev.server_id]; if (c && !c.some((m) => m.id === ev.member.id)) c.push(ev.member); if (ev.server_id === S.sid) renderMembers(); if (S.sid === null) renderHome(); break; }
    case 'member_leave': { if (S.cache[ev.server_id]) { const i = S.cache[ev.server_id].findIndex((m) => m.id === ev.user_id); if (i >= 0) S.cache[ev.server_id].splice(i, 1); } if (ev.server_id === S.sid) { S.members = S.cache[ev.server_id]; renderMembers(); } if (S.sid === null) renderHome(); break; }
    case 'channel_new': if (ev.server_id === S.sid) { S.chans.push(ev.channel); renderChans(); } break;
    case 'voice': voiceEvent(ev); break;
    case 'voice_signal': voiceSignal(ev); break;
    case 'tags_update': if (ev.server_id === S.sid) reloadServerData().catch(() => {}); break;
    case 'channel_delete': if (V.cid === ev.channel_id) leaveVoice(true); if (ev.server_id === S.sid) { S.chans = S.chans.filter((c) => c.id !== ev.channel_id); delete S.voice[ev.channel_id]; if (S.cid === ev.channel_id || S.vcid === ev.channel_id) { if (S.vcid === ev.channel_id) S.vcid = null; openChannel(S.chans.find((c) => c.kind !== 'voice').id); } else renderChans(); } break;
    case 'report_new': if (ev.server_id === S.sid) api('GET', '/api/servers/' + S.sid).then((d) => { S.reports = d.reports; renderReportsBtn(); }).catch(() => {}); break;
    case 'server_removed': if (V.sid === ev.server_id) leaveVoice(true); refreshServers().then(() => { if (ev.server_id === S.sid) { openHome(); if (ev.reason) toast(ev.reason === 'ban' ? 'Foste banido de um servidor.' : 'Foste expulso de um servidor.'); } }); break;
  }
}
$('btnMembers').onclick = () => document.body.classList.toggle('show-mem');
$('btnSide').onclick = () => document.body.classList.toggle('show-side');
$('scrim').onclick = () => document.body.classList.remove('show-side', 'show-mem');
$('navHome').onclick = () => document.body.classList.remove('show-side');
$('msgs').addEventListener('click', (e) => {
  document.body.classList.remove('show-mem');
  const row = e.target.closest('.m'); const was = row && row.classList.contains('tap');
  document.querySelectorAll('.m.tap').forEach((x) => x.classList.remove('tap')); if (row && !was && !e.target.closest('.acts')) row.classList.add('tap');
});
boot();

/* ---------- instalar como app ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let installEv = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEv = e; $('installBtn').hidden = false; });
window.addEventListener('appinstalled', () => { installEv = null; $('installBtn').hidden = true; });
$('installBtn').onclick = async () => { if (!installEv) return; installEv.prompt(); try { await installEv.userChoice; } catch {} installEv = null; $('installBtn').hidden = true; };
