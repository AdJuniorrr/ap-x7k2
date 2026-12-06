'use strict';
/* Calculadora de Aporte — app pessoal, 100% no aparelho.
   Segurança: tudo que é salvo fica cifrado (AES-256-GCM). A chave dos dados (DEK)
   é protegida por (a) Face ID via passkey/PRF e (b) PIN de recuperação (PBKDF2). */

/* ================= utilidades ================= */
const enc = new TextEncoder(), dec = new TextDecoder();
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = n => BRL.format(Math.round(n * 100) / 100);
const IDLE_MS = 5 * 60 * 1000;
const MAX_PIN_FAILS = 5;
const PBKDF2_ITER = 600000;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const rand = n => crypto.getRandomValues(new Uint8Array(n));
function toB64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/* ================= criptografia ================= */
async function aesEnc(key, bytes) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return toB64(out);
}
async function aesDec(key, b64) {
  const u = fromB64(b64);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12)));
}
async function pinKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function prfKey(secret) {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('aporte-dek-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const importDek = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/* chave do aparelho (não exportável) — usada só se o iOS não oferecer PRF */
const idb = (() => {
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('aporte', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('k');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => {
    const tx = db.transaction('k', mode), rq = fn(tx.objectStore('k'));
    tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); };
  return { get: k => run('readonly', s => s.get(k)), set: (k, v) => run('readwrite', s => s.put(v, k)),
           clear: () => run('readwrite', s => s.clear()) };
})();

/* ================= WebAuthn (Face ID) ================= */
const hasWebAuthn = () => !!(window.PublicKeyCredential && navigator.credentials);

async function registerPasskey(prfSalt) {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Aporte' },
    user: { id: rand(16), name: 'aporte', displayName: 'Aporte' },
    challenge: rand(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required' },
    extensions: { prf: { eval: { first: prfSalt } } },
    timeout: 60000
  } });
  return cred;
}
async function assertPasskey(credId, prfSalt) {
  const a = await navigator.credentials.get({ publicKey: {
    challenge: rand(32),
    allowCredentials: [{ type: 'public-key', id: credId }],
    userVerification: 'required',
    extensions: { prf: { eval: { first: prfSalt } } },
    timeout: 60000
  } });
  const r = a.getClientExtensionResults();
  return r.prf && r.prf.results && r.prf.results.first ? new Uint8Array(r.prf.results.first) : null;
}

/* ================= armazenamento cifrado ================= */
const META = 'ap.meta', DATA = 'ap.data', QUOTES = 'ap.quotes';
const getMeta = () => { try { return JSON.parse(localStorage.getItem(META)); } catch { return null; } };
const setMeta = m => localStorage.setItem(META, JSON.stringify(m));

let dek = null;       // chave dos dados, só em memória enquanto desbloqueado
let state = null;     // { aporte, items[], token, quotesAt }
let quotes = [];      // [{t,n,p,l,k}] k: 'stock' | 'fund'
let busy = false;     // evita bloquear enquanto o Face ID está aberto

async function saveState() {
  if (!dek || !state) return;
  localStorage.setItem(DATA, await aesEnc(dek, enc.encode(JSON.stringify(state))));
}
async function saveQuotes() {
  if (!dek) return;
  localStorage.setItem(QUOTES, await aesEnc(dek, enc.encode(JSON.stringify(quotes))));
}
async function loadAll() {
  state = { aporte: 0, items: [], token: '', quotesAt: null };
  quotes = [];
  try { const d = localStorage.getItem(DATA); if (d) Object.assign(state, JSON.parse(dec.decode(await aesDec(dek, d)))); } catch {}
  try { const q = localStorage.getItem(QUOTES); if (q) quotes = JSON.parse(dec.decode(await aesDec(dek, q))); } catch {}
}
function wipe() {
  localStorage.removeItem(META); localStorage.removeItem(DATA); localStorage.removeItem(QUOTES);
  idb.clear().catch(() => {});
  dek = null; state = null; quotes = [];
}

/* ================= bloqueio / desbloqueio ================= */
const root = document.getElementById('root');
let idleTimer = null;

