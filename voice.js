'use strict';
/* Voz: WebRTC em malha (cada pessoa liga-se diretamente às outras, máx. 8). O servidor só faz a sinalização. */
const V = { cid: null, sid: null, name: '', srv: '', pcs: new Map(), stream: null, muted: false, deaf: false, preMuted: false, speaking: new Set(), ctx: null, meters: new Map(), timer: null, busy: false };
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

function sendSignal(to, data) { api('POST', '/api/voice/signal', { to, data }).catch(() => {}); }

async function joinVoice(cid) {
  if (V.busy) return false; if (V.cid === cid) return true; V.busy = true;
  try {
    if (V.cid) await leaveVoice(true);
    if (!navigator.mediaDevices || !window.RTCPeerConnection) { toast('Este browser não suporta chamadas de voz.'); return false; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }); }
    catch { toast('Preciso de acesso ao microfone. Fora de localhost, só funciona em https.'); return false; }
    let d; try { d = await api('POST', '/api/voice/' + cid + '/join'); } catch (e) { stream.getTracks().forEach((t) => t.stop()); toast(e.message); return false; }
    const ch = S.chans.find((c) => c.id === cid); const srv = S.servers.find((s) => s.id === S.sid);
    Object.assign(V, { cid, sid: S.sid, name: ch ? ch.name : 'Voz', srv: srv ? srv.name : '', stream });
    stream.getAudioTracks().forEach((t) => { t.enabled = !V.muted; });
    ensureCtx(); meter(S.me.id, stream);
    V.timer = setInterval(tickSpeaking, 120);
    for (const uid of d.peers) await makePeer(uid, true);
    renderVoice(); return true;
  } finally { V.busy = false; }
}

function ensureCtx() { if (!V.ctx) { try { V.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } if (V.ctx && V.ctx.state === 'suspended') V.ctx.resume().catch(() => {}); }
function meter(uid, stream) {
  if (!V.ctx) return; try {
    const src = V.ctx.createMediaStreamSource(stream); const an = V.ctx.createAnalyser(); an.fftSize = 512; src.connect(an);
    V.meters.set(uid, { an, src, buf: new Uint8Array(an.fftSize) });
  } catch {}
}
function tickSpeaking() {
  const now = new Set();
  for (const [uid, m] of V.meters) {
    if (uid === S.me.id && V.muted) continue;
    m.an.getByteTimeDomainData(m.buf); let max = 0; for (const v of m.buf) max = Math.max(max, Math.abs(v - 128));
    if (max > 12) now.add(uid);
  }
  if (now.size !== V.speaking.size || [...now].some((x) => !V.speaking.has(x))) { V.speaking = now; renderVoice(); }
}

async function makePeer(uid, initiator) {
  closePeer(uid);
  const pc = new RTCPeerConnection(ICE); const audio = document.createElement('audio'); audio.autoplay = true; audio.muted = V.deaf; audio.setAttribute('playsinline', '');
  const peer = { pc, audio, queue: [] }; V.pcs.set(uid, peer); $('voiceAudio').append(audio);
  for (const t of V.stream.getTracks()) pc.addTrack(t, V.stream);
  pc.onicecandidate = (e) => { if (e.candidate) sendSignal(uid, { kind: 'candidate', candidate: e.candidate.toJSON() }); };
  pc.ontrack = (e) => { audio.srcObject = e.streams[0]; audio.play().catch(() => {}); meter(uid, e.streams[0]); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { toast('A ligação de voz a um participante falhou (pode ser preciso um servidor TURN).'); } renderVoice(); };
  if (initiator) { const o = await pc.createOffer(); await pc.setLocalDescription(o); sendSignal(uid, { kind: 'offer', sdp: o.sdp }); }
  return peer;
}
function closePeer(uid) {
  const p = V.pcs.get(uid); if (!p) return; try { p.pc.close(); } catch {} p.audio.srcObject = null; p.audio.remove(); V.pcs.delete(uid);
  const m = V.meters.get(uid); if (m) { try { m.src.disconnect(); } catch {} V.meters.delete(uid); } V.speaking.delete(uid);
}
async function voiceSignal(ev) {
  if (!V.cid || !V.stream) return; const { from, data } = ev;
  try {
    if (data.kind === 'offer') {
      const p = await makePeer(from, false); await p.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
      for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      const a = await p.pc.createAnswer(); await p.pc.setLocalDescription(a); sendSignal(from, { kind: 'answer', sdp: a.sdp });
    } else if (data.kind === 'answer') {
      const p = V.pcs.get(from); if (p && p.pc.signalingState === 'have-local-offer') { await p.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }); for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {}); }
    } else if (data.kind === 'candidate') {
      const p = V.pcs.get(from); if (!p) return; if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate).catch(() => {}); else p.queue.push(data.candidate);
    }
  } catch {}
}
function voiceEvent(ev) {
  if (ev.server_id === S.sid) { if (ev.users.length) S.voice[ev.channel_id] = ev.users; else delete S.voice[ev.channel_id]; renderChans(); }
  if (V.cid === ev.channel_id) { for (const uid of [...V.pcs.keys()]) if (!ev.users.includes(uid)) closePeer(uid); }
  renderVoice();
}
async function leaveVoice(silent) {
  const was = V.cid; if (was === null) return;
  clearInterval(V.timer); V.timer = null; for (const uid of [...V.pcs.keys()]) closePeer(uid);
  const m = V.meters.get(S.me.id); if (m) { try { m.src.disconnect(); } catch {} V.meters.delete(S.me.id); }
  if (V.stream) V.stream.getTracks().forEach((t) => t.stop());
  V.stream = null; V.cid = null; V.sid = null; V.speaking = new Set();
  try { await api('POST', '/api/voice/leave'); } catch {}
  renderVoice(); if (!silent) renderChans();
}
function toggleMute() { if (V.deaf) return; V.muted = !V.muted; if (V.stream) V.stream.getAudioTracks().forEach((t) => { t.enabled = !V.muted; }); if (V.muted) V.speaking.delete(S.me.id); renderVoice(); }
function toggleDeaf() {
  V.deaf = !V.deaf;
  if (V.deaf) { V.preMuted = V.muted; V.muted = true; } else { V.muted = V.preMuted; }
  if (V.stream) V.stream.getAudioTracks().forEach((t) => { t.enabled = !V.muted; });
  for (const p of V.pcs.values()) p.audio.muted = V.deaf; renderVoice();
}

