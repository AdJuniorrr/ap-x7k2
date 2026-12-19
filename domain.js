'use strict';
/* Regras de negócio: posições, preço médio, renda fixa, proventos, importação de notas. */

const CLASSES = { acao: 'Ações', fii: 'FIIs', etf: 'ETFs', rf: 'Renda fixa' };
const CLASS_COLOR = { acao: '#2f4fd8', fii: '#5aa85f', etf: '#e0a030', rf: '#8a6bd6' };

function classOf(t, fallback) {
  const q = qmap.get(t); if (q && q.c) return q.c;
  if (fallback) return fallback;
  return /11F?$/.test(t) ? 'fii' : 'acao';
}

/* ---------- posições (preço médio) ---------- */
function qtyAt(t, iso) {
  let q = 0;
  for (const x of state.txs) if (x.t === t && x.d <= iso) q += x.s === 'V' ? -x.qty : x.qty;
  return q;
}

function positions() {
  const by = new Map();
  const txs = [...state.txs].sort((a, b) => a.d.localeCompare(b.d) || (a.s === 'V' ? 1 : 0) - (b.s === 'V' ? 1 : 0));
  for (const x of txs) {
    let p = by.get(x.t);
    if (!p) { p = { t: x.t, n: x.n, l: x.l, k: x.k, c0: x.c, qty: 0, cost: 0, lastP: x.p }; by.set(x.t, p); }
    if (x.s === 'V') { const avg = p.qty > 0 ? p.cost / p.qty : 0; const q = Math.min(x.qty, p.qty); p.cost -= avg * q; p.qty -= q; }
    else { p.qty += x.qty; p.cost += x.qty * x.p; }
    p.lastP = x.p;
  }
  const out = [];
  for (const p of by.values()) {
    if (p.qty <= 0) continue;
    const q = qmap.get(p.t), price = q ? q.p : p.lastP, value = p.qty * price;
    out.push({ t: p.t, n: p.n && p.n !== p.t ? p.n : (q ? q.n : p.t), l: q ? q.l : p.l, k: q ? q.k : p.k,
      c: classOf(p.t, p.c0), qty: p.qty, cost: p.cost, pm: p.cost / p.qty, price, value,
      result: value - p.cost, pct: p.cost > 0 ? (value / p.cost - 1) * 100 : 0, stale: !q });
  }
  return out.sort((a, b) => b.value - a.value);
}

/* ---------- renda fixa (estimativa) ---------- */
const irRate = days => days <= 180 ? .225 : days <= 360 ? .20 : days <= 720 ? .175 : .15;
const IOF_TAB = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3];
const iofRate = days => days >= 1 && days <= 29 ? IOF_TAB[days - 1] / 100 : 0;
function weekdaysBetween(a, b) { // dias úteis (sem feriados) em (a, b]
  let n = 0; const d = new Date(a + 'T12:00:00'), end = new Date(b + 'T12:00:00');
  while (d < end) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}