function lock(msg) {
  dek = null; state = null; quotes = [];
  clearTimeout(idleTimer);
  document.querySelectorAll('.scrim,.toast').forEach(e => e.remove());
  showLock(msg);
}
function resetIdle() {
  clearTimeout(idleTimer);
  if (dek) idleTimer = setTimeout(() => lock('Bloqueado por inatividade.'), IDLE_MS);
}
document.addEventListener('visibilitychange', () => { if (document.hidden && dek && !busy) lock(); });
window.addEventListener('pagehide', () => { if (dek && !busy) lock(); });
['touchstart', 'keydown', 'click'].forEach(ev => document.addEventListener(ev, resetIdle, { passive: true }));

async function unlockWithFace(meta) {
  busy = true;
  try {
    const credId = fromB64(meta.credId);
    const secret = await assertPasskey(credId, fromB64(meta.prfSalt));
    let wrapKey;
    if (meta.mode === 'prf') {
      if (!secret) throw new Error('Face ID não devolveu a chave. Use o PIN.');
      wrapKey = await prfKey(secret);
      dek = await importDek(await aesDec(wrapKey, meta.wFace));
    } else { // 'gate': Face ID libera a chave guardada no aparelho
      wrapKey = await idb.get('devkey');
      if (!wrapKey) throw new Error('Chave do aparelho não encontrada. Use o PIN.');
      dek = await importDek(await aesDec(wrapKey, meta.wFace));
    }
  } finally { busy = false; }
}
async function unlockWithPin(meta, pin) {
  const key = await pinKey(pin, fromB64(meta.pinSalt));
  dek = await importDek(await aesDec(key, meta.wPin)); // lança erro se o PIN estiver errado
}
async function enter() {
  await loadAll(); resetIdle(); renderApp();
}

function showLock(msg) {
  const meta = getMeta();
  if (!meta) return showSetup();
  const err = h('div', { class: 'err' }, msg || '');
  const pinBox = h('div', { class: 'hidden' });
  const pinIn = h('input', { class: 'field', type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: 'PIN', maxlength: '12' });
  const faceBtn = h('button', { class: 'btn', onclick: async () => {
    err.textContent = '';
    try { await unlockWithFace(meta); await enter(); }
    catch (e) { err.textContent = e && e.name === 'NotAllowedError' ? 'Face ID cancelado ou não reconhecido.' : (e.message || 'Falha no Face ID.'); }
  } }, 'Desbloquear com Face ID');
  const pinGo = h('button', { class: 'btn sec', onclick: async () => {
    const m = getMeta(); err.textContent = '';
    try { await unlockWithPin(m, pinIn.value); m.fails = 0; setMeta(m); await enter(); }
    catch {
      m.fails = (m.fails || 0) + 1; setMeta(m);
      if (m.fails >= MAX_PIN_FAILS) { wipe(); return showSetup('PIN errado várias vezes: dados locais apagados. Configure de novo.'); }
      err.textContent = `PIN incorreto (${m.fails}/${MAX_PIN_FAILS}).`; pinIn.value = '';
    }
  } }, 'Entrar com PIN');
  pinBox.append(pinIn, pinGo);
  const pinOnly = meta.mode === 'pin';
  if (pinOnly) pinBox.classList.remove('hidden');
  root.replaceChildren(h('div', { class: 'lock' },
    h('div', { class: 'logo' }, '🔒'),
    h('h1', {}, 'Aporte'),
    h('p', {}, pinOnly ? 'Digite seu PIN para entrar.' : 'Use o Face ID para abrir.'),
    pinOnly ? null : faceBtn, err, pinBox,
    pinOnly ? null : h('button', { class: 'linkbtn', onclick: () => { pinBox.classList.toggle('hidden'); pinIn.focus(); } }, 'Problemas com o Face ID? Usar PIN de recuperação')));
}

function showSetup(msg) {
  const err = h('div', { class: 'err' }, msg || '');
  const p1 = h('input', { class: 'field', type: 'password', inputmode: 'numeric', placeholder: 'Crie um PIN (6+ dígitos)', maxlength: '12', autocomplete: 'off' });
  const p2 = h('input', { class: 'field', type: 'password', inputmode: 'numeric', placeholder: 'Repita o PIN', maxlength: '12', autocomplete: 'off' });
  const go = h('button', { class: 'btn', onclick: async () => {
    err.textContent = '';
    if (!/^\d{6,12}$/.test(p1.value)) return void (err.textContent = 'O PIN deve ter de 6 a 12 números.');
    if (p1.value !== p2.value) return void (err.textContent = 'Os PINs não conferem.');
    go.disabled = true; busy = true;
    try { await doSetup(p1.value); await enter(); }
    catch (e) { wipe(); err.textContent = (e && e.name === 'NotAllowedError') ? 'Face ID cancelado. Tente de novo.' : 'Erro: ' + (e.message || e); }
    finally { busy = false; go.disabled = false; }
  } }, hasWebAuthn() ? 'Ativar Face ID e criptografia' : 'Criar PIN');
  root.replaceChildren(h('div', { class: 'lock' },
    h('div', { class: 'logo' }, '🔐'),
    h('h1', {}, 'Primeiro acesso'),
    h('p', {}, 'Seus dados ficam só neste aparelho, cifrados. O PIN é a recuperação caso o Face ID falhe — guarde-o. 5 erros apagam os dados locais.'),
    p1, p2, err, go));
}

