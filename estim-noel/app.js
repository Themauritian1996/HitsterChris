/* L'Estim'Noël — moteur multijoueur sans compte (MQTT public, hôte autoritaire) */
(function () {
  'use strict';

  // =========================================================================
  // 1. CONFIG
  // =========================================================================
  const QUESTIONS = window.QUESTIONS || [];
  const AVATARS = ["🎅", "🤶", "🦌", "⛄", "🧝", "🐧", "🍪", "🎁", "🐻‍❄️", "🦊"];
  const BOT_NAMES = ["Lutin Éclair", "Renne Comète", "Bonhomme Olaf", "Mère Noël", "Biscuit Doré", "Pingouin Cool"];
  const BROKERS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];
  const NS = 'estimnoel-qc/v2';
  const params = new URLSearchParams(location.search);
  const BROKER_OVERRIDE = params.get('broker'); // tests uniquement
  const NOEL_CATS = /no[eë]l|qu[ée]bec|montr[ée]al|canada|fiert/i;

  // Identité stable par appareil
  let uid = localStorage.getItem('estimnoel_uid');
  if (!uid) {
    uid = 'u' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    try { localStorage.setItem('estimnoel_uid', uid); } catch (e) {}
  }

  // =========================================================================
  // 2. ÉTAT
  // =========================================================================
  let client = null;
  let brokerIdx = 0;
  let currentRoomCode = null;
  let roomData = null;
  let clockOffset = 0;            // heure hôte - heure locale
  let selectedAvatar = localStorage.getItem('estimnoel_avatar') || AVATARS[0];
  let soundEnabled = true;
  let timerInterval = null;
  let lastRevealKey = null;
  let pendingJoin = null;
  let pendingSubmit = null;
  let wasInRoom = false;
  let autoRevealTimer = null;
  let wakeLock = null;
  const waiters = {};             // topic -> [resolve]

  const stateTopic = c => `${NS}/${c}/state`;
  const actTopic = c => `${NS}/${c}/act`;
  const amHost = () => !!(roomData && roomData.hostId === uid);
  const $ = id => document.getElementById(id);

  // =========================================================================
  // 3. AUDIO
  // =========================================================================
  let audioCtx = null;
  function initAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }
  function tone(freq, start, dur, type, vol) {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, audioCtx.currentTime + start);
    g.gain.setValueAtTime(0.001, audioCtx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(vol, audioCtx.currentTime + start + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + start + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(audioCtx.currentTime + start); o.stop(audioCtx.currentTime + start + dur + 0.03);
  }
  function playChime() {
    if (!soundEnabled) return;
    try { initAudio(); if (!audioCtx) return; [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, i * 0.09, 0.45, 'triangle', 0.18)); } catch (e) {}
  }
  function playLockSound() {
    if (!soundEnabled) return;
    try { initAudio(); if (!audioCtx) return; tone(660, 0, 0.15, 'sine', 0.12); tone(880, 0.08, 0.12, 'sine', 0.1); } catch (e) {}
  }
  function playTick() {
    if (!soundEnabled) return;
    try { initAudio(); if (!audioCtx) return; tone(1200, 0, 0.06, 'square', 0.04); } catch (e) {}
  }

  // =========================================================================
  // 4. UTILITAIRES UI
  // =========================================================================
  function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    const colors = type === 'error' ? 'bg-rose-600/95 border-rose-400 text-white'
      : type === 'success' ? 'bg-emerald-600/95 border-emerald-300 text-white'
      : 'bg-amber-400/95 border-amber-200 text-emerald-950';
    el.className = `px-4 py-3 rounded-2xl border shadow-xl text-sm font-bold text-center animate-pop pointer-events-auto ${colors}`;
    el.textContent = msg;
    $('toast-container').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 3200);
  }
  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function formatNum(num) {
    if (num === undefined || num === null || isNaN(num)) return "—";
    return new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 3 }).format(num);
  }
  function fmtQ(q, n) { return q && q.isYear ? String(Math.round(n)) : formatNum(n); }
  function unitLabel(q) { return q.isYear ? '' : q.unit; }
  function parseGuess(raw) {
    const s = String(raw || '').trim().replace(/[\s  ']/g, '').replace(',', '.');
    if (!/^-?\d*\.?\d+$/.test(s) && !/^-?\d+\.?$/.test(s)) return NaN;
    return parseFloat(s);
  }
  function getQ(id) { return QUESTIONS.find(q => q.id === id) || QUESTIONS[0]; }
  function currentQ() {
    if (!roomData) return null;
    const order = roomData.questionOrder || [];
    return getQ(order[roomData.currentRoundIndex % order.length]);
  }
  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    let c = ""; for (let i = 0; i < 4; i++) c += chars[Math.floor(Math.random() * chars.length)];
    return c;
  }
  function showView(viewId) {
    ['view-loading', 'view-home', 'view-lobby', 'view-question', 'view-reveal', 'view-final'].forEach(id => {
      $(id).classList.toggle('hidden', id !== viewId);
    });
  }
  function inviteUrl() {
    const u = new URL(location.origin + location.pathname);
    u.searchParams.set('room', currentRoomCode);
    if (BROKER_OVERRIDE) u.searchParams.set('broker', BROKER_OVERRIDE); else u.searchParams.set('b', brokerIdx);
    return u.toString();
  }
  function updateUrlRoom(code) {
    try {
      const url = new URL(location.href);
      if (code) { url.searchParams.set('room', code); if (!BROKER_OVERRIDE) url.searchParams.set('b', brokerIdx); }
      else { url.searchParams.delete('room'); url.searchParams.delete('b'); }
      history.replaceState({}, '', url.toString());
    } catch (e) {}
  }
  function setNet(state) {
    const dot = $('net-status').querySelector('.net-dot');
    const label = $('net-label');
    dot.className = 'net-dot ' + (state === 'ok' ? 'bg-emerald-400' : state === 'wait' ? 'bg-amber-400 animate-pulse' : 'bg-rose-500 animate-pulse');
    label.textContent = state === 'ok' ? 'En ligne' : state === 'wait' ? 'Connexion…' : 'Hors ligne';
  }
  async function keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
  }

  // =========================================================================
  // 5. RÉSEAU (MQTT)
  // =========================================================================
  function connectTo(idx) {
    return new Promise((resolve, reject) => {
      const url = BROKER_OVERRIDE || BROKERS[idx];
      const c = mqtt.connect(url, {
        clientId: 'en_' + uid.slice(0, 10) + '_' + Math.random().toString(36).slice(2, 7),
        clean: true, connectTimeout: 6000, reconnectPeriod: 1500, keepalive: 20, resubscribe: true
      });
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; try { c.end(true); } catch (e) {} reject(new Error('timeout')); } }, 7000);
      c.once('connect', () => { if (done) return; done = true; clearTimeout(t); resolve(c); });
      c.on('error', () => {});
    });
  }

  function attachClient(c, idx) {
    if (client && client !== c) { try { client.end(true); } catch (e) {} }
    client = c; brokerIdx = idx;
    setNet('ok');
    c.on('message', onMessage);
    c.on('connect', () => { setNet('ok'); onReconnect(); });
    c.on('reconnect', () => setNet('wait'));
    c.on('offline', () => setNet('down'));
    c.on('close', () => { if (!c.connected) setNet('down'); });
  }

  async function ensureClient(preferred) {
    if (client && client.connected && (preferred == null || preferred === brokerIdx)) return client;
    const order = BROKER_OVERRIDE ? [0] : [preferred == null ? brokerIdx : preferred, 0, 1, 2].filter((v, i, a) => a.indexOf(v) === i);
    for (const idx of order) {
      try { setNet('wait'); const c = await connectTo(idx); attachClient(c, idx); return c; } catch (e) {}
    }
    setNet('down');
    throw new Error('Aucun serveur joignable');
  }

  function waitForTopic(topic, ms) {
    return new Promise(resolve => {
      const t = setTimeout(() => { const l = waiters[topic] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); resolve(null); }, ms);
      const fn = (data) => { clearTimeout(t); resolve(data); };
      (waiters[topic] = waiters[topic] || []).push(fn);
    });
  }

  // Cherche l'état d'une salle (message retenu) ; renvoie null si inexistante
  async function probeRoom(code, ms = 3500) {
    const topic = stateTopic(code);
    const p = waitForTopic(topic, ms);
    client.subscribe(topic, { qos: 1 });
    const data = await p;
    if (code !== currentRoomCode) client.unsubscribe(topic);
    return data;
  }

  function onMessage(topic, payload) {
    let data = null;
    const txt = payload && payload.length ? payload.toString() : '';
    if (txt) { try { data = JSON.parse(txt); } catch (e) { return; } }

    if (waiters[topic] && waiters[topic].length && data) {
      const l = waiters[topic].splice(0); l.forEach(fn => fn(data));
    }
    if (!currentRoomCode) return;

    if (topic === stateTopic(currentRoomCode)) {
      if (!data) { // salle supprimée
        if (!amHost()) { showToast("L'hôte a fermé la salle.", "error"); leaveRoom(true); }
        return;
      }
      if (amHost() && roomData) return; // l'hôte fait autorité localement
      if (roomData && data.rev < roomData.rev && data.hostId === roomData.hostId) return;
      roomData = data;
      if (data.hostNow) clockOffset = data.hostNow - Date.now();
      if (amHost()) { // reprise après rafraîchissement de l'hôte
        clockOffset = 0;
        client.subscribe(actTopic(currentRoomCode), { qos: 1 });
      }
      afterState();
    } else if (topic === actTopic(currentRoomCode) && amHost() && data) {
      handleAction(data);
    }
  }

  function onReconnect() {
    if (!currentRoomCode) return;
    if (amHost() && roomData) publishState();
    flushPending(true);
  }

  // ---- Côté hôte : état autoritaire --------------------------------------
  function publishState() {
    if (!roomData || !client) return;
    roomData.rev = (roomData.rev || 0) + 1;
    roomData.hostNow = Date.now();
    client.publish(stateTopic(currentRoomCode), JSON.stringify(roomData), { qos: 1, retain: true });
    afterState();
  }

  function handleAction(a) {
    if (!roomData || !a || !a.type) return;
    const players = roomData.players = roomData.players || {};
    if (a.type === 'join' && a.player && a.player.id) {
      const prev = players[a.player.id];
      const name = String(a.player.name || '').slice(0, 20) || 'Lutin';
      const avatar = AVATARS.includes(a.player.avatar) ? a.player.avatar : AVATARS[0];
      if (prev && prev.name === name && prev.avatar === avatar) { publishState(); return; }
      players[a.player.id] = { id: a.player.id, name, avatar, isBot: false, joinedAt: prev ? prev.joinedAt : Date.now() };
      publishState();
    } else if (a.type === 'submit') {
      const p = players[a.playerId];
      if (!p || roomData.status !== 'question' || a.round !== roomData.currentRoundIndex) { publishState(); return; }
      roomData.submissions = roomData.submissions || {};
      if (!roomData.submissions[a.playerId] && !isTimeUp() && isFinite(a.value)) {
        roomData.submissions[a.playerId] = { value: Number(a.value), submittedAt: Date.now() };
      }
      publishState();
      maybeAutoReveal();
    } else if (a.type === 'leave') {
      if (players[a.playerId]) {
        delete players[a.playerId];
        if (roomData.submissions) delete roomData.submissions[a.playerId];
        publishState();
        maybeAutoReveal();
      }
    }
  }

  // ---- Côté joueur : envoi d'actions (avec relance automatique) ----------
  function sendAction(a) {
    if (amHost()) { handleAction(a); return; }
    if (client && client.connected) client.publish(actTopic(currentRoomCode), JSON.stringify(a), { qos: 1 });
  }

  function flushPending(force) {
    if (!roomData || !currentRoomCode) return;
    if (pendingJoin) {
      if (roomData.players && roomData.players[uid]) pendingJoin = null;
      else if (force || Date.now() - pendingJoin.sentAt > 2500) { pendingJoin.sentAt = Date.now(); sendAction({ type: 'join', player: pendingJoin.player }); }
    }
    if (pendingSubmit) {
      const subs = roomData.submissions || {};
      if (subs[uid] || roomData.status !== 'question' || roomData.currentRoundIndex !== pendingSubmit.round) pendingSubmit = null;
      else if (force || Date.now() - pendingSubmit.sentAt > 2500) { pendingSubmit.sentAt = Date.now(); sendAction({ type: 'submit', playerId: uid, round: pendingSubmit.round, value: pendingSubmit.value }); }
    }
  }
  setInterval(() => flushPending(false), 1000);

  // =========================================================================
  // 6. SALLES : CRÉER / REJOINDRE / QUITTER
  // =========================================================================
  function readName() { return $('input-player-name').value.trim().slice(0, 20); }

  async function createRoom() {
    const isTv = $('chk-tv-mode').checked;
    const name = readName();
    if (!isTv && !name) { showToast("Entre ton prénom pour créer la salle !", "error"); return; }
    const btn = $('btn-create-room'); btn.disabled = true;
    try {
      await ensureClient();
      let code = generateRoomCode();
      for (let i = 0; i < 3; i++) { if (!(await probeRoom(code, 900))) break; code = generateRoomCode(); }
      const players = {};
      if (!isTv) players[uid] = { id: uid, name, avatar: selectedAvatar, isBot: false, joinedAt: Date.now() };
      roomData = {
        code, hostId: uid, tvMode: isTv, status: 'lobby', rev: 0,
        shuffleQuestions: true, autoReveal: true, timerSeconds: 0, themes: 'all',
        questionOrder: QUESTIONS.map(q => q.id), currentRoundIndex: 0, roundStartedAt: 0,
        players, submissions: {}, winnersOrder: [], scores: {}, usedQuestionIds: [], finalShown: false,
        lastRoundResult: null, createdAt: Date.now()
      };
      enterRoom(code);
      client.subscribe(actTopic(code), { qos: 1 });
      publishState();
      showToast(`Salle ${code} créée !`, "success");
    } catch (e) {
      console.error(e); showToast("Impossible de joindre le serveur. Vérifie ta connexion Internet.", "error");
    } finally { btn.disabled = false; }
  }

  async function joinRoom() {
    const name = readName();
    const code = $('input-room-code').value.trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (!name) { showToast("Entre ton prénom d'abord !", "error"); return; }
    if (code.length !== 4) { showToast("Le code de salle doit contenir 4 lettres.", "error"); return; }
    const btn = $('btn-join-room'); btn.disabled = true; btn.textContent = '🔎 Recherche de la salle…';
    try {
      const data = await findRoom(code);
      if (!data) { showToast(`La salle « ${code} » est introuvable.`, "error"); return; }
      roomData = data;
      if (data.hostNow) clockOffset = data.hostNow - Date.now();
      enterRoom(code);
      pendingJoin = { player: { id: uid, name, avatar: selectedAvatar }, sentAt: 0 };
      flushPending(true);
      afterState();
      showToast(`Bienvenue dans la salle ${code} !`, "success");
    } catch (e) {
      console.error(e); showToast("Impossible de joindre le serveur. Vérifie ta connexion Internet.", "error");
    } finally { btn.disabled = false; btn.textContent = '🎁 Rejoindre la partie'; }
  }

  async function findRoom(code) {
    const hinted = parseInt(params.get('b'), 10);
    const order = BROKER_OVERRIDE ? [0] : [isNaN(hinted) ? brokerIdx : hinted, 0, 1, 2].filter((v, i, a) => a.indexOf(v) === i && v >= 0 && v < BROKERS.length);
    for (const idx of order) {
      try { await ensureClient(idx); } catch (e) { continue; }
      if (brokerIdx !== idx && !BROKER_OVERRIDE) continue;
      const data = await probeRoom(code, 3500);
      if (data) return data;
    }
    return null;
  }

  function enterRoom(code) {
    currentRoomCode = code;
    client.subscribe(stateTopic(code), { qos: 1 });
    updateUrlRoom(code);
    try { localStorage.setItem('estimnoel_last', JSON.stringify({ code, b: brokerIdx })); } catch (e) {}
    const badge = $('header-room-badge'); badge.classList.remove('hidden'); badge.querySelector('span').textContent = code;
    $('btn-open-order').classList.remove('hidden'); $('btn-open-order').classList.add('flex');
    $('btn-leave-room').classList.remove('hidden');
    keepAwake();
  }

  function leaveRoom(silent) {
    if (!silent && currentRoomCode) {
      if (amHost()) {
        if (!confirm("Tu es l'hôte : quitter fermera la salle pour tout le monde. Continuer ?")) return;
        client.publish(stateTopic(currentRoomCode), '', { qos: 1, retain: true });
      } else if (roomData && roomData.players && roomData.players[uid]) {
        if (!confirm("Quitter la partie ?")) return;
        sendAction({ type: 'leave', playerId: uid });
      }
    }
    if (client && currentRoomCode) { client.unsubscribe(stateTopic(currentRoomCode)); client.unsubscribe(actTopic(currentRoomCode)); }
    clearInterval(timerInterval); clearTimeout(autoRevealTimer);
    currentRoomCode = null; roomData = null; lastRevealKey = null; pendingJoin = null; pendingSubmit = null; wasInRoom = false;
    updateUrlRoom(null);
    try { localStorage.removeItem('estimnoel_last'); } catch (e) {}
    $('header-room-badge').classList.add('hidden');
    $('btn-open-order').classList.add('hidden'); $('btn-open-order').classList.remove('flex');
    $('btn-leave-room').classList.add('hidden');
    $('modal-order').classList.add('hidden');
    document.body.classList.remove('tv-mode');
    showView('view-home');
  }

  // =========================================================================
  // 7. ACTIONS DE JEU (HÔTE)
  // =========================================================================
  function buildOrder() {
    const shuffle = roomData.shuffleQuestions;
    let pool = QUESTIONS.slice();
    if (roomData.themes === 'noel') {
      const fav = pool.filter(q => NOEL_CATS.test(q.category));
      const rest = pool.filter(q => !NOEL_CATS.test(q.category));
      pool = fav.concat(rest);
    }
    const used = new Set(roomData.usedQuestionIds || []);
    const shuf = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    let fresh = pool.filter(q => !used.has(q.id));
    let old = pool.filter(q => used.has(q.id));
    if (shuffle) {
      if (roomData.themes === 'noel') {
        const ff = shuf(fresh.filter(q => NOEL_CATS.test(q.category))), fr = shuf(fresh.filter(q => !NOEL_CATS.test(q.category)));
        // ~70 % Noël/Québec en début de partie, mélangé avec le reste
        fresh = []; while (ff.length || fr.length) { const pick = ff.length && (!fr.length || Math.random() < 0.7) ? ff : fr; fresh.push(pick.shift()); }
      } else shuf(fresh);
      shuf(old);
    } else { fresh.sort((a, b) => a.id - b.id); old.sort((a, b) => a.id - b.id); }
    return fresh.concat(old).map(q => q.id);
  }

  function botSubmissions(qId) {
    const q = getQ(qId); const subs = {};
    Object.values(roomData.players || {}).filter(p => p.isBot).forEach((bot, idx) => {
      const raw = q.answer * (0.65 + Math.random() * 0.7);
      const value = q.isYear ? Math.round(q.answer + (Math.random() - 0.5) * 60) : (q.answer < 100 ? Math.round(raw * 10) / 10 : Math.round(raw));
      subs[bot.id] = { value, submittedAt: Date.now() + 1000 + idx * 300 };
    });
    return subs;
  }

  function addBotPlayer() {
    if (!amHost()) return;
    const existing = Object.values(roomData.players || {}).filter(p => p.isBot).length;
    const id = `bot_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const name = BOT_NAMES[existing % BOT_NAMES.length] + (existing >= BOT_NAMES.length ? ` ${existing + 1}` : '');
    const avatar = AVATARS[(existing + 2) % AVATARS.length];
    roomData.players[id] = { id, name, avatar, isBot: true, joinedAt: Date.now() };
    publishState();
  }

  function kickPlayer(id) {
    if (!amHost() || !roomData.players[id]) return;
    const p = roomData.players[id];
    if (!confirm(`Retirer ${p.name} de la partie ?`)) return;
    delete roomData.players[id];
    if (roomData.submissions) delete roomData.submissions[id];
    publishState();
    maybeAutoReveal();
  }

  function startGame() {
    if (!amHost()) return;
    if (Object.keys(roomData.players || {}).length === 0) { showToast("Ajoutez au moins un joueur avant de lancer !", "error"); return; }
    roomData.shuffleQuestions = $('opt-shuffle').checked;
    roomData.autoReveal = $('opt-autoreveal').checked;
    roomData.timerSeconds = parseInt($('opt-timer').value, 10) || 0;
    roomData.themes = $('opt-category').value;
    roomData.questionOrder = buildOrder();
    roomData.currentRoundIndex = 0;
    roomData.roundStartedAt = Date.now();
    roomData.status = 'question';
    roomData.winnersOrder = [];
    roomData.scores = {};
    roomData.finalShown = false;
    roomData.lastRoundResult = null;
    roomData.submissions = botSubmissions(roomData.questionOrder[0]);
    publishState();
  }

  function isTimeUp() {
    if (!roomData || !roomData.timerSeconds || !roomData.roundStartedAt) return false;
    return (Date.now() + clockOffset - roomData.roundStartedAt) / 1000 >= roomData.timerSeconds + 0.5;
  }

  function maybeAutoReveal() {
    if (!amHost() || roomData.status !== 'question' || !roomData.autoReveal) return;
    const players = Object.values(roomData.players || {});
    const subs = roomData.submissions || {};
    if (players.length && players.every(p => subs[p.id])) {
      clearTimeout(autoRevealTimer);
      const round = roomData.currentRoundIndex;
      autoRevealTimer = setTimeout(() => { if (roomData && roomData.status === 'question' && roomData.currentRoundIndex === round) revealAnswer(); }, 1600);
    }
  }

  function revealAnswer() {
    if (!amHost() || roomData.status !== 'question') return;
    clearTimeout(autoRevealTimer);
    const q = currentQ();
    const players = roomData.players || {};
    const subs = roomData.submissions || {};
    const winnersOrder = (roomData.winnersOrder || []).slice();
    const winnerIds = new Set(winnersOrder.map(w => w.playerId));

    const rankings = Object.entries(subs).filter(([pid]) => players[pid]).map(([pid, s]) => ({
      playerId: pid, name: players[pid].name, avatar: players[pid].avatar,
      guess: s.value, diff: Math.abs(s.value - q.answer), submittedAt: s.submittedAt || 0,
      isFunMode: winnerIds.has(pid)
    })).sort((a, b) => a.diff !== b.diff ? a.diff - b.diff : a.submittedAt - b.submittedAt);

    // --- Points de la manche : seuls les joueurs encore en lice comptent ---
    // Le plus précis reçoit N points (N = joueurs en lice), le 2e N-1 ... le dernier 1. Sans réponse : 0.
    const scores = roomData.scores = roomData.scores || {};
    const eligibleIds = Object.keys(players).filter(pid => !winnerIds.has(pid));
    const N = eligibleIds.length;
    const eligibleRanked = rankings.filter(r => !r.isFunMode);
    const gained = {};
    eligibleRanked.forEach((r, i) => { gained[r.playerId] = N - i; r.roundRank = i + 1; });
    rankings.forEach(r => { r.points = r.isFunMode ? null : (gained[r.playerId] || 0); });
    eligibleIds.forEach(pid => { scores[pid] = (scores[pid] || 0) + (gained[pid] || 0); });

    const roundPos = pid => { const i = eligibleRanked.findIndex(r => r.playerId === pid); return i < 0 ? 1e9 : i; };
    const standings = eligibleIds.map(pid => ({
      playerId: pid, name: players[pid].name, avatar: players[pid].avatar,
      total: scores[pid] || 0, gained: gained[pid] || 0
    })).sort((a, b) => b.total - a.total || roundPos(a.playerId) - roundPos(b.playerId) || (players[a.playerId].joinedAt - players[b.playerId].joinedAt));

    const bestEligible = eligibleRanked[0] || null;   // le plus précis parmi les joueurs en lice
    const bestOverall = rankings[0] || null;
    let honorableMention = null;
    if (bestOverall && bestOverall.isFunMode && (!bestEligible || bestOverall.diff < bestEligible.diff)) honorableMention = bestOverall;

    // Gagnant du tour de cadeau = meneur au cumul (si au moins une réponse en lice cette manche)
    let winner = null, winnerRank = null;
    if (bestEligible && standings.length && standings[0].total > 0) {
      const lead = standings[0];
      const sub = rankings.find(r => r.playerId === lead.playerId);
      winner = { playerId: lead.playerId, name: lead.name, avatar: lead.avatar, total: lead.total, gained: lead.gained,
        guess: sub ? sub.guess : null, diff: sub ? sub.diff : null, mostPrecise: bestEligible.playerId === lead.playerId };
      winnersOrder.push({ playerId: lead.playerId, name: lead.name, avatar: lead.avatar, roundIndex: roomData.currentRoundIndex,
        questionId: q.id, total: lead.total, autoAssigned: false });
      winnerRank = winnersOrder.length;
    }
    roomData.usedQuestionIds = Array.from(new Set((roomData.usedQuestionIds || []).concat(q.id)));
    roomData.status = 'reveal';
    roomData.winnersOrder = winnersOrder;
    roomData.lastRoundResult = { questionId: q.id, roundIndex: roomData.currentRoundIndex, winner, winnerRank, bestPrecise: bestEligible, honorableMention, rankings, standings };
    publishState();
  }

  function remainingEligible() {
    const ids = new Set((roomData.winnersOrder || []).map(w => w.playerId));
    return Object.values(roomData.players || {}).filter(p => !ids.has(p.id));
  }

  function goNextQuestion() {
    roomData.currentRoundIndex += 1;
    roomData.roundStartedAt = Date.now();
    roomData.status = 'question';
    roomData.lastRoundResult = null;
    roomData.submissions = botSubmissions(currentQ().id);
    publishState();
  }

  function nextRound() {
    if (!amHost()) return;
    const remaining = remainingEligible();
    const playersCount = Object.keys(roomData.players || {}).length;
    if (!roomData.finalShown && remaining.length <= 1 && playersCount > 0) {
      if (remaining.length === 1) {
        const last = remaining[0];
        roomData.winnersOrder.push({ playerId: last.id, name: last.name, avatar: last.avatar, roundIndex: roomData.currentRoundIndex, total: (roomData.scores || {})[last.id] || 0, autoAssigned: true });
      }
      roomData.status = 'final';
      roomData.finalShown = true;
      publishState();
      return;
    }
    goNextQuestion();
  }

  function skipQuestion() {
    if (!amHost() || roomData.status !== 'question') return;
    // Remplace la question courante par la dernière de la file, sans compter de manche
    const order = roomData.questionOrder;
    const i = roomData.currentRoundIndex % order.length;
    const [cur] = order.splice(i, 1); order.push(cur);
    roomData.roundStartedAt = Date.now();
    roomData.submissions = botSubmissions(currentQ().id);
    publishState();
    showToast("Nouvelle question !", "info");
  }

  function continueFun() { if (!amHost()) return; roomData.finalShown = true; goNextQuestion(); }
  function showFinal() { if (!amHost()) return; roomData.status = 'final'; publishState(); }
  function restartGame() {
    if (!amHost()) return;
    Object.assign(roomData, { status: 'lobby', currentRoundIndex: 0, submissions: {}, winnersOrder: [], scores: {}, lastRoundResult: null, finalShown: false });
    publishState();
  }

  function submitGuess() {
    if (!roomData || roomData.status !== 'question') return;
    const input = $('input-guess');
    let num = parseGuess(input.value);
    const cq = currentQ();
    if (cq && cq.answer < 0 && num > 0) num = -num; // clavier iPhone sans signe « − »
    if (isNaN(num)) { showToast("Entre un nombre valide !", "error"); return; }
    if (isTimeUp()) { showToast("Trop tard, le temps est écoulé !", "error"); return; }
    playLockSound();
    if (navigator.vibrate) navigator.vibrate(40);
    input.value = ''; $('guess-preview').textContent = '';
    pendingSubmit = { round: roomData.currentRoundIndex, value: num, sentAt: 0 };
    flushPending(true);
    renderRoomState();
  }

  // =========================================================================
  // 8. RENDU
  // =========================================================================
  function afterState() {
    if (!roomData) return;
    const meIn = !!(roomData.players && roomData.players[uid]);
    if (meIn) wasInRoom = true;
    else if (wasInRoom && !pendingJoin && !amHost()) {
      showToast("Tu as été retiré de la partie par l'hôte.", "error");
      leaveRoom(true); return;
    }
    flushPending(false);
    renderRoomState();
    if (amHost()) maybeAutoReveal();
  }

  function renderRoomState() {
    if (!roomData) return;
    const isHost = amHost();
    const playersArr = Object.values(roomData.players || {}).sort((a, b) => a.joinedAt - b.joinedAt);
    const winnersOrder = roomData.winnersOrder || [];
    const winnerIds = new Set(winnersOrder.map(w => w.playerId));
    document.body.classList.toggle('tv-mode', isHost && !!roomData.tvMode);

    $('order-count-badge').textContent = winnersOrder.length;
    renderOrderDrawer(playersArr, winnersOrder, winnerIds);

    if (roomData.status !== 'question') clearInterval(timerInterval);
    if (roomData.status === 'lobby') { showView('view-lobby'); renderLobby(isHost, playersArr); }
    else if (roomData.status === 'question') { showView('view-question'); renderQuestion(isHost, playersArr, winnersOrder, winnerIds); }
    else if (roomData.status === 'reveal') { showView('view-reveal'); renderReveal(isHost, playersArr); }
    else if (roomData.status === 'final') { showView('view-final'); renderFinal(isHost, winnersOrder); }
  }

  function renderLobby(isHost, playersArr) {
    $('lobby-room-code').textContent = roomData.code;
    $('lobby-player-count').textContent = playersArr.length;
    const qr = $('qrcode-container');
    const url = inviteUrl();
    if (qr.dataset.url !== url) {
      qr.innerHTML = ''; qr.dataset.url = url;
      if (typeof QRCode !== 'undefined') new QRCode(qr, { text: url, width: 176, height: 176, colorDark: "#071d18", colorLight: "#ffffff", correctLevel: QRCode.CorrectLevel.M });
      else qr.innerHTML = `<span class="text-xs text-emerald-950 font-mono p-2">${escapeHtml(roomData.code)}</span>`;
    }
    const list = $('lobby-players-list');
    if (!playersArr.length) {
      list.innerHTML = `<p class="text-sm text-emerald-300/70 italic py-4 text-center">Aucun joueur pour l'instant — scannez le code QR !</p>`;
    } else {
      list.innerHTML = playersArr.map(p => `
        <div class="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-emerald-950/70 border border-emerald-800/60">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-2xl">${escapeHtml(p.avatar)}</span>
            <span class="font-bold text-white text-sm truncate">${escapeHtml(p.name)}${p.id === uid ? ' <span class="text-emerald-400/80 font-semibold">(toi)</span>' : ''}</span>
            ${p.id === roomData.hostId ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 font-bold">Hôte</span>' : ''}
            ${p.isBot ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/30 text-indigo-200 font-bold">Bot</span>' : ''}
          </div>
          ${isHost && p.id !== uid ? `<button data-kick="${escapeHtml(p.id)}" class="text-xs px-2 py-1 rounded-lg text-rose-300 hover:bg-rose-950/60 font-bold">Retirer</button>` : '<span class="text-emerald-400 text-xs font-bold">Prêt ✓</span>'}
        </div>`).join('');
      list.querySelectorAll('[data-kick]').forEach(b => b.addEventListener('click', () => kickPlayer(b.dataset.kick)));
    }
    $('lobby-host-controls').classList.toggle('hidden', !isHost);
    $('lobby-guest-wait').classList.toggle('hidden', isHost);
    $('btn-add-bot').classList.toggle('hidden', !isHost);
    if (isHost) {
      $('opt-shuffle').checked = !!roomData.shuffleQuestions;
      $('opt-autoreveal').checked = roomData.autoReveal !== false;
      $('opt-timer').value = String(roomData.timerSeconds || 0);
      $('opt-category').value = roomData.themes || 'all';
    }
  }

  function renderQuestion(isHost, playersArr, winnersOrder, winnerIds) {
    const q = currentQ();
    const subs = roomData.submissions || {};
    const me = roomData.players ? roomData.players[uid] : null;
    const mySub = subs[uid];
    const pendingMine = pendingSubmit && pendingSubmit.round === roomData.currentRoundIndex;

    $('q-round-badge').textContent = `Manche ${roomData.currentRoundIndex + 1}`;
    $('q-category-badge').textContent = q.category;
    $('q-text').textContent = q.question;
    $('q-unit').textContent = q.isYear ? 'année (ex. 1850)' : (q.answer < 0 ? `${q.unit} (sous zéro)` : q.unit);
    $('input-guess').placeholder = q.answer < 0 ? 'Ex. 30 = −30 ' + q.unit : 'Entre ton estimation...';

    const status = $('q-player-status');
    if (!me) {
      status.className = "rounded-2xl px-4 py-3 text-center font-bold text-sm bg-emerald-950/70 border border-emerald-700/60 text-emerald-200";
      status.textContent = pendingJoin ? "⏳ Connexion à la partie…" : `📺 Écran animateur — Salle ${roomData.code}`;
    } else if (winnerIds.has(uid)) {
      const rank = winnersOrder.findIndex(w => w.playerId === uid) + 1;
      status.className = "rounded-2xl px-4 py-3 text-center font-bold text-sm bg-indigo-950/80 border border-indigo-400/50 text-indigo-200";
      status.textContent = `⭐ Déjà gagnant (#${rank}) — Mode Plaisir (hors-concours)`;
    } else {
      status.className = "rounded-2xl px-4 py-3 text-center font-bold text-sm bg-amber-400/20 border border-amber-400/50 text-amber-200";
      status.textContent = "🎁 En lice pour gagner cette manche !";
    }

    const inputArea = $('q-input-area'), locked = $('q-locked-area'), timeup = $('q-timeup-area');
    const timeUp = isTimeUp();
    inputArea.classList.add('hidden'); locked.classList.add('hidden'); timeup.classList.add('hidden');
    if (me) {
      if (mySub || pendingMine) {
        locked.classList.remove('hidden');
        $('q-my-guess-val').textContent = fmtQ(q, mySub ? mySub.value : pendingSubmit.value);
        $('q-my-guess-unit').textContent = unitLabel(q);
        $('q-locked-title').textContent = mySub ? '✅ Réponse verrouillée !' : '📡 Envoi en cours…';
        $('q-locked-sub').textContent = mySub ? 'En attente des autres joueurs...' : 'Ta réponse est envoyée à l\'hôte.';
      } else if (timeUp) timeup.classList.remove('hidden');
      else inputArea.classList.remove('hidden');
    }

    const answered = playersArr.filter(p => subs[p.id]).length;
    $('q-answered-count').textContent = `${answered} / ${playersArr.length} réponses`;
    const eligible = playersArr.filter(p => !winnerIds.has(p.id));
    const allEligible = eligible.length > 0 && eligible.every(p => subs[p.id]);

    $('q-players-status-grid').innerHTML = playersArr.map(p => {
      const has = !!subs[p.id];
      return `<div class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border ${has ? 'bg-emerald-600/30 border-emerald-400/60 text-emerald-100' : 'bg-emerald-950/60 border-emerald-800/60 text-emerald-400/70'}">
        <span>${escapeHtml(p.avatar)}</span><span>${escapeHtml(p.name)}</span>${winnerIds.has(p.id) ? '<span title="Mode Plaisir">⭐</span>' : ''}<span>${has ? '✅' : '⏳'}</span></div>`;
    }).join('');

    const wrap = $('q-reveal-wrapper'), btn = $('btn-reveal-answer');
    wrap.classList.toggle('hidden', !isHost);
    if (isHost) {
      if (allEligible || timeUp) { btn.className = "w-full py-4 rounded-2xl btn-gold font-extrabold text-base shadow-lg animate-pulse"; btn.textContent = timeUp ? "✨ Temps écoulé — Révéler !" : "✨ Tous les joueurs en lice ont répondu — Révéler !"; }
      else { btn.className = "w-full py-4 rounded-2xl btn-red font-extrabold text-base shadow-lg"; btn.textContent = "✨ Révéler la réponse maintenant"; }
    }

    // Minuterie
    const timerEl = $('q-timer-display');
    clearInterval(timerInterval);
    if (roomData.timerSeconds > 0 && roomData.roundStartedAt) {
      timerEl.classList.remove('hidden');
      let lastShown = null;
      const round = roomData.currentRoundIndex;
      const tick = () => {
        if (!roomData || roomData.status !== 'question' || roomData.currentRoundIndex !== round) { clearInterval(timerInterval); return; }
        const elapsed = (Date.now() + clockOffset - roomData.roundStartedAt) / 1000;
        const remaining = Math.max(0, Math.ceil(roomData.timerSeconds - elapsed));
        if (remaining !== lastShown) {
          lastShown = remaining;
          timerEl.textContent = remaining > 0 ? `⏱️ ${remaining}s` : "⏱️ Temps écoulé !";
          timerEl.classList.toggle('animate-pulse', remaining <= 10);
          if (remaining > 0 && remaining <= 5 && !mySub && me) playTick();
        }
        if (remaining === 0) {
          clearInterval(timerInterval);
          if (isHost) setTimeout(() => { if (roomData && roomData.status === 'question' && roomData.currentRoundIndex === round) revealAnswer(); }, 900);
          else if (!subs[uid] && !timeUp) setTimeout(() => { if (roomData && roomData.status === 'question' && roomData.currentRoundIndex === round) renderRoomState(); }, 700);
        }
      };
      tick();
      timerInterval = setInterval(tick, 250);
    } else timerEl.classList.add('hidden');
  }

  function renderReveal(isHost, playersArr) {
    const res = roomData.lastRoundResult;
    if (!res) return;
    const q = getQ(res.questionId);
    const key = roomData.code + ':' + res.roundIndex + ':' + res.questionId;
    if (lastRevealKey !== key) {
      lastRevealKey = key;
      playChime(); launchConfetti();
      if (res.winner && res.winner.playerId === uid && navigator.vibrate) navigator.vibrate([80, 60, 160]);
    }
    $('rev-question').textContent = q.question;
    $('rev-answer').textContent = fmtQ(q, q.answer);
    $('rev-unit').textContent = unitLabel(q);
    $('rev-explanation').textContent = q.explanation;
    $('rev-source').textContent = q.source;

    const pct = (r) => q.answer ? ` · ${formatNum(Math.round(r.diff / Math.abs(q.answer) * 1000) / 10)} %` : '';
    const winnerCard = $('rev-winner-card');
    if (res.winner) {
      const w = res.winner;
      winnerCard.classList.remove('hidden');
      $('rev-winner-rank').textContent = res.winnerRank;
      $('rev-winner-avatar').textContent = w.avatar;
      $('rev-winner-name').textContent = w.name + (w.playerId === uid ? ' (toi !)' : '');
      $('rev-winner-detail').textContent = `Meneur au cumul : ${w.total} pt${w.total > 1 ? 's' : ''} (+${w.gained} cette manche)` +
        (w.guess != null ? ` · estimation ${fmtQ(q, w.guess)} ${unitLabel(q)}` : ' · pas de réponse cette manche') +
        ((res.standings || []).length > 1 && res.standings[1].total === w.total ? ' — égalité départagée par la précision de cette manche' : '');
    } else winnerCard.classList.add('hidden');

    const hon = $('rev-honorable-card');
    const notes = [];
    if (res.bestPrecise && res.winner && res.bestPrecise.playerId !== res.winner.playerId)
      notes.push(`🎯 Plus précis cette manche : ${res.bestPrecise.avatar} ${res.bestPrecise.name} (+${res.bestPrecise.points} pts), mais ${res.winner.name} reste en tête au cumul !`);
    if (res.honorableMention) {
      const hm = res.honorableMention;
      notes.push(res.winner || res.bestPrecise
        ? `👑 Hors-concours : ${hm.avatar} ${hm.name} a été le plus précis de tous (${fmtQ(q, hm.guess)} ${unitLabel(q)}), mais a déjà sa place pour les cadeaux !`
        : `🏆 Meilleure estimation de la manche : ${hm.avatar} ${hm.name} (${fmtQ(q, hm.guess)} ${unitLabel(q)}) !`);
    }
    hon.classList.toggle('hidden', !notes.length);
    $('rev-honorable-text').innerHTML = notes.map(escapeHtml).join('<br>');

    renderNumberLine(q, res.rankings || []);

    // Classement cumulatif (joueurs qui étaient en lice)
    const st = res.standings || [];
    $('rev-standings-card').classList.toggle('hidden', !st.length);
    $('rev-standings-list').innerHTML = st.map((r, i) => {
      const win = res.winner && res.winner.playerId === r.playerId;
      return `<div class="flex items-center justify-between gap-2 px-4 py-3 rounded-2xl border ${win ? 'bg-amber-400/20 border-amber-400/60' : r.playerId === uid ? 'bg-emerald-800/50 border-emerald-400/50' : 'bg-emerald-950/60 border-emerald-800/50'}">
        <div class="flex items-center gap-3 min-w-0">
          <span class="font-mono text-xs font-black text-emerald-400 w-6">#${i + 1}</span>
          <span class="text-2xl">${escapeHtml(r.avatar)}</span>
          <span class="font-bold text-white text-sm truncate">${escapeHtml(r.name)}</span>
          ${win ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-amber-400 text-emerald-950 font-black">CADEAU #${res.winnerRank} 🎁</span>` : ''}
        </div>
        <div class="text-right whitespace-nowrap"><span class="font-black text-amber-200 text-lg">${r.total}</span><span class="text-xs text-emerald-300/80"> pts</span>
          <span class="ml-1 text-xs font-bold ${r.gained ? 'text-emerald-300' : 'text-emerald-500/60'}">(+${r.gained})</span></div>
      </div>`;
    }).join('');

    // Précision de la manche : en lice / hors-concours
    const row = (r, label) => `<div class="flex items-center justify-between gap-2 px-4 py-3 rounded-2xl border ${r.playerId === uid ? 'bg-emerald-800/50 border-emerald-400/50' : 'bg-emerald-950/60 border-emerald-800/50'}">
        <div class="flex items-center gap-3 min-w-0">
          <span class="font-mono text-xs font-black text-emerald-400 w-6">${label}</span>
          <span class="text-2xl">${escapeHtml(r.avatar)}</span>
          <div class="min-w-0">
            <div class="font-bold text-white text-sm truncate">${escapeHtml(r.name)}</div>
            <div class="text-xs text-emerald-300/80">Écart : ± ${fmtQ(q, r.diff)} ${escapeHtml(unitLabel(q))}${pct(r)}</div>
          </div>
        </div>
        <div class="text-right whitespace-nowrap"><div class="font-black text-amber-200 text-base">${fmtQ(q, r.guess)}</div>
          ${r.points != null ? `<div class="text-xs font-bold text-emerald-300">+${r.points} pt${r.points > 1 ? 's' : ''}</div>` : ''}</div>
      </div>`;
    const inRace = (res.rankings || []).filter(r => !r.isFunMode);
    const out = (res.rankings || []).filter(r => r.isFunMode);
    $('rev-results-list').innerHTML = inRace.length ? inRace.map((r, i) => row(r, '#' + (i + 1))).join('')
      : `<p class="text-sm text-emerald-300/70 text-center py-3">Aucune estimation en lice cette manche.</p>`;
    $('rev-fun-card').classList.toggle('hidden', !out.length);
    $('rev-fun-list').innerHTML = out.map(r => row(r, '⭐')).join('');

    const hostCtrl = $('rev-host-controls'), guestWait = $('rev-guest-wait'), next = $('btn-next-round');
    hostCtrl.classList.toggle('hidden', !isHost); guestWait.classList.toggle('hidden', isHost);
    if (isHost) {
      const remaining = remainingEligible();
      const toFinal = !roomData.finalShown && remaining.length <= 1 && playersArr.length > 0;
      next.textContent = toFinal ? "🏆 Voir l'ordre final du Secret Santa !" : (remaining.length === 0 ? "🎲 Manche suivante (Mode Plaisir)" : "➡️ Manche suivante");
      $('btn-show-final').classList.toggle('hidden', !roomData.finalShown);
    }
  }

  function renderNumberLine(q, rankings) {
    const card = $('rev-numberline-card');
    if (!rankings.length) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    const vals = rankings.map(r => r.guess).concat(q.answer);
    let min = Math.min(...vals), max = Math.max(...vals);
    if (max === min) { min -= 1; max += 1; }
    const pad = (max - min) * 0.04; min -= pad; max += pad;
    const pos = v => ((v - min) / (max - min) * 100).toFixed(2) + '%';
    $('rev-numberline').innerHTML = `<div class="nl-line"></div><div class="nl-true" style="left:${pos(q.answer)}" title="Vraie réponse"></div>` +
      rankings.slice(0, 30).map((r, i) => `<div class="nl-mark" style="left:${pos(r.guess)};top:${(i % 2) * 6}px" title="${escapeHtml(r.name)} : ${fmtQ(q, r.guess)}">${escapeHtml(r.avatar)}<span class="stem"></span></div>`).join('');
    $('nl-min').textContent = fmtQ(q, min + pad);
    $('nl-max').textContent = fmtQ(q, max - pad);
  }

  function renderFinal(isHost, winnersOrder) {
    $('final-order-list').innerHTML = winnersOrder.map((w, i) => `
      <div class="flex items-center justify-between px-4 py-3.5 rounded-2xl bg-emerald-950/75 border ${w.playerId === uid ? 'border-amber-300' : 'border-amber-400/30'}">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-full bg-amber-400 text-emerald-950 font-black flex items-center justify-center text-sm shadow">#${i + 1}</div>
          <span class="text-2xl">${escapeHtml(w.avatar)}</span>
          <div>
            <div class="font-extrabold text-white text-base">${escapeHtml(w.name)}</div>
            <div class="text-xs text-emerald-300/80">${w.autoAssigned ? 'Dernier joueur restant — complète l’ordre !' : `En tête après la manche ${w.roundIndex + 1}${w.total != null ? ` · ${w.total} pts` : ''}`}</div>
          </div>
        </div><span class="text-xl">🎁</span>
      </div>`).join('') || '<p class="text-sm text-emerald-300/70 text-center">Aucun gagnant.</p>';
    $('final-host-controls').classList.toggle('hidden', !isHost);
    $('final-host-controls').classList.toggle('flex', isHost);
  }

  function renderOrderDrawer(playersArr, winnersOrder, winnerIds) {
    $('drawer-winners-list').innerHTML = winnersOrder.length ? winnersOrder.map((w, i) => `
      <div class="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-amber-400/15 border border-amber-400/30">
        <span class="font-mono text-xs font-black text-amber-300">#${i + 1}</span><span class="text-xl">${escapeHtml(w.avatar)}</span>
        <span class="font-bold text-white text-sm">${escapeHtml(w.name)}</span></div>`).join('')
      : `<p class="text-xs text-emerald-300/60 italic">Personne n'a encore gagné de manche.</p>`;
    const sc = (roomData && roomData.scores) || {};
    const rem = playersArr.filter(p => !winnerIds.has(p.id)).sort((a, b) => (sc[b.id] || 0) - (sc[a.id] || 0));
    $('drawer-remaining-list').innerHTML = rem.length ? rem.map(p => `
      <div class="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-emerald-950/70 border border-emerald-800/60">
        <span class="text-xl">${escapeHtml(p.avatar)}</span><span class="font-semibold text-emerald-100 text-sm flex-1">${escapeHtml(p.name)}</span><span class="text-xs font-black text-amber-200">${sc[p.id] || 0} pts</span></div>`).join('')
      : `<p class="text-xs text-emerald-300/60 italic">Tous les joueurs ont leur place !</p>`;
  }

  // =========================================================================
  // 9. ÉVÉNEMENTS UI
  // =========================================================================
  function setupUIEvents() {
    $('q-bank-count').textContent = QUESTIONS.length;
    const grid = $('avatar-grid');
    const paint = () => grid.querySelectorAll('.avatar-btn').forEach(b => {
      b.className = "avatar-btn py-2.5 text-2xl rounded-2xl border transition " + (b.dataset.avatar === selectedAvatar ? 'bg-amber-400/25 border-amber-400 scale-105' : 'bg-emerald-950/60 border-emerald-800/60 hover:border-emerald-500');
    });
    grid.innerHTML = AVATARS.map(av => `<button type="button" data-avatar="${av}" class="avatar-btn">${av}</button>`).join('');
    grid.querySelectorAll('.avatar-btn').forEach(b => b.addEventListener('click', () => {
      selectedAvatar = b.dataset.avatar; try { localStorage.setItem('estimnoel_avatar', selectedAvatar); } catch (e) {} paint();
    }));
    paint();

    const nameInput = $('input-player-name');
    nameInput.value = localStorage.getItem('estimnoel_name') || '';
    nameInput.addEventListener('input', () => { try { localStorage.setItem('estimnoel_name', nameInput.value.trim()); } catch (e) {} });

    const tabJoin = $('tab-join'), tabCreate = $('tab-create');
    const on = "py-2.5 rounded-xl text-sm font-bold transition bg-amber-400 text-emerald-950 shadow";
    const off = "py-2.5 rounded-xl text-sm font-bold transition text-emerald-200 hover:text-white";
    tabJoin.addEventListener('click', () => { tabJoin.className = on; tabCreate.className = off; $('panel-join').classList.remove('hidden'); $('panel-create').classList.add('hidden'); });
    tabCreate.addEventListener('click', () => { tabCreate.className = on; tabJoin.className = off; $('panel-create').classList.remove('hidden'); $('panel-join').classList.add('hidden'); });

    $('input-room-code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    $('input-room-code').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
    $('btn-create-room').addEventListener('click', () => { initAudio(); createRoom(); });
    $('btn-join-room').addEventListener('click', () => { initAudio(); joinRoom(); });
    $('btn-leave-room').addEventListener('click', () => leaveRoom(false));
    $('btn-add-bot').addEventListener('click', addBotPlayer);
    $('btn-start-game').addEventListener('click', startGame);
    $('btn-submit-guess').addEventListener('click', submitGuess);
    $('btn-reveal-answer').addEventListener('click', revealAnswer);
    $('btn-skip-question').addEventListener('click', skipQuestion);
    $('btn-next-round').addEventListener('click', nextRound);
    $('btn-show-final').addEventListener('click', showFinal);
    $('btn-continue-fun').addEventListener('click', continueFun);
    $('btn-restart-game').addEventListener('click', restartGame);
    $('btn-retry').addEventListener('click', () => location.reload());

    ['opt-shuffle', 'opt-autoreveal', 'opt-timer', 'opt-category'].forEach(id => $(id).addEventListener('change', () => {
      if (!amHost() || roomData.status !== 'lobby') return;
      roomData.shuffleQuestions = $('opt-shuffle').checked; roomData.autoReveal = $('opt-autoreveal').checked;
      roomData.timerSeconds = parseInt($('opt-timer').value, 10) || 0; roomData.themes = $('opt-category').value;
      publishState();
    }));

    const guess = $('input-guess');
    guess.addEventListener('keydown', e => { if (e.key === 'Enter') submitGuess(); });
    guess.addEventListener('input', () => {
      const q = currentQ(); let n = parseGuess(guess.value);
      if (q && q.answer < 0 && n > 0) n = -n;
      $('guess-preview').textContent = guess.value.trim() === '' ? '' : (isNaN(n) ? '⚠️ Nombre invalide' : `= ${fmtQ(q, n)} ${q ? unitLabel(q) : ''}`);
    });

    $('btn-copy-link').addEventListener('click', async () => {
      const url = inviteUrl();
      try { await navigator.clipboard.writeText(url); showToast("Lien d'invitation copié !", "success"); }
      catch (e) {
        const ta = document.createElement('textarea'); ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); showToast("Lien d'invitation copié !", "success"); } catch (e2) { showToast(`Code de la salle : ${currentRoomCode}`, "info"); }
        ta.remove();
      }
    });
    $('btn-share-link').addEventListener('click', async () => {
      const url = inviteUrl();
      if (navigator.share) { try { await navigator.share({ title: "L'Estim'Noël", text: `Rejoins la salle ${currentRoomCode} !`, url }); } catch (e) {} }
      else $('btn-copy-link').click();
    });

    $('btn-sound-toggle').addEventListener('click', e => {
      soundEnabled = !soundEnabled; e.currentTarget.textContent = soundEnabled ? '🔊' : '🔇'; if (soundEnabled) playLockSound();
    });

    const modal = $('modal-order');
    $('btn-open-order').addEventListener('click', () => modal.classList.remove('hidden'));
    $('btn-close-order').addEventListener('click', () => modal.classList.add('hidden'));
    $('modal-order-backdrop').addEventListener('click', () => modal.classList.add('hidden'));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && currentRoomCode) {
        keepAwake();
        if (client && !client.connected) { try { client.reconnect(); } catch (e) {} }
        flushPending(true);
      }
    });
  }

  // =========================================================================
  // 10. NEIGE + CONFETTIS
  // =========================================================================
  function initSnow() {
    const canvas = $('snow-canvas'), ctx = canvas.getContext('2d');
    let w, h, flakes = [];
    function resize() {
      w = canvas.width = innerWidth; h = canvas.height = innerHeight;
      flakes = Array.from({ length: 45 }, () => ({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 2.5 + 1, s: Math.random() * 0.7 + 0.3, d: Math.random() * 0.6 - 0.3 }));
    }
    addEventListener('resize', resize); resize();
    (function loop() {
      ctx.clearRect(0, 0, w, h); ctx.fillStyle = 'rgba(255,255,255,0.45)'; ctx.beginPath();
      for (const f of flakes) {
        ctx.moveTo(f.x, f.y); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        f.y += f.s; f.x += f.d;
        if (f.y > h) { f.y = -5; f.x = Math.random() * w; }
        if (f.x > w) f.x = 0; if (f.x < 0) f.x = w;
      }
      ctx.fill(); requestAnimationFrame(loop);
    })();
  }

  function launchConfetti() {
    const canvas = $('confetti-canvas'), ctx = canvas.getContext('2d');
    canvas.width = innerWidth; canvas.height = innerHeight;
    const colors = ['#fbbf24', '#ef4444', '#10b981', '#ffffff', '#fde047'];
    const ps = Array.from({ length: 90 }, () => ({
      x: canvas.width / 2 + (Math.random() - 0.5) * 160, y: canvas.height * 0.35,
      vx: (Math.random() - 0.5) * 14, vy: Math.random() * -12 - 4, size: Math.random() * 7 + 4,
      color: colors[Math.floor(Math.random() * colors.length)], rot: Math.random() * 360, vrot: (Math.random() - 0.5) * 12, life: 110
    }));
    (function frame() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = false;
      for (const p of ps) {
        if (p.life <= 0) continue; alive = true;
        p.x += p.vx; p.y += p.vy; p.vy += 0.32; p.rot += p.vrot; p.life--;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot * Math.PI / 180); ctx.globalAlpha = Math.min(1, p.life / 30);
        ctx.fillStyle = p.color; ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6); ctx.restore();
      }
      if (alive) requestAnimationFrame(frame); else ctx.clearRect(0, 0, canvas.width, canvas.height);
    })();
  }

  // =========================================================================
  // 11. DÉMARRAGE (+ reprise après rafraîchissement)
  // =========================================================================
  async function boot() {
    initSnow();
    setupUIEvents();
    if (typeof mqtt === 'undefined') {
      $('loading-sub').textContent = "Impossible de charger le module réseau."; $('btn-retry').classList.remove('hidden'); return;
    }
    const urlRoom = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const hinted = parseInt(params.get('b'), 10);
    try {
      await ensureClient(isNaN(hinted) ? 0 : hinted);
    } catch (e) {
      $('loading-sub').textContent = "Aucun serveur de jeu joignable. Vérifie ta connexion Internet (Wi-Fi ou données).";
      $('btn-retry').classList.remove('hidden');
      return;
    }
    if (urlRoom.length === 4) {
      $('input-room-code').value = urlRoom;
      $('loading-sub').textContent = `Recherche de la salle ${urlRoom}…`;
      const data = await findRoom(urlRoom);
      if (data && ((data.players && data.players[uid]) || data.hostId === uid)) {
        roomData = data;
        clockOffset = data.hostId === uid ? 0 : (data.hostNow ? data.hostNow - Date.now() : 0);
        enterRoom(urlRoom);
        if (amHost()) client.subscribe(actTopic(urlRoom), { qos: 1 });
        afterState();
        showToast("De retour dans la partie !", "success");
        return;
      }
      if (!data) showToast(`La salle ${urlRoom} est introuvable ou fermée.`, "error");
    }
    showView('view-home');
    if (urlRoom.length === 4 && !readName()) setTimeout(() => $('input-player-name').focus(), 300);
  }

  window.addEventListener('DOMContentLoaded', boot);
})();