/* uma caixinha/título pode ter vários aportes em datas diferentes (r.deps); itens antigos têm só r.d/r.amt */
const rfDeps = r => (r.deps && r.deps.length ? r.deps : [{ id: 'x', d: r.d, amt: r.amt }]).slice().sort((x, y) => x.d.localeCompare(y.d));
function rfInfo(r, asOf) { // asOf: saldo em uma data passada (só aportes até essa data)
  const lim = asOf || isoToday();
  const end = r.venc && r.venc < lim ? r.venc : lim;
  const deps = rfDeps(r).filter(x => x.d <= lim);
  if (!deps.length) return { applied: 0, gross: 0, iof: 0, ir: 0, net: 0, days: 0, note: '', parts: [], gain: 0, pct: 0 };
  const out = { applied: 0, gross: 0, iof: 0, ir: 0, net: 0, days: 0, note: '', parts: [] };
  if (r.mode === 'manual') {
    out.applied = deps.reduce((s, x) => s + x.amt, 0);
    out.gross = out.net = r.bal != null ? r.bal : out.applied;
    out.note = r.balAt ? 'saldo informado em ' + fmtDate(r.balAt) : 'saldo informado';
    out.days = Math.max(0, daysBetween(deps[0].d, end));
  } else {
    const rows = cache && cache.cdi ? cache.cdi.rows : null;
    for (const x of deps) {
      let gross = x.amt;
      if (x.d > end) { out.parts.push({ ...x, gross, net: gross, gain: 0 }); out.applied += x.amt; out.gross += gross; out.net += gross; continue; }
      if (r.mode === 'pre') gross = x.amt * Math.pow(1 + r.rate / 100, weekdaysBetween(x.d, end) / 252);
      else if (r.mode === 'cdi') {
        if (!rows || !rows.length || cache.cdi.from > x.d) out.note = 'toque em “Atualizar” para calcular o CDI';
        else {
          let f = 1, last = x.d, lastPc = rows[rows.length - 1][1], est = 0;
          for (const [dd, pc] of rows) if (dd >= x.d && dd < end) { f *= 1 + (pc / 100) * (r.rate / 100); last = dd; lastPc = pc; }
          /* o BC publica o CDI com 1 dia de atraso: dias úteis ainda sem taxa usam a última conhecida (estimativa) */
          const lastRow = rows[rows.length - 1][0];
          for (let d = isoAddDays(lastRow, 1) > x.d ? isoAddDays(lastRow, 1) : x.d; d < end; d = isoAddDays(d, 1)) {
            const wd = new Date(d + 'T12:00:00').getDay();
            if (wd !== 0 && wd !== 6) { f *= 1 + (lastPc / 100) * (r.rate / 100); est++; }
          }
          gross = x.amt * f; if (est) out.note = 'inclui ' + est + (est > 1 ? ' dias úteis estimados' : ' dia útil estimado') + ' (CDI ainda não publicado)';
        }
        /* convenção: o CDI do dia D rende de D até o próximo dia útil → conta o dia da aplicação e não conta hoje */
      }
      const gain = gross - x.amt, days = Math.max(0, daysBetween(x.d, end));
      const taxed = !(r.exempt || gain <= 0);
      const iof = taxed ? gain * iofRate(days) : 0;           // IOF e IR contam a partir da data de CADA aporte
      const ir = taxed ? (gain - iof) * irRate(days) : 0;
      const net = gross - iof - ir;
      out.parts.push({ ...x, gross, net, gain: net - x.amt });
      out.applied += x.amt; out.gross += gross; out.iof += iof; out.ir += ir; out.net += net; out.days = Math.max(out.days, days);
    }
  }
  out.gain = out.net - out.applied; out.pct = out.applied > 0 ? (out.net / out.applied - 1) * 100 : 0;
  return out;
}

/* rendimento mês a mês (líquido): saldo no começo do mês seguinte − saldo no começo do mês − aportes do mês */
function rfMonthly(r) {
  if (r.mode === 'manual') return [];
  const today = isoToday(), first = rfDeps(r)[0].d;
  let y = Number(first.slice(0, 4)), m = Number(first.slice(5, 7)) - 1;
  const out = []; let prevAt = null, prevV = 0;
  for (;;) {
    const ny = m === 11 ? y + 1 : y, nm = (m + 1) % 12, nextFirst = `${ny}-${pad2(nm + 1)}-01`;
    const cur = nextFirst > today, at = cur ? today : nextFirst;
    const v = rfInfo(r, at).net;
    const dep = rfDeps(r).filter(x => (prevAt === null || x.d > prevAt) && x.d <= at).reduce((s, x) => s + x.amt, 0);
    out.push({ y, m, gain: v - prevV - dep, cur });
    if (cur) break;
    prevAt = at; prevV = v; y = ny; m = nm;
  }
  return out;
}