async function doSetup(pin) {
  const dekRaw = rand(32);
  const dekKey = await crypto.subtle.importKey('raw', dekRaw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const pinSalt = rand(16), prfSalt = rand(32);
  const meta = { v: 1, mode: 'pin', pinSalt: toB64(pinSalt), prfSalt: toB64(prfSalt), fails: 0 };
  meta.wPin = await aesEnc(await pinKey(pin, pinSalt), dekRaw);

  if (hasWebAuthn()) {
    const cred = await registerPasskey(prfSalt);
    meta.credId = toB64(cred.rawId);
    const secret = await assertPasskey(new Uint8Array(cred.rawId), prfSalt); // 2º Face ID: obtém o segredo PRF
    if (secret) { meta.mode = 'prf'; meta.wFace = await aesEnc(await prfKey(secret), dekRaw); }
    else {
      const dev = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await idb.set('devkey', dev);
      meta.mode = 'gate'; meta.wFace = await aesEnc(dev, dekRaw);
    }
  }
  setMeta(meta);
  dek = dekKey; state = { aporte: 0, items: [], token: '', quotesAt: null }; quotes = [];
  await saveState();
}

/* ================= cotações (brapi.dev) ================= */
const validLogo = u => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === 'icons.brapi.dev' ? x.href : ''; } catch { return ''; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchPage(page, token) {
  const url = `https://brapi.dev/api/quote/list?limit=1000&page=${page}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: token ? { Authorization: 'Bearer ' + token } : {}, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (res.status === 429) { await sleep((Number(res.headers.get('Retry-After')) || 20) * 1000); continue; }
    if (res.status === 401 || res.status === 403) throw new Error('Token da brapi recusado. Confira em ⚙️.');
    if (!res.ok) throw new Error('Erro da brapi (' + res.status + ').');
    return res.json();
  }
  throw new Error('Limite de requisições da brapi. Tente em 1 minuto.');
}

async function refreshQuotes(btn, status) {
  btn.disabled = true;
  try {
    const out = []; let page = 1, total = 1;
    do {
      status.textContent = `Baixando cotações… ${page}/${total}`;
      const d = await fetchPage(page, state.token);
      total = Number(d.totalPages) || 1;
      for (const s of d.stocks || []) {
        if (s.type !== 'stock' && s.type !== 'fund') continue;
        const p = Number(s.close);
        if (typeof s.stock !== 'string' || !/^[A-Z0-9]{4,8}$/.test(s.stock) || !isFinite(p) || p <= 0) continue;
        out.push({ t: s.stock, n: String(s.name || s.stock).slice(0, 80), p, l: validLogo(s.logo), k: s.type });
      }
      page++;
    } while (page <= total);
    if (!out.length) throw new Error('A brapi não devolveu ativos.');
    quotes = out; state.quotesAt = Date.now();
    const byT = new Map(out.map(q => [q.t, q]));
    for (const it of state.items) { const q = byT.get(it.t); if (q) it.p = q.p; }
    await saveQuotes(); await saveState();
    toast(`${out.length} ativos atualizados`);
  } catch (e) {
    toast(e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message);
  } finally { renderApp(); }
}

/* ================= cálculo ================= */
const spent = () => state.items.reduce((s, i) => s + i.p * i.qty, 0);
const avail = () => state.aporte - spent();

/* ================= interface ================= */
let searchText = '';

function toast(msg) {
  document.querySelectorAll('.toast').forEach(e => e.remove());
  const t = h('div', { class: 'toast' }, msg); document.body.append(t); setTimeout(() => t.remove(), 3200);
}
function icon(q) {
  const box = h('div', { class: 'ico' + (q.l && q.k === 'stock' ? ' logo' : '') });
  const initial = () => box.replaceChildren(q.t[0]);
  if (q.l && q.k === 'stock') {
    const img = h('img', { src: q.l, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { box.classList.remove('logo'); initial(); });
    box.append(img);
  } else initial();
  return box;
}
function row(q, right, onclick) {
  return h('button', { class: 'row', onclick },
    icon(q),
    h('div', { class: 'meta' }, h('b', {}, q.n), h('span', {}, q.t)),
    h('div', { class: 'val' }, right));
}
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

function search(text) {
  const q = norm(text.trim()); if (!q) return [];
  const a = [], b = [], c = [];
  for (const it of quotes) {
    if (it.t.startsWith(q)) a.push(it);
    else if (it.t.includes(q)) b.push(it);
    else if (norm(it.n).includes(q)) c.push(it);
  }
  return [...a.sort((x, y) => x.t.localeCompare(y.t)), ...b, ...c].slice(0, 30);
}

function renderApp() {
  if (!state) return;
  const av = avail(), sp = spent();
  const when = state.quotesAt ? new Date(state.quotesAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null;

  const status = h('span', {}, when ? `Cotações de ${when}` : 'Sem cotações — atualize');
  const upd = h('button', { class: 'pill', onclick: () => { if (!state.token) { toast('Cole seu token da brapi em ⚙️.'); return openSettings(); } refreshQuotes(upd, status); } }, 'Atualizar cotações');

  const aporteIn = h('input', { class: 'money', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'Valor para aporte', value: money(state.aporte) });
  aporteIn.addEventListener('input', () => {
    const cents = Number(aporteIn.value.replace(/\D/g, '').slice(0, 11) || 0);
    state.aporte = cents / 100; aporteIn.value = money(state.aporte);
    updateTotals(); saveState();
  });
  aporteIn.addEventListener('focus', () => setTimeout(() => aporteIn.setSelectionRange(99, 99), 0));

  const availB = h('b', {}), spentB = h('b', {}), bar = h('div', { class: 'bar' }, h('i'));
  const availBox = h('div', { class: 'stat avail' }, h('small', {}, 'Disponível'), availB);
  function updateTotals() {
    const a = avail(), s = spent();
    availB.textContent = money(a); spentB.textContent = money(s);
    availBox.classList.toggle('neg', a < 0);
    bar.classList.toggle('over', a < 0);
    bar.firstChild.style.width = Math.min(100, state.aporte > 0 ? (s / state.aporte) * 100 : 0) + '%';
  }

  const results = h('ul', { class: 'list' });
  const sInput = h('input', { type: 'search', placeholder: 'Digite o código ou nome (ex.: BBDC3, MXRF11)', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value: searchText, 'aria-label': 'Buscar ativo' });
  const drawResults = () => {
    const found = search(searchText);
    results.replaceChildren(...found.map(q => h('li', {}, row(q, h('b', {}, money(q.p)), () => openSheet(q)))));
    if (searchText.trim() && !found.length) results.append(h('li', { class: 'empty' }, quotes.length ? 'Nenhum ativo encontrado.' : 'Atualize as cotações primeiro.'));
  };
  sInput.addEventListener('input', () => { searchText = sInput.value; drawResults(); });

  const items = state.items.map(it => h('li', {}, row(it,
    [h('b', {}, money(it.p * it.qty)), h('span', {}, `${it.qty} × ${money(it.p)}`)], () => openSheet(it, true))));

  root.replaceChildren(h('div', { class: 'app' },
    h('div', { class: 'topbar' }, h('h1', {}, 'Aporte'),
      h('div', { class: 'actions' },
        h('button', { class: 'iconbtn', 'aria-label': 'Configurações', onclick: openSettings }, '⚙️'),
        h('button', { class: 'iconbtn', 'aria-label': 'Bloquear', onclick: () => lock() }, '🔒'))),
    h('div', { class: 'card' }, h('label', {}, 'Valor para aporte'), aporteIn,
      h('div', { class: 'stats' }, availBox, h('div', { class: 'stat' }, h('small', {}, 'Gasto'), spentB)), bar),
    h('div', { class: 'quotebar' }, status, upd),
    h('div', { class: 'search' }, sInput), results,
    h('h2', {}, 'Meu aporte', h('small', {}, state.items.length ? `${state.items.length} ativo(s)` : '')),
    items.length ? h('ul', { class: 'list' }, items) : h('div', { class: 'empty' }, 'Busque um ativo acima para começar.'),
    state.items.length ? h('button', { class: 'btn sec', onclick: newAporte }, 'Novo aporte (limpar lista)') : null));
  updateTotals(); drawResults();
}

function newAporte() {
  if (!confirm('Limpar a lista deste aporte? (o valor do aporte e as cotações são mantidos)')) return;
  state.items = []; saveState(); renderApp();
}

function openSheet(q, editing) {
  const existing = state.items.find(i => i.t === q.t);
  let qty = existing ? existing.qty : 1;
  // se vier da lista de cotações, o preço é o da cotação atual
  const price = (!editing && quotes.find(x => x.t === q.t)) ? quotes.find(x => x.t === q.t).p : q.p;
  const qIn = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', value: String(qty), 'aria-label': 'Quantidade' });
  const totalV = h('span'), availV = h('span'), maxV = h('div', { class: 'maxhint' });
  const others = existing ? existing.p * existing.qty : 0;
  const upd = () => {
    qty = Math.max(0, Math.min(1e6, parseInt(qIn.value.replace(/\D/g, ''), 10) || 0));
    const after = state.aporte - (spent() - others) - price * qty;
    totalV.textContent = money(price * qty);
    availV.textContent = money(after); availV.parentElement.classList.toggle('neg', after < 0);
    const room = Math.floor(Math.max(0, state.aporte - (spent() - others)) / price + 1e-9);
    maxV.textContent = `Cabem ${room} no saldo atual`;
  };
  const step = d => { qIn.value = String(Math.max(0, (parseInt(qIn.value, 10) || 0) + d)); upd(); };
  qIn.addEventListener('input', () => { qIn.value = qIn.value.replace(/\D/g, '').slice(0, 7); upd(); });
  qIn.addEventListener('focus', () => qIn.select());
  const close = () => scrim.remove();
  const scrim = h('div', { class: 'scrim', onclick: e => { if (e.target === scrim) close(); } },
    h('div', { class: 'sheet', role: 'dialog' },
      row(q, h('b', {}, money(price)), () => {}),
      h('div', { class: 'qty' }, h('button', { onclick: () => step(-1), 'aria-label': 'Menos' }, '−'), qIn, h('button', { onclick: () => step(1), 'aria-label': 'Mais' }, '+')),
      maxV,
      h('div', { class: 'sum' }, h('div', {}, 'Total da compra', totalV), h('div', {}, 'Sobra do aporte', availV)),
      h('button', { class: 'btn', onclick: () => {
        upd();
        state.items = state.items.filter(i => i.t !== q.t);
        if (qty > 0) state.items.unshift({ t: q.t, n: q.n, l: q.l, k: q.k, p: price, qty });
        saveState(); close(); searchText = ''; renderApp();
      } }, existing ? 'Salvar quantidade' : 'Adicionar ao aporte'),
      existing ? h('button', { class: 'btn danger', onclick: () => { state.items = state.items.filter(i => i.t !== q.t); saveState(); close(); renderApp(); } }, 'Remover') : null,
      h('button', { class: 'btn sec', onclick: close }, 'Cancelar')));
  document.body.append(scrim); upd();
  setTimeout(() => qIn.focus(), 50);
}

function openSettings() {
  const tok = h('input', { class: 'field', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Token da brapi.dev', value: state.token });
  const close = () => scrim.remove();
  const scrim = h('div', { class: 'scrim', onclick: e => { if (e.target === scrim) close(); } },
    h('div', { class: 'sheet' },
      h('h3', {}, 'Configurações'),
      h('p', { class: 'note' }, 'Token gratuito em brapi.dev. Fica salvo cifrado, só neste aparelho, e é enviado apenas à brapi.dev.'),
      tok,
      h('button', { class: 'btn', onclick: () => { state.token = tok.value.trim(); saveState(); close(); toast('Token salvo'); renderApp(); } }, 'Salvar token'),
      h('button', { class: 'btn danger', onclick: () => { if (confirm('Apagar TODOS os dados deste app (token, aporte, Face ID)?')) { wipe(); close(); showSetup(); } } }, 'Apagar todos os dados'),
      h('button', { class: 'btn sec', onclick: close }, 'Fechar')));
  document.body.append(scrim);
}

/* ================= início ================= */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
showLock();