/* ---------- interface ---------- */
function renderVoice() {
  const bar = $('vbar'); bar.hidden = V.cid === null;
  if (V.cid !== null) {
    const states = [...V.pcs.values()].map((p) => p.pc.connectionState); const ok = !states.length || states.every((s) => s === 'connected');
    $('vbarState').textContent = ok ? 'Voz ligada' : 'A ligar…'; $('vbarState').className = ok ? 'ok' : 'wait';
    $('vbarName').textContent = V.name + ' / ' + V.srv;
    $('vMute').textContent = V.muted ? '🔇' : '🎤'; $('vMute').classList.toggle('off', V.muted); $('vMute').disabled = V.deaf;
    $('vDeaf').textContent = V.deaf ? '🔕' : '🎧'; $('vDeaf').classList.toggle('off', V.deaf);
  }
  if (S.view === 'voice') renderVoiceRoom();
}
function renderVoiceRoom() {
  const box = $('voiceRoom'); box.replaceChildren(); const cid = S.vcid; const ch = S.chans.find((c) => c.id === cid); if (!ch) return;
  const users = S.voice[cid] || []; const here = V.cid === cid;
  const grid = el('div', { class: 'vgrid' });
  for (const uid of users) {
    const m = S.members.find((x) => x.id === uid); if (!m) continue; const a = avatar(m, 84); const sp = V.speaking.has(uid);
    const tile = el('div', { class: 'vtile' + (sp ? ' speaking' : '') }, el('div', { class: 'vav' }, a), el('b', { text: m.username, style: { color: nameColor(m) } }),
      uid === S.me.id && here && V.muted ? el('small', { text: V.deaf ? 'Ensurdecido' : 'Silenciado' }) : null);
    grid.append(tile);
  }
  if (!users.length) box.append(el('div', { class: 'vempty' }, el('h2', { text: '🔊 ' + ch.name }), el('p', { text: 'Ninguém aqui ainda. Entra e chama os teus amigos.' })));
  else box.append(grid);
  const ctl = el('div', { class: 'vctl' });
  if (here) ctl.append(el('button', { class: 'btn' + (V.muted ? ' offb' : ''), text: V.muted ? '🔇 Ativar microfone' : '🎤 Silenciar', disabled: V.deaf, onclick: toggleMute }), el('button', { class: 'btn' + (V.deaf ? ' offb' : ''), text: V.deaf ? '🔕 Ativar som' : '🎧 Ensurdecer', onclick: toggleDeaf }), el('button', { class: 'btn danger', text: 'Sair da chamada', onclick: () => leaveVoice() }));
  else ctl.append(el('button', { class: 'btn primary', text: 'Entrar no canal de voz', onclick: () => joinVoice(cid) }));
  box.append(ctl);
}
$('vMute').onclick = toggleMute; $('vDeaf').onclick = toggleDeaf; $('vLeave').onclick = () => leaveVoice();
$('vbarInfo').onclick = async () => { if (V.cid === null) return; if (S.sid !== V.sid) await openServer(V.sid); openVoice(V.cid); };