async function fetchCdi() { // CDI diário do Banco Central (série 12)
  const uses = state.rf.filter(r => r.mode === 'cdi'); if (!uses.length) return 0;
  const from = uses.reduce((m, r) => { const e = rfDeps(r)[0].d; return e < m ? e : m; }, isoToday());
  const f = iso => iso.split('-').reverse().join('/');
  const res = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json&dataInicial=${f(from)}&dataFinal=${f(isoToday())}`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  if (!res.ok) throw new Error('Banco Central indisponível (' + res.status + ').');
  const rows = (await res.json()).map(x => [x.data.split('/').reverse().join('-'), parseFloat(x.valor)]).filter(x => isFinite(x[1]));
  cache.cdi = { at: Date.now(), from, rows }; await saveCache();
  return rows.length;
}

/* ---------- totais da carteira ---------- */
function totals() {
  const ps = positions(), rfs = state.rf.map(r => ({ r, i: rfInfo(r) }));
  const byClass = { acao: 0, fii: 0, etf: 0, rf: 0 };
  let invested = 0, value = 0;
  for (const p of ps) { invested += p.cost; value += p.value; byClass[p.c] += p.value; }
  for (const { i } of rfs) { invested += i.applied; value += i.net; byClass.rf += i.net; }
  return { ps, rfs, byClass, invested, value, result: value - invested, pct: invested > 0 ? (value / invested - 1) * 100 : 0 };
}

/* aportado por mês (custo das compras − vendas) — últimos n meses */
function investedByMonth(n) {
  const now = new Date(), out = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); out.push({ key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`, m: d.getMonth(), y: d.getFullYear(), v: 0 }); }
  const idx = new Map(out.map(o => [o.key, o]));
  const add = (iso, v) => { const o = idx.get(iso.slice(0, 7)); if (o) o.v += v; };
  for (const x of state.txs) add(x.d, (x.s === 'V' ? -1 : 1) * x.qty * x.p);
  for (const r of state.rf) for (const x of rfDeps(r)) add(x.d, x.amt);
  return out;
}

/* ---------- proventos ---------- */
function divsOfYear(y) {
  const m = Array.from({ length: 12 }, () => 0);
  for (const d of state.divs) if (d.d.startsWith(String(y))) m[Number(d.d.slice(5, 7)) - 1] += d.v;
  return m;
}
const divsTotal = () => state.divs.reduce((s, d) => s + d.v, 0);
const divYears = () => { const s = new Set(state.divs.map(d => Number(d.d.slice(0, 4)))); s.add(new Date().getFullYear()); return [...s].sort((a, b) => a - b); };

/* ---------- evolução do patrimônio ---------- */
function costAt(iso) { // custo investido (variável + renda fixa) até a data
  const by = new Map(); let total = 0;
  const txs = state.txs.filter(x => x.d <= iso).sort((a, b) => a.d.localeCompare(b.d) || (a.s === 'V' ? 1 : 0) - (b.s === 'V' ? 1 : 0));
  for (const x of txs) {
    const p = by.get(x.t) || { qty: 0, cost: 0 }; by.set(x.t, p);
    if (x.s === 'V') { const avg = p.qty > 0 ? p.cost / p.qty : 0, q = Math.min(x.qty, p.qty); p.cost -= avg * q; p.qty -= q; }
    else { p.qty += x.qty; p.cost += x.qty * x.p; }
  }
  for (const p of by.values()) total += p.cost;
  for (const r of state.rf) for (const x of rfDeps(r)) if (x.d <= iso) total += x.amt;
  return total;
}
function recordSnapshot() { // guarda o patrimônio real do mês corrente (o app só sabe o preço de hoje)
  if (!state) return;
  const v = Math.round(totals().value * 100) / 100; if (v <= 0) return;
  if (!state.snaps) state.snaps = {};
  const key = isoToday().slice(0, 7);
  if (state.snaps[key] !== v) { state.snaps[key] = v; saveState(); }
}
function patrimonyByMonth(n) {
  const now = new Date(), out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1), key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0), endIso = `${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())}`;
    let v, est = false;
    if (i === 0) v = totals().value;
    else if (state.snaps && state.snaps[key] != null) v = state.snaps[key];
    else { v = costAt(endIso); est = true; }
    out.push({ key, m: d.getMonth(), y: d.getFullYear(), v, est });
  }
  return out;
}

