'use strict';
/* Núcleo: utilidades, criptografia, Face ID/PIN, armazenamento cifrado e cotações.
   Tudo que é salvo fica cifrado (AES-256-GCM). A chave dos dados (DEK) é protegida por
   (a) Face ID via passkey/PRF e (b) PIN de recuperação (PBKDF2). */

/* ================= utilidades ================= */
const enc = new TextEncoder(), dec = new TextDecoder();
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = n => BRL.format(Math.round((Number(n) || 0) * 100) / 100);
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
const pctTxt = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2).replace('.', ',') + '%';
const IDLE_MS = 5 * 60 * 1000;
const MAX_PIN_FAILS = 5;
const PBKDF2_ITER = 600000;
const MESES_NOME = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const pad2 = n => String(n).padStart(2, '0');
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const fmtDate = iso => iso ? iso.split('-').reverse().join('/') : '';
const isoAddDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
/* número em formato brasileiro: "9,44", "R$ 1.234,50", "9.44" */
function parseBR(s) {
  s = String(s == null ? '' : s).replace(/[^\d.,-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s); return isFinite(n) ? n : 0;
}
const uid = () => toB64(rand(6)).replace(/[+/=]/g, 'x');

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const rand = n => crypto.getRandomValues(new Uint8Array(n));
function toB64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
  return navigator.credentials.create({ publicKey: {
    rp: { name: 'Aporte' },
    user: { id: rand(16), name: 'aporte', displayName: 'Aporte' },
    challenge: rand(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required' },
    extensions: { prf: { eval: { first: prfSalt } } },
    timeout: 60000
  } });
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
const META = 'ap.meta', DATA = 'ap.data', QUOTES = 'ap.quotes', CACHE = 'ap.cache';
const getMeta = () => { try { return JSON.parse(localStorage.getItem(META)); } catch { return null; } };
const setMeta = m => localStorage.setItem(META, JSON.stringify(m));

let dek = null;       // chave dos dados, só em memória enquanto desbloqueado
let state = null;     // dados do usuário
let quotes = [];      // [{t,n,p,l,k,c}]
let qmap = new Map(); // ticker -> cotação
let cache = null;     // { div:{ticker:{at,list}}, cdi:{at,from,rows} }
let busy = false;     // evita bloquear enquanto o Face ID está aberto

const newState = () => ({ aporte: 0, items: [], token: '', quotesAt: null, txs: [], divs: [], rf: [], snaps: {}, autoDiv: { on: false, from: '', skip: [], lastAt: 0 } });
function setQuotes(list) { quotes = list; qmap = new Map(list.map(q => [q.t, q])); }

async function saveState() { if (dek && state) localStorage.setItem(DATA, await aesEnc(dek, enc.encode(JSON.stringify(state)))); }
async function saveQuotes() { if (dek) localStorage.setItem(QUOTES, await aesEnc(dek, enc.encode(JSON.stringify(quotes)))); }
async function saveCache() { if (dek && cache) localStorage.setItem(CACHE, await aesEnc(dek, enc.encode(JSON.stringify(cache)))); }
async function loadAll() {
  state = newState(); setQuotes([]); cache = { div: {}, cdi: null };
  try { const d = localStorage.getItem(DATA); if (d) Object.assign(state, JSON.parse(dec.decode(await aesDec(dek, d)))); } catch {}
  try { const q = localStorage.getItem(QUOTES); if (q) setQuotes(JSON.parse(dec.decode(await aesDec(dek, q)))); } catch {}
  try { const c = localStorage.getItem(CACHE); if (c) Object.assign(cache, JSON.parse(dec.decode(await aesDec(dek, c)))); } catch {}
  for (const k of ['items', 'txs', 'divs', 'rf']) if (!Array.isArray(state[k])) state[k] = [];
  if (!state.snaps || typeof state.snaps !== 'object') state.snaps = {};
  state.autoDiv = Object.assign({ on: false, from: '', skip: [], lastAt: 0 }, state.autoDiv || {});
}
function wipe() {
  [META, DATA, QUOTES, CACHE].forEach(k => localStorage.removeItem(k));
  idb.clear().catch(() => {});
  dek = null; state = null; setQuotes([]); cache = null;
}

/* ================= bloqueio / desbloqueio ================= */
const root = document.getElementById('root');
let idleTimer = null;

function lock(msg) {
  dek = null; state = null; setQuotes([]); cache = null;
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
    const secret = await assertPasskey(fromB64(meta.credId), fromB64(meta.prfSalt));
    if (meta.mode === 'prf') {
      if (!secret) throw new Error('Face ID não devolveu a chave. Use o PIN.');
      dek = await importDek(await aesDec(await prfKey(secret), meta.wFace));
    } else { // 'gate': Face ID libera a chave guardada no aparelho
      const wrapKey = await idb.get('devkey');
      if (!wrapKey) throw new Error('Chave do aparelho não encontrada. Use o PIN.');
      dek = await importDek(await aesDec(wrapKey, meta.wFace));
    }
  } finally { busy = false; }
}
async function unlockWithPin(meta, pin) {
  const key = await pinKey(pin, fromB64(meta.pinSalt));
  dek = await importDek(await aesDec(key, meta.wPin)); // lança erro se o PIN estiver errado
}
async function checkPin(pin) { // confere o PIN sem alterar a sessão
  const meta = getMeta();
  try { await aesDec(await pinKey(pin, fromB64(meta.pinSalt)), meta.wPin); return true; } catch { return false; }
}
async function enter() {
  await loadAll(); resetIdle(); renderApp();
  // CDI do Banco Central é público (sem token): atualiza sozinho ao abrir o app se o último download tem mais de 6 horas
  try {
    const stale = !(cache && cache.cdi) || Date.now() - cache.cdi.at > 6 * 3600e3;
    if (typeof fetchCdi === 'function' && state.rf.some(r => r.mode === 'cdi') && stale) { if (await fetchCdi()) renderApp(); }
  } catch { /* sem internet: mantém o último cálculo */ }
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
      if (m.fails >= MAX_PIN_FAILS) { wipe(); return showSetup('PIN errado várias vezes: dados locais apagados. Configure de novo (importe o backup, se tiver).'); }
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
  dek = dekKey; state = newState(); setQuotes([]); cache = { div: {}, cdi: null };
  await saveState();
}

/* ================= brapi.dev ================= */
const validLogo = u => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === 'icons.brapi.dev' ? x.href : ''; } catch { return ''; } };