/* ---------- proventos automáticos (brapi) ----------
   Para cada ativo seu: proventos por cota com data de pagamento já passada × cotas que você tinha na data-com.
   JCP entra líquido (15% de IR). FII e dividendos de ações são isentos para pessoa física. */
function normDivList(res, since) {
  const cd = res && res.dividendsData && res.dividendsData.cashDividends || [], out = [];
  for (const e of cd) {
    const pay = e.paymentDate ? String(e.paymentDate).slice(0, 10) : null;
    const com = e.lastDatePrior ? String(e.lastDatePrior).slice(0, 10) : (e.exDate ? String(e.exDate).slice(0, 10) : null);
    const rate = Number(e.rate);
    if (!isFinite(rate) || rate <= 0 || !pay || !com || pay < since) continue;
    out.push({ pay, com, rate, label: String(e.label || 'PROVENTO').slice(0, 20).toUpperCase() });
  }
  return out;
}
async function syncDividends(status) {
  const ad = state.autoDiv; if (!ad.on) return { added: 0, fail: 0, n: 0 };
  const tickers = [...new Set(state.txs.map(x => x.t))], today = isoToday(), since = isoAddDays(ad.from || today, -1);
  const have = new Set(state.divs.filter(x => x.auto).map(x => x.auto)), skip = new Set(ad.skip || []);
  const manual = state.divs.filter(x => !x.auto);
  const manualAll = new Set(manual.filter(x => !x.t).map(x => x.d.slice(0, 7)));           // total do mês lançado à mão
  const manualTk = new Set(manual.filter(x => x.t).map(x => x.t + '|' + x.d.slice(0, 7))); // ativo+mês lançado à mão
  let added = 0, fail = 0;
  for (let i = 0; i < tickers.length; i++) {
    const t = tickers[i];
    if (status) status.textContent = `Proventos… ${i + 1}/${tickers.length}`;
    let list;
    try { const r = await brapiGet(`/api/quote/${encodeURIComponent(t)}?dividends=true`); list = normDivList(r.results && r.results[0], since); }
    catch (e) { if (/Token/.test(e.message)) throw e; fail++; continue; }
    for (const e of list) {
      if (e.pay > today) continue;
      const qty = qtyAt(t, e.com); if (qty <= 0) continue;
      const key = `${t}|${e.pay}|${e.label}`, ym = e.pay.slice(0, 7);
      if (have.has(key) || skip.has(key) || manualAll.has(ym) || manualTk.has(t + '|' + ym)) continue;
      const v = Math.round(e.rate * qty * (e.label === 'JCP' ? 0.85 : 1) * 100) / 100; if (v <= 0) continue;
      state.divs.push({ id: uid(), d: e.pay, t, v, auto: key }); have.add(key); added++;
    }
  }
  ad.lastAt = Date.now(); await saveState();
  return { added, fail, n: tickers.length };
}