async function brapiGet(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch('https://brapi.dev' + path, { headers: state.token ? { Authorization: 'Bearer ' + state.token } : {}, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (res.status === 429) { await sleep((Number(res.headers.get('Retry-After')) || 20) * 1000); continue; }
    if (res.status === 401 || res.status === 403) throw new Error('Token da brapi recusado. Confira em ⚙️.');
    if (!res.ok) { const e = new Error('Erro da brapi (' + res.status + ').'); e.status = res.status; throw e; }
    return res.json();
  }
  throw new Error('Limite de requisições da brapi. Tente em 1 minuto.');
}

/* classe do ativo: acao | fii | etf */
function classFromBrapi(s) {
  if (s.type === 'stock') return 'acao';
  return String(s.subType || '').toLowerCase() === 'etf' ? 'etf' : 'fii';
}

async function refreshQuotes(status) {
  const out = []; let page = 1, total = 1;
  do {
    if (status) status.textContent = `Baixando cotações… ${page}/${total}`;
    const d = await brapiGet(`/api/quote/list?limit=1000&page=${page}`);
    total = Number(d.totalPages) || 1;
    for (const s of d.stocks || []) {
      if (s.type !== 'stock' && s.type !== 'fund') continue;
      const p = Number(s.close);
      if (typeof s.stock !== 'string' || !/^[A-Z0-9]{4,8}$/.test(s.stock) || !isFinite(p) || p <= 0) continue;
      out.push({ t: s.stock, n: String(s.name || s.stock).slice(0, 80), p, l: validLogo(s.logo), k: s.type, c: classFromBrapi(s) });
    }
    page++;
  } while (page <= total);
  if (!out.length) throw new Error('A brapi não devolveu ativos.');
  setQuotes(out); state.quotesAt = Date.now();
  for (const it of state.items) { const q = qmap.get(it.t); if (q) it.p = q.p; }
  await saveQuotes(); await saveState();
  return out.length;
}