/* ---------- calendário de proventos (ativos que você tem hoje) ---------- */
async function fetchDivCal(status) {
  const held = positions().filter(p => p.c !== 'rf'), by = {}, since = isoAddDays(isoToday(), -430);
  let fail = 0;
  for (let i = 0; i < held.length; i++) {
    const t = held[i].t;
    if (status) status.textContent = `Calendário de proventos… ${i + 1}/${held.length}`;
    try { const r = await brapiGet(`/api/quote/${encodeURIComponent(t)}?dividends=true`); by[t] = normDivList(r.results && r.results[0], since); }
    catch (e) { if (/Token/.test(e.message)) throw e; fail++; }
  }
  cache.divcal = { at: Date.now(), by }; await saveCache();
  return { n: held.length, fail };
}
// 12 meses a partir do atual: o que já foi anunciado (confirmado) + repetição do que o ativo pagou nesse mês nos últimos 12 meses (previsto)
function divCalendar() {
  const dc = cache && cache.divcal; if (!dc) return null;
  const today = isoToday(), now = new Date(), months = [];
  for (let i = 0; i < 12; i++) { const m = new Date(now.getFullYear(), now.getMonth() + i, 1); months.push({ key: `${m.getFullYear()}-${pad2(m.getMonth() + 1)}`, y: m.getFullYear(), m: m.getMonth(), items: [], total: 0 }); }
  const idx = new Map(months.map(o => [o.key, o])), net = e => e.rate * (e.label === 'JCP' ? 0.85 : 1);
  for (const p of positions()) {
    const list = dc.by[p.t]; if (!list) continue;
    const have = new Set();
    for (const e of list) {                       // anunciados ou já pagos neste mês
      const o = idx.get(e.pay.slice(0, 7)); if (!o) continue;
      const q = e.com <= today ? qtyAt(p.t, e.com) : p.qty; if (q <= 0) continue;
      const v = Math.round(net(e) * q * 100) / 100;
      o.items.push({ t: p.t, pay: e.pay, v, kind: e.pay < today ? 'pago' : 'confirmado', p }); have.add(o.key);
    }
    for (const o of months) {                     // previsão pelo histórico do mesmo mês
      if (have.has(o.key)) continue;
      const past = list.filter(e => e.pay < today && Number(e.pay.slice(5, 7)) - 1 === o.m && e.pay >= isoAddDays(today, -400));
      if (!past.length) continue;
      const v = Math.round(past.reduce((s, e) => s + net(e), 0) * p.qty * 100) / 100; if (v <= 0) continue;
      o.items.push({ t: p.t, pay: null, v, kind: 'previsto', p });
    }
  }
  for (const o of months) { o.items.sort((a, b) => (a.pay || '9').localeCompare(b.pay || '9') || b.v - a.v); o.total = o.items.reduce((s, x) => s + x.v, 0); }
  return months;
}

/* ---------- importar das Notas (texto colado) ---------- */
const MES_IDX = { janeiro: 1, fevereiro: 2, marco: 3, março: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
function parseNotes(text) {
  const lines = text.split(/\r?\n/).map(s => s.replace(/ /g, ' ').trim()).filter(Boolean);
  const txs = [], divs = [], skipped = [];
  let y = null, m = null, day = null, ticker = null;
  for (const ln of lines) {
    const mon = ln.match(/^([A-Za-zÀ-ú]+)\s*\/\s*(\d{2,4})\s*(?:-\s*R\$\s*([\d.,]+))?\s*$/);
    if (mon && MES_IDX[mon[1].toLowerCase()]) {
      const yy = Number(mon[2]) < 100 ? 2000 + Number(mon[2]) : Number(mon[2]), mm = MES_IDX[mon[1].toLowerCase()];
      if (mon[3] !== undefined) { divs.push({ d: `${yy}-${pad2(mm)}-01`, t: '', v: parseBR(mon[3]), src: 'notas' }); }
      else { y = yy; m = mm; day = null; ticker = null; }
      continue;
    }
    const dia = ln.match(/^Dia\s+(\d{1,2})\b/i);
    if (dia) { day = Number(dia[1]); ticker = null; continue; }
    if (/^[A-Z]{4}\d{1,2}[A-Z]?$/.test(ln)) { ticker = ln; continue; }
    const buy = ln.match(/^(\d+)\s*(?:cotas?|a[cç][oõ]es?|unidades?)\s*-\s*R\$\s*([\d.,]+)/i);
    if (buy) {
      if (!ticker || !y || !m || !day) { skipped.push(ln); continue; }
      txs.push({ id: uid(), d: `${y}-${pad2(m)}-${pad2(day)}`, t: ticker, qty: Number(buy[1]), p: parseBR(buy[2]), s: 'C', src: 'notas' });
      continue;
    }
    if (/R\$/.test(ln) && !/^(Total|Dia|Compra)/i.test(ln)) skipped.push(ln);
  }
  return { txs, divs, skipped };
}
