'use strict';
/* Telas: Carteira, Proventos e Aporte (calculadora) + folhas de lançamento. */

let tab = 'cart';
let provYear = new Date().getFullYear();
let searchText = '';

/* ================= componentes ================= */
function toast(msg) {
  document.querySelectorAll('.toast').forEach(e => e.remove());
  const t = h('div', { class: 'toast' }, msg); document.body.append(t); setTimeout(() => t.remove(), 3500);
}
function sheet(title, ...kids) {
  const body = h('div', { class: 'sheet', role: 'dialog' }, title ? h('h3', {}, title) : null, ...kids);
  const scrim = h('div', { class: 'scrim', onclick: e => { if (e.target === scrim) close(); } }, body);
  const close = () => scrim.remove();
  document.body.append(scrim);
  return { close, body };
}
function icon(q) {
  const useLogo = q.l && (q.c ? q.c === 'acao' : q.k === 'stock');
  const box = h('div', { class: 'ico' + (useLogo ? ' logo' : '') });
  const initial = () => box.replaceChildren((q.t || '?')[0]);
  if (useLogo) {
    const img = h('img', { src: q.l, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { box.classList.remove('logo'); initial(); });
    box.append(img);
  } else initial();
  return box;
}
/* encurta nomes longos da B3 (ex.: "… FUNDO DE INVESTIMENTO IMOBILIÁRIO - FII - RESPONSABILIDADE LIMITADA") */
function shortName(n) {
  return String(n).replace(/\s*-?\s*RESPONSABILIDADE LIMITADA/i, '').replace(/\s*-\s*FII\b/i, '')
    .replace(/FUNDO DE INVESTIMENTO IMOBILI[ÁA]RIO/i, 'FII').replace(/FUNDO DE INVESTIMENTO (NAS CADEIAS PRODUTIVAS )?AGROINDUSTRIAIS?/i, 'FIAGRO')
    .replace(/CLASSE DE [ÍI]NDICE/i, '').replace(/\s{2,}/g, ' ').replace(/[\s-]+$/, '').trim();
}
function row(q, sub, right, onclick) {
  return h('button', { class: 'row', onclick },
    icon(q),
    h('div', { class: 'meta' }, h('b', {}, shortName(q.n)), h('span', {}, sub == null ? q.t : sub)),
    h('div', { class: 'val' }, right));
}
const delta = (v, p) => h('span', { class: v >= 0 ? 'up' : 'down' }, (v >= 0 ? '↑ ' : '↓ ') + Math.abs(p).toFixed(2).replace('.', ',') + '%');
const label = (t, ...kids) => h('label', { class: 'flabel' }, t, ...kids);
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
function barChart(vals, labels, hi) {
  const max = Math.max(...vals, 1e-9);
  return h('div', { class: 'chart' }, vals.map((v, i) => {
    const bar = h('i'); bar.style.height = (v > 0 ? Math.max(4, v / max * 100) : 0) + '%';
    return h('button', { class: 'col' + (i === hi ? ' hi' : ''), onclick: () => toast(`${labels[i].full}: ${money(v)}`) },
      h('div', { class: 'barwrap' }, bar), h('span', {}, labels[i].s));
  }));
}

/* ================= moldura / abas ================= */
const TABS = [['cart', '📊', 'Carteira'], ['ativos', '💼', 'Ativos'], ['hist', '🧾', 'Histórico'], ['prov', '💰', 'Proventos'], ['calc', '🧮', 'Calculadora']];
function renderApp() {
  if (!state) return;
  const titles = { cart: 'Carteira', ativos: 'Ativos', hist: 'Histórico', prov: 'Proventos', calc: 'Calculadora' };
  const views = { cart: viewCart, ativos: viewAtivos, hist: viewHist, prov: viewProv, calc: viewAporte };
  const view = views[tab]();
  const tabBtn = ([id, ico, txt]) => h('button', { class: 'tabbtn' + (tab === id ? ' on' : ''), onclick: () => { if (tab !== id) { tab = id; searchText = ''; renderApp(); window.scrollTo(0, 0); } } }, h('span', {}, ico), h('b', {}, txt));
  root.replaceChildren(
    h('div', { class: 'app' },
      h('div', { class: 'topbar' }, h('h1', {}, titles[tab]),
        h('div', { class: 'actions' },
          h('button', { class: 'iconbtn', 'aria-label': 'Configurações', onclick: openSettings }, '⚙️'),
          h('button', { class: 'iconbtn', 'aria-label': 'Bloquear', onclick: () => lock() }, '🔒'))),
      view),
    h('nav', { class: 'tabbar' }, TABS.map(tabBtn)));
}

async function doRefresh(btn, status) {
  if (!state.token) { toast('Cole seu token da brapi em ⚙️.'); return openSettings(); }
  btn.disabled = true;
  try {
    const n = await refreshQuotes(status); let extra = '';
    if (state.rf.some(r => r.mode === 'cdi')) { status.textContent = 'Baixando CDI…'; try { await fetchCdi(); } catch { extra = ' (CDI falhou)'; } }
    let dv = '';
    if (state.autoDiv.on) { try { const r = await syncDividends(status); if (r.added) dv = ` · ${r.added} provento(s) novo(s)`; } catch { dv = ' (proventos falharam)'; } }
    if (cache.divcal) { try { status.textContent = 'Calendário de proventos…'; await fetchDivCal(status); } catch { dv += ' (calendário falhou)'; } }
    toast(`${n} ativos atualizados${extra}${dv}`);
  } catch (e) { toast(e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message); }
  finally { renderApp(); }
}
function quoteBar() {
  const when = state.quotesAt ? new Date(state.quotesAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null;
  const status = h('span', {}, when ? `Cotações de ${when}` : 'Sem cotações — atualize');
  const btn = h('button', { class: 'pill', onclick: () => doRefresh(btn, status) }, 'Atualizar cotações');
  return h('div', { class: 'quotebar' }, status, btn);
}

/* acordeão: meses fechados por padrão (só o mais recente abre), para a lista não crescer sem fim */
const expanded = {};
function accordion(key, title, total, body, defOpen) {
  let open = key in expanded ? expanded[key] : defOpen;
  const chev = h('span', { class: 'chev' + (open ? ' open' : '') }, '›');
  const box = h('div', { class: open ? '' : 'hidden' }, body);
  const head = h('button', { class: 'acchead', onclick: () => { open = !open; expanded[key] = open; box.classList.toggle('hidden', !open); chev.classList.toggle('open', open); } },
    h('b', {}, title), h('span', { class: 'accv' }, total), chev);
  return h('div', { class: 'acc' }, head, box);
}
function yearSwitch(years, cur, set) {
  const i = years.indexOf(cur);
  return h('div', { class: 'yearsw' },
    h('button', { class: 'iconbtn', disabled: i <= 0, onclick: () => { set(years[i - 1]); renderApp(); } }, '‹'),
    h('b', {}, String(cur)),
    h('button', { class: 'iconbtn', disabled: i >= years.length - 1, onclick: () => { set(years[i + 1]); renderApp(); } }, '›'));
}

/* ================= CARTEIRA (visão geral) ================= */
function viewCart() {
  recordSnapshot();
  const T = totals(), now = new Date();
  const empty = !T.ps.length && !T.rfs.length;
  const monthDivs = divsOfYear(now.getFullYear())[now.getMonth()];

  const hero = h('div', { class: 'card hero' },
    h('label', {}, 'Patrimônio'),
    h('div', { class: 'big' }, money(T.value)),
    h('div', { class: 'sub' }, `Investido ${money(T.invested)} · `, h('span', { class: T.result >= 0 ? 'up' : 'down' }, `${signed(T.result)} (${pctTxt(T.pct)})`)),
    h('div', { class: 'brk' },
      h('div', {}, h('span', {}, 'Renda variável'), h('b', {}, money(T.byClass.acao + T.byClass.fii + T.byClass.etf))),
      h('div', {}, h('span', {}, 'Renda fixa'), h('b', {}, money(T.byClass.rf)))),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, 'Proventos (mensal)'), h('b', {}, money(monthDivs))),
      h('div', { class: 'stat' }, h('small', {}, 'Proventos (total)'), h('b', {}, money(divsTotal())))));

  const parts = ['acao', 'fii', 'etf', 'rf'].filter(c => T.byClass[c] > 0);
  const alloc = parts.length ? h('div', { class: 'card' },
    h('label', {}, 'Distribuição'),
    h('div', { class: 'seg' }, parts.map(c => { const i = h('i'); i.style.width = (T.byClass[c] / T.value * 100) + '%'; i.style.background = CLASS_COLOR[c]; return i; })),
    h('div', { class: 'legend' }, parts.map(c => { const dot = h('i'); dot.style.background = CLASS_COLOR[c]; return h('span', {}, dot, `${CLASSES[c]} ${(T.byClass[c] / T.value * 100).toFixed(0)}%`); }))) : null;

  const evo = patrimonyByMonth(12), anyEst = evo.some(o => o.est && o.v > 0);
  const chart = !empty ? h('div', { class: 'card' }, h('label', {}, 'Evolução do patrimônio'),
    barChart(evo.map(o => o.v), evo.map(o => ({ s: MESES_NOME[o.m].slice(0, 3).toLowerCase(), full: `${MESES_NOME[o.m]}/${String(o.y).slice(2)}${o.est ? ' (valor investido)' : ''}` })), 11),
    anyEst ? h('p', { class: 'note' }, 'Meses antigos mostram o valor investido (o app não tem o preço daquela época). Daqui para frente ele guarda o patrimônio real de cada mês.') : null) : null;

  return h('div', {}, hero, alloc, chart, divCalCard(), quoteBar(),
    empty ? h('div', { class: 'empty' }, 'Carteira vazia. Na aba Ativos toque em “+ Compra”, registre um aporte na Calculadora, ou importe suas Notas em ⚙️.') : null);
}
function divCalCard() {
  if (!positions().some(p => p.c !== 'rf')) return null;
  const months = divCalendar();
  const card = h('div', { class: 'card' }, h('label', {}, 'Calendário de proventos'));
  if (!months) {
    const msg = h('p', { class: 'note' }, 'Veja em que meses cada ativo seu costuma pagar e quanto deve cair. Usa o histórico da brapi (precisa do token).');
    const btn = h('button', { class: 'btn', onclick: async () => {
      if (!state.token) { toast('Cole seu token da brapi em ⚙️.'); return openSettings(); }
      btn.disabled = true; msg.textContent = 'Buscando…';
      try { const r = await fetchDivCal(msg); if (r.fail === r.n && r.n) toast('A brapi não devolveu proventos agora. Tente depois.'); } catch (e) { toast(e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message); }
      renderApp();
    } }, 'Carregar calendário');
    card.append(msg, btn); return card;
  }
  const withItems = months.filter(o => o.items.length);
  const first = withItems[0];
  if (!withItems.length) card.append(h('p', { class: 'note' }, 'Nenhum provento encontrado para os seus ativos nos últimos 12 meses.'));
  for (const o of withItems) {
    const est = o.items.some(x => x.kind === 'previsto');
    const rows = h('ul', { class: 'list' }, o.items.map(x => {
      const when = x.kind === 'previsto' ? 'previsto' : `${x.kind} ${fmtDate(x.pay).slice(0, 5)}`;
      return h('li', {}, row(x.p, `${x.t} · ${when}`, h('b', {}, (x.kind === 'previsto' ? '~' : '') + money(x.v)), () => openPosition(x.t)));
    }));
    card.append(accordion('cal:' + o.key, `${MESES_NOME[o.m]}/${String(o.y).slice(2)}`, (est ? '~' : '') + money(o.total), rows, o === first));
  }
  card.append(h('p', { class: 'note' }, 'Confirmado = já anunciado. Previsto (~) = repete o que o ativo pagou nesse mês no último ano, com as cotas que você tem hoje; pode mudar. JCP já com 15% de IR descontado.'));
  const upd = h('button', { class: 'mini', onclick: async () => {
    if (!state.token) { toast('Cole seu token da brapi em ⚙️.'); return openSettings(); }
    upd.disabled = true; upd.textContent = 'Atualizando…';
    try { await fetchDivCal(upd); } catch (e) { toast(e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message); }
    renderApp();
  } }, 'Atualizar calendário');
  card.append(h('div', { class: 'btnrow' }, upd));
  return card;
}
const rfRateTxt = r => r.mode === 'cdi' ? `${String(r.rate).replace('.', ',')}% do CDI` : r.mode === 'pre' ? `${String(r.rate).replace('.', ',')}% a.a.` : 'saldo manual';

/* ================= ATIVOS (detalhe por ativo, estilo app de banco) ================= */
let seg = 'rv';
function viewAtivos() {
  const T = totals();
  const cost = seg === 'rv' ? T.ps.reduce((s, p) => s + p.cost, 0) : T.rfs.reduce((s, x) => s + x.i.applied, 0);
  const value = seg === 'rv' ? T.ps.reduce((s, p) => s + p.value, 0) : T.rfs.reduce((s, x) => s + x.i.net, 0);
  const res = value - cost;
  const monthGain = seg === 'rf' ? T.rfs.reduce((s, x) => { const mm = rfMonthly(x.r); return s + (mm.length ? mm[mm.length - 1].gain : 0); }, 0) : 0;
  const when = state.quotesAt ? new Date(state.quotesAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'sem cotações';
  const line = (k, v) => h('div', { class: 'pl' }, h('span', {}, k), h('b', {}, v));

  const segCtl = h('div', { class: 'segctl' },
    h('button', { class: seg === 'rv' ? 'on' : '', onclick: () => { seg = 'rv'; renderApp(); } }, 'Renda variável'),
    h('button', { class: seg === 'rf' ? 'on' : '', onclick: () => { seg = 'rf'; renderApp(); } }, 'Renda fixa'));

  const head = h('div', { class: 'card hero' },
    h('div', { class: 'headline' }, h('label', {}, 'Total investido'), h('small', {}, 'Atualizado ' + when)),
    h('div', { class: 'big' }, money(cost)),
    h('div', { class: 'sub' }, h('span', { class: res >= 0 ? 'up' : 'down' }, `${res >= 0 ? '↑' : '↓'} ${money(Math.abs(res))}`), ' de rendimento'),
    seg === 'rf' && T.rfs.some(x => x.r.mode !== 'manual') ? h('div', { class: 'sub' }, h('span', { class: monthGain >= 0 ? 'up' : 'down' }, signed(monthGain)), ` em ${MESES_NOME[new Date().getMonth()].toLowerCase()}`) : null);

  const cards = [];
  if (seg === 'rv') {
    for (const c of ['acao', 'fii', 'etf']) {
      const list = T.ps.filter(p => p.c === c); if (!list.length) continue;
      cards.push(h('h2', {}, CLASSES[c], h('small', {}, money(T.byClass[c]))));
      for (const p of list) {
        cards.push(h('div', { class: 'pcard' },
          h('button', { class: 'phead', onclick: () => openPosition(p.t) }, icon(p),
            h('div', { class: 'meta' }, h('b', {}, shortName(p.n)), h('span', {}, p.t)), h('span', { class: 'chev' }, '›')),
          h('div', { class: 'pvalue' }, h('b', {}, money(p.value)), h('span', { class: p.result >= 0 ? 'up' : 'down' }, `${p.result >= 0 ? '↑' : '↓'} ${money(Math.abs(p.result))} (${Math.abs(p.pct).toFixed(2).replace('.', ',')}%)`)),
          line('Quantidade', String(p.qty)), line('Preço médio', money(p.pm)), line('Custo total', money(p.cost)),
          line(p.stale ? 'Cotação (último preço seu)' : 'Cotação', money(p.price)), line('Peso', (T.value > 0 ? p.value / T.value * 100 : 0).toFixed(2).replace('.', ',') + '%'),
          h('div', { class: 'btnrow' },
            h('button', { class: 'mini', onclick: () => openTx({ q: p, side: 'C' }) }, 'Comprar'),
            h('button', { class: 'mini', onclick: () => openTx({ q: p, side: 'V' }) }, 'Vender'))));
      }
    }
    if (!T.ps.length) cards.push(h('div', { class: 'empty' }, 'Nenhum ativo de renda variável ainda.'));
  } else {
    for (const { r, i } of T.rfs) {
      cards.push(h('div', { class: 'pcard' },
        h('button', { class: 'phead', onclick: () => openRf(r) }, icon({ t: r.kind || 'RF', c: 'rf' }),
          h('div', { class: 'meta' }, h('b', {}, r.name), h('span', {}, `${r.kind} · ${rfRateTxt(r)}`)), h('span', { class: 'chev' }, '›')),
        h('div', { class: 'pvalue' }, h('b', {}, money(i.net)), h('span', { class: i.gain >= 0 ? 'up' : 'down' }, `${i.gain >= 0 ? '↑' : '↓'} ${money(Math.abs(i.gain))} (${Math.abs(i.pct).toFixed(2).replace('.', ',')}%)`)),
        (() => { const mm = rfMonthly(r); if (!mm.length) return null; const g = mm[mm.length - 1].gain; return h('div', { class: 'pl' }, h('span', {}, 'Rendeu em ' + MESES_NOME[new Date().getMonth()].toLowerCase()), h('b', { class: g >= 0 ? 'up' : 'down' }, signed(g))); })(),
        line('Valor aplicado', money(i.applied)), line('Valor bruto', money(i.gross)), i.iof > 0 ? line('IOF estimado', money(i.iof)) : null, line(r.exempt ? 'IR (isento)' : 'IR estimado', money(i.ir)),
        rfDeps(r).length > 1 ? line('Aportes', rfDeps(r).length + ' · desde ' + fmtDate(rfDeps(r)[0].d)) : line('Aplicação', fmtDate(rfDeps(r)[0].d)), r.venc ? line('Vencimento', fmtDate(r.venc)) : null,
        line('Peso', (T.value > 0 ? i.net / T.value * 100 : 0).toFixed(2).replace('.', ',') + '%'),
        h('div', { class: 'btnrow' }, h('button', { class: 'mini', onclick: () => openRfDep(r) }, '+ Aporte'), h('button', { class: 'mini', onclick: () => openRf(r) }, 'Editar'))));
    }
    if (!T.rfs.length) cards.push(h('div', { class: 'empty' }, 'Nenhuma renda fixa ainda.'));
  }

  return h('div', {}, segCtl, head, quoteBar(),
    h('button', { class: 'btn', onclick: () => seg === 'rv' ? openTx({ side: 'C' }) : openRf() }, seg === 'rv' ? '+ Nova compra' : '+ Nova renda fixa'),
    cards);
}

/* ================= HISTÓRICO (aportes por mês) ================= */
let histYear = new Date().getFullYear();
function viewHist() {
  const entries = [];
  for (const x of state.txs) entries.push({ d: x.d, x, total: (x.s === 'V' ? -1 : 1) * x.qty * x.p });
  for (const r of state.rf) for (const x of rfDeps(r)) entries.push({ d: x.d, r, total: x.amt });
  entries.sort((a, b) => b.d.localeCompare(a.d));
  const years = [...new Set([...entries.map(e => Number(e.d.slice(0, 4))), new Date().getFullYear()])].sort((a, b) => a - b);
  if (!years.includes(histYear)) histYear = years[years.length - 1];
  const inYear = entries.filter(e => e.d.startsWith(String(histYear)));
  const yearTotal = inYear.reduce((s, e) => s + e.total, 0);

  const hero = h('div', { class: 'card hero' }, yearSwitch(years, histYear, y => { histYear = y; }),
    h('label', {}, `Aportado em ${histYear}`), h('div', { class: 'big' }, money(yearTotal)),
    h('div', { class: 'sub' }, `${inYear.length} lançamento(s)`));

  const months = [];
  for (let m = 11; m >= 0; m--) {
    const key = `${histYear}-${pad2(m + 1)}`, list = inYear.filter(e => e.d.startsWith(key)); if (!list.length) continue;
    const tot = list.reduce((s, e) => s + e.total, 0);
    const rows = h('ul', { class: 'list' }, list.map(e => {
      if (e.x) { const x = e.x, q = qmap.get(x.t); const it = { t: x.t, n: (q && q.n) || x.n, l: (q && q.l) || x.l, k: x.k, c: classOf(x.t, x.c) };
        return h('li', {}, row(it, `${fmtDate(x.d)} · ${x.qty} × ${money(x.p)}${x.s === 'V' ? ' · venda' : ''}`, h('b', {}, (x.s === 'V' ? '− ' : '') + money(x.qty * x.p)), () => openPosition(x.t))); }
      const r = e.r; return h('li', {}, row({ t: r.kind || 'RF', n: r.name, c: 'rf' }, `${fmtDate(e.d)} · aplicação em ${r.kind}`, h('b', {}, money(e.total)), () => openRf(r)));
    }));
    months.push(accordion('hist:' + key, `${MESES_NOME[m]}/${String(histYear).slice(2)}`, money(tot), rows, months.length === 0));
  }
  return h('div', {}, hero, months.length ? months : h('div', { class: 'empty' }, 'Nenhum lançamento neste ano.'));
}

/* ---------- posição ---------- */
function openPosition(t) {
  const p = positions().find(x => x.t === t); if (!p) return;
  const myDivs = state.divs.filter(d => d.t === t), received = myDivs.reduce((s, d) => s + d.v, 0);
  const from = isoAddDays(isoToday(), -365), div12 = myDivs.filter(d => d.d > from).reduce((s, d) => s + d.v, 0);
  const line = (k, v, cls) => h('div', {}, k, h('span', { class: cls || '' }, v));
  const { close, body } = sheet(null);
  const txs = state.txs.filter(x => x.t === t).sort((a, b) => b.d.localeCompare(a.d));
  body.append(
    row(p, null, h('b', {}, money(p.price)), () => {}),
    h('div', { class: 'sum' },
      line('Quantidade', String(p.qty)), line('Preço médio', money(p.pm)), line('Custo total', money(p.cost)),
      line('Valor atual', money(p.value)), line('Resultado', `${signed(p.result)} (${pctTxt(p.pct)})`, p.result >= 0 ? 'up' : 'down'),
      line('Proventos recebidos', money(received)), line('Yield s/ custo (12m)', p.cost > 0 ? (div12 / p.cost * 100).toFixed(2).replace('.', ',') + '%' : '—')),
    p.stale ? h('p', { class: 'note' }, 'Sem cotação atual deste ativo: usando o último preço que você registrou.') : null,
    h('div', { class: 'btnrow' },
      h('button', { class: 'btn', onclick: () => { close(); openTx({ q: p, side: 'C' }); } }, 'Comprar mais'),
      h('button', { class: 'btn sec', onclick: () => { close(); openTx({ q: p, side: 'V' }); } }, 'Vender')),
    h('button', { class: 'btn sec', onclick: () => { close(); openDiv(t); } }, 'Lançar provento'),
    h('h3', { class: 'mt' }, 'Histórico'),
    h('ul', { class: 'list' }, txs.map(x => h('li', { class: 'hist' },
      h('span', {}, `${fmtDate(x.d)} · ${x.s === 'V' ? 'Venda' : 'Compra'} ${x.qty} × ${money(x.p)}`),
      h('button', { class: 'x', 'aria-label': 'Apagar', onclick: () => {
        if (!confirm('Apagar este lançamento?')) return;
        state.txs = state.txs.filter(y => y.id !== x.id); saveState(); close(); renderApp(); if (positions().some(z => z.t === t)) openPosition(t);
      } }, '✕')))),
    h('button', { class: 'btn sec', onclick: close }, 'Fechar'));
}

/* ---------- compra / venda ---------- */
function openTx({ q, side }) {
  let sel = q ? { t: q.t, n: q.n, l: q.l, k: q.k, c: q.c, p: (qmap.get(q.t) || q).p || q.price } : null;
  const { close, body } = sheet(side === 'V' ? 'Registrar venda' : 'Registrar compra');
  const draw = () => {
    const kids = [];
    if (!sel) {
      const res = h('ul', { class: 'list' });
      const inp = h('input', { class: 'field up', type: 'search', placeholder: 'Código ou nome (ex.: MXRF11)', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
      inp.addEventListener('input', () => {
        const f = search(inp.value);
        res.replaceChildren(...f.map(x => h('li', {}, row(x, null, h('b', {}, money(x.p)), () => { sel = { t: x.t, n: x.n, l: x.l, k: x.k, c: x.c, p: x.p }; draw(); }))));
        if (inp.value.trim() && !f.length) res.append(h('li', { class: 'empty' }, quotes.length ? 'Nenhum ativo encontrado.' : 'Atualize as cotações primeiro.'));
      });
      kids.push(inp, res, h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
      body.replaceChildren(h('h3', {}, side === 'V' ? 'Registrar venda' : 'Registrar compra'), ...kids);
      setTimeout(() => inp.focus(), 50);
      return;
    }
    const held = qtyAt(sel.t, '9999-12-31');
    const qIn = h('input', { class: 'field', type: 'text', inputmode: 'numeric', autocomplete: 'off', value: '1' });
    const pIn = h('input', { class: 'field', type: 'text', inputmode: 'decimal', autocomplete: 'off', value: String(sel.p || '').replace('.', ',') });
    const dIn = h('input', { class: 'field', type: 'date', value: isoToday(), max: isoToday() });
    const tot = h('span'), warn = h('div', { class: 'err' });
    const upd = () => {
      const qty = parseInt(qIn.value.replace(/\D/g, ''), 10) || 0, pr = parseBR(pIn.value);
      tot.textContent = money(qty * pr);
      warn.textContent = side === 'V' && qty > held ? `Você tem só ${held} em carteira.` : '';
    };
    qIn.addEventListener('input', () => { qIn.value = qIn.value.replace(/\D/g, '').slice(0, 7); upd(); });
    pIn.addEventListener('input', upd);
    body.replaceChildren(
      h('h3', {}, side === 'V' ? 'Registrar venda' : 'Registrar compra'),
      row(sel, null, h('b', {}, money(sel.p)), () => {}),
      label('Quantidade', qIn), label(side === 'V' ? 'Preço de venda (R$)' : 'Preço pago (R$)', pIn), label('Data', dIn),
      h('div', { class: 'sum' }, h('div', {}, 'Total', tot)), warn,
      h('button', { class: 'btn', onclick: () => {
        const qty = parseInt(qIn.value, 10) || 0, pr = parseBR(pIn.value);
        if (qty <= 0 || pr <= 0) return void (warn.textContent = 'Informe quantidade e preço.');
        if (!dIn.value) return void (warn.textContent = 'Informe a data.');
        if (side === 'V' && qty > qtyAt(sel.t, '9999-12-31')) return void (warn.textContent = `Você tem só ${held} em carteira.`);
        state.txs.push({ id: uid(), d: dIn.value, t: sel.t, n: sel.n, l: sel.l, k: sel.k, c: sel.c || classOf(sel.t), qty, p: pr, s: side });
        saveState(); close(); renderApp();
        toast(side === 'V' ? 'Venda registrada' : `Compra registrada · patrimônio ${money(totals().value)}`);
      } }, side === 'V' ? 'Registrar venda' : 'Adicionar à carteira'),
      h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
    upd();
  };
  draw();
}

/* ---------- renda fixa ---------- */
function openRf(r) {
  const edit = !!r;
  const f = r || { name: '', kind: 'CDB', d: isoToday(), amt: 0, mode: 'cdi', rate: 100, bal: null, venc: '', exempt: false };
  let deps = r ? rfDeps(r).map(x => ({ id: x.id && x.id !== 'x' ? x.id : uid(), d: x.d, amt: x.amt })) : [];
  const name = h('input', { class: 'field', placeholder: 'Ex.: CDB Banco X 2028', value: f.name, autocomplete: 'off' });
  const kind = h('select', { class: 'field' }, ['CDB', 'LCI', 'LCA', 'Tesouro', 'Outro'].map(k => h('option', { value: k, selected: k === f.kind }, k)));
  const d = h('input', { class: 'field', type: 'date', value: isoToday(), max: isoToday() });
  const amt = h('input', { class: 'field', inputmode: 'decimal', placeholder: '0,00', value: '', autocomplete: 'off' });
  const depBox = h('div', { class: 'depbox' });
  const err = h('div', { class: 'err' });
  const renderDeps = () => {
    deps.sort((x, y) => x.d.localeCompare(y.d));
    const parts = edit ? rfInfo({ ...f, deps }).parts : [];
    depBox.replaceChildren(...deps.map((x, i) => {
      const p = parts[i];
      return h('div', { class: 'depi' }, h('div', { class: 'depm' }, h('b', {}, money(x.amt)), h('span', {}, fmtDate(x.d) + (p && f.mode !== 'manual' ? ' · rende ' + signed(p.gain) : ''))),
        h('button', { class: 'x', 'aria-label': 'Remover aporte', onclick: () => { deps = deps.filter(y => y !== x); renderDeps(); } }, '✕'));
    }));
  };
  const addDep = () => {
    const a = parseBR(amt.value);
    if (!amt.value.trim()) return true;
    if (a <= 0) { err.textContent = 'Valor do aporte inválido.'; return false; }
    if (!d.value || d.value > isoToday()) { err.textContent = 'Data do aporte inválida.'; return false; }
    deps.push({ id: uid(), d: d.value, amt: a }); amt.value = ''; err.textContent = ''; renderDeps(); return true;
  };
  const mode = h('select', { class: 'field' },
    h('option', { value: 'cdi', selected: f.mode === 'cdi' }, '% do CDI (cálculo automático)'),
    h('option', { value: 'pre', selected: f.mode === 'pre' }, 'Prefixado (% ao ano, automático)'),
    h('option', { value: 'manual', selected: f.mode === 'manual' }, 'Saldo manual (IPCA+, outros)'));
  const rate = h('input', { class: 'field', inputmode: 'decimal', value: String(f.rate || '').replace('.', ','), autocomplete: 'off' });
  const bal = h('input', { class: 'field', inputmode: 'decimal', placeholder: 'Saldo atual (R$)', value: f.bal != null ? String(f.bal).replace('.', ',') : '', autocomplete: 'off' });
  const venc = h('input', { class: 'field', type: 'date', value: f.venc || '' });
  const ex = h('input', { type: 'checkbox' }); ex.checked = !!f.exempt;
  const rateBox = h('div', {}, label('Taxa (% do CDI ou % ao ano)', rate));
  const balBox = h('div', {}, label('Saldo atual (R$) — atualize quando quiser', bal));
  const sync = () => { rateBox.classList.toggle('hidden', mode.value === 'manual'); balBox.classList.toggle('hidden', mode.value !== 'manual'); };
  mode.addEventListener('change', sync);
  kind.addEventListener('change', () => { if (kind.value === 'LCI' || kind.value === 'LCA') ex.checked = true; });
  const info = edit ? rfInfo(f) : null;
  const { close, body } = sheet(edit ? 'Renda fixa' : 'Nova renda fixa');
  body.append(
    label('Nome', name), label('Tipo', kind),
    h('div', { class: 'seclabel' }, 'Aportes (cada um rende a partir da sua data)'), depBox,
    label('Data do aporte', d), label('Valor do aporte (R$)', amt),
    h('button', { class: 'btn sec', onclick: addDep }, '+ Adicionar outro aporte'),
    label('Rendimento', mode), rateBox, balBox, label('Vencimento (opcional)', venc),
    h('label', { class: 'chk' }, ex, ' Isento de IR (LCI/LCA)'),
    edit && f.mode !== 'manual' ? h('div', {}, h('div', { class: 'seclabel' }, 'Rendimento por mês (líquido)'),
      rfMonthly({ ...f, deps }).reverse().map(x => h('div', { class: 'depi' }, h('div', { class: 'depm' }, h('b', {}, `${MESES_NOME[x.m]}/${String(x.y).slice(2)}`), x.cur ? h('span', {}, 'até hoje') : null), h('b', { class: x.gain >= 0 ? 'up' : 'down' }, signed(x.gain))))) : null,
    info ? h('div', { class: 'sum' },
      h('div', {}, 'Valor bruto', h('span', {}, money(info.gross))),
      info.iof > 0 ? h('div', {}, 'IOF estimado', h('span', {}, money(info.iof))) : null,
      h('div', {}, f.exempt ? 'IR (isento)' : 'IR estimado', h('span', {}, money(info.ir))),
      h('div', {}, 'Líquido estimado', h('span', {}, money(info.net))),
      h('div', {}, 'Rendimento', h('span', { class: info.gain >= 0 ? 'up' : 'down' }, `${signed(info.gain)} (${pctTxt(info.pct)})`))) : null,
    info && info.note ? h('p', { class: 'note' }, info.note) : null,
    h('p', { class: 'note' }, 'Estimativa: CDI diário do Banco Central (conta o dia da aplicação, não conta hoje), IOF até 29 dias e IR pela tabela regressiva. O banco pode divergir alguns centavos.'),
    err,
    h('button', { class: 'btn', onclick: async () => {
      const rt = parseBR(rate.value);
      if (!name.value.trim()) return void (err.textContent = 'Dê um nome.');
      if (!addDep()) return;
      if (!deps.length) return void (err.textContent = 'Informe o valor aplicado.');
      const a = deps.reduce((s, x) => s + x.amt, 0);
      if (mode.value !== 'manual' && rt <= 0) return void (err.textContent = 'Informe a taxa.');
      const nr = { id: f.id || uid(), name: name.value.trim().slice(0, 60), kind: kind.value, deps: deps.map(x => ({ id: x.id, d: x.d, amt: x.amt })), d: deps[0].d, amt: a, mode: mode.value, rate: mode.value === 'manual' ? 0 : rt,
        bal: mode.value === 'manual' ? (parseBR(bal.value) || a) : null, balAt: mode.value === 'manual' ? isoToday() : null, venc: venc.value || '', exempt: ex.checked };
      state.rf = state.rf.filter(x => x.id !== nr.id); state.rf.push(nr);
      await saveState(); close(); renderApp();
      if (nr.mode === 'cdi') { try { await fetchCdi(); renderApp(); } catch { toast('Não consegui baixar o CDI agora; toque em “Atualizar cotações”.'); } }
    } }, 'Salvar'),
    edit ? h('button', { class: 'btn danger', onclick: () => { if (confirm('Remover esta renda fixa?')) { state.rf = state.rf.filter(x => x.id !== f.id); saveState(); close(); renderApp(); } } }, 'Remover') : null,
    h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
  sync(); renderDeps();
}

/* novo aporte numa renda fixa que já existe (ex.: caixinha) */
function openRfDep(r) {
  const d = h('input', { class: 'field', type: 'date', value: isoToday(), max: isoToday() });
  const amt = h('input', { class: 'field', inputmode: 'decimal', placeholder: '0,00', autocomplete: 'off' });
  const err = h('div', { class: 'err' });
  const { close, body } = sheet('Novo aporte · ' + r.name);
  body.append(label('Data do aporte', d), label('Valor (R$)', amt),
    r.mode === 'manual' ? h('p', { class: 'note' }, 'O valor será somado ao saldo informado.') : h('p', { class: 'note' }, 'Esse aporte passa a render a partir da data escolhida; os anteriores continuam como estão.'),
    err,
    h('button', { class: 'btn', onclick: async () => {
      const a = parseBR(amt.value);
      if (a <= 0) return void (err.textContent = 'Informe o valor.');
      if (!d.value || d.value > isoToday()) return void (err.textContent = 'Data inválida.');
      const deps = rfDeps(r).map(x => ({ id: x.id && x.id !== 'x' ? x.id : uid(), d: x.d, amt: x.amt }));
      deps.push({ id: uid(), d: d.value, amt: a }); deps.sort((x, y) => x.d.localeCompare(y.d));
      r.deps = deps; r.d = deps[0].d; r.amt = deps.reduce((s, x) => s + x.amt, 0);
      if (r.mode === 'manual') r.bal = (r.bal || 0) + a;
      await saveState(); close(); renderApp();
      if (r.mode === 'cdi') { try { await fetchCdi(); renderApp(); } catch { toast('Não consegui baixar o CDI agora; toque em “Atualizar cotações”.'); } }
    } }, 'Salvar aporte'),
    h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
}

/* ================= PROVENTOS ================= */
function viewProv() {
  const now = new Date(), curY = now.getFullYear(), curM = now.getMonth();
  const vals = divsOfYear(provYear), total = vals.reduce((a, b) => a + b, 0);
  const years = divYears();

  const hero = h('div', { class: 'card hero' }, yearSwitch(years, provYear, y => { provYear = y; }),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('small', {}, provYear === curY ? `Este mês (${MESES_NOME[curM].slice(0, 3)})` : 'Melhor mês'), h('b', {}, money(provYear === curY ? vals[curM] : Math.max(...vals)))),
      h('div', { class: 'stat' }, h('small', {}, `Recebido em ${provYear}`), h('b', {}, money(total)))));

  const chart = h('div', { class: 'card' }, barChart(vals, MESES_NOME.map(m => ({ s: m.slice(0, 3).toLowerCase(), full: `${m}/${String(provYear).slice(2)}` })), provYear === curY ? curM : -1));

  const months = [];
  for (let m = 11; m >= 0; m--) {
    const key = `${provYear}-${pad2(m + 1)}`, list = state.divs.filter(d => d.d.startsWith(key)).sort((a, b) => b.d.localeCompare(a.d));
    if (!list.length) continue;
    const rows = h('ul', { class: 'list' }, list.map(d => h('li', { class: 'hist' },
      h('span', {}, `${fmtDate(d.d)} · ${d.t || 'Total do mês'}${d.auto ? ' · auto' : ''}`),
      h('span', { class: 'hv' }, money(d.v)),
      h('button', { class: 'x', 'aria-label': 'Apagar', onclick: () => { if (confirm('Apagar este provento?')) { if (d.auto) state.autoDiv.skip.push(d.auto); state.divs = state.divs.filter(y => y.id !== d.id); saveState(); renderApp(); } } }, '✕'))));
    months.push(accordion('prov:' + key, `${MESES_NOME[m]}/${String(provYear).slice(2)}`, money(vals[m]), rows, months.length === 0));
  }
  const ad = state.autoDiv, autoStatus = h('span', {}, ad.on
    ? `Automático desde ${fmtDate(ad.from)}${ad.lastAt ? ' · sincronizado ' + new Date(ad.lastAt).toLocaleDateString('pt-BR') : ''}`
    : 'Proventos automáticos desligados');
  const autoBtn = h('button', { class: 'pill', onclick: async () => {
    if (!ad.on) return openAutoDiv();
    autoBtn.disabled = true;
    try { const r = await syncDividends(autoStatus); toast(r.added ? `${r.added} provento(s) novo(s)` : 'Nenhum provento novo' + (r.fail ? ` · ${r.fail} ativo(s) sem dados` : '')); }
    catch (e) { toast(e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message); }
    finally { renderApp(); }
  } }, ad.on ? 'Sincronizar agora' : 'Ativar automático');
  return h('div', {}, hero, chart,
    h('div', { class: 'quotebar' }, autoStatus, autoBtn),
    ad.on ? h('button', { class: 'linkbtn', onclick: openAutoDiv }, 'Configurar proventos automáticos') : null,
    h('button', { class: 'btn', onclick: () => openDiv() }, '+ Lançar provento recebido'),
    months.length ? months : h('div', { class: 'empty' }, 'Nenhum provento lançado neste ano.'));
}

function openAutoDiv() {
  const ad = state.autoDiv, first = state.txs.map(x => x.d).sort()[0] || isoToday();
  const from = h('input', { class: 'field', type: 'date', value: ad.from || first, max: isoToday() });
  const { close, body } = sheet('Proventos automáticos');
  const status = h('div', { class: 'note' });
  body.append(
    h('p', { class: 'note' }, 'O app consulta a brapi e lança sozinho os proventos já pagos dos seus ativos: valor por cota × as cotas que você tinha na data-com. JCP entra líquido (15% de IR); FIIs e dividendos de ações são isentos.'),
    h('p', { class: 'note' }, 'Meses em que você lançou o total à mão, e ativo+mês que você já lançou, ficam de fora para não duplicar. Depois de ligado, ele sincroniza junto com “Atualizar cotações”.'),
    label('Buscar proventos pagos a partir de', from), status,
    h('button', { class: 'btn', onclick: async (ev) => {
      if (!state.token) { toast('Cole seu token da brapi em ⚙️.'); close(); return openSettings(); }
      ev.target.disabled = true; ad.on = true; ad.from = from.value || first;
      try { const r = await syncDividends(status); close(); renderApp(); toast(r.added ? `${r.added} provento(s) lançado(s)` : 'Ligado. Nenhum provento encontrado' + (r.fail ? ` (${r.fail} ativo(s) sem dados no seu plano)` : '')); }
      catch (e) { ad.on = false; status.textContent = e instanceof TypeError ? 'Sem conexão com a brapi.' : e.message; ev.target.disabled = false; }
    } }, ad.on ? 'Salvar e sincronizar' : 'Ligar e buscar'),
    ad.on ? h('button', { class: 'btn danger', onclick: () => { ad.on = false; saveState(); close(); renderApp(); toast('Automático desligado (lançamentos mantidos)'); } }, 'Desligar') : null,
    ad.on ? h('button', { class: 'btn sec', onclick: () => { if (confirm('Apagar todos os proventos lançados automaticamente?')) { state.divs = state.divs.filter(x => !x.auto); ad.skip = []; saveState(); close(); renderApp(); } } }, 'Apagar os automáticos') : null,
    h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
}

function openDiv(t) {
  const held = positions().map(p => p.t);
  // ativos que já tiveram compra ou provento lançado, mas não estão mais na carteira
  const gone = [...new Set([...state.txs.map(x => x.t), ...state.divs.map(x => x.t)].filter(x => x && !held.includes(x)))].sort();
  const sel = h('select', { class: 'field' }, held.map(x => h('option', { value: x, selected: x === t }, x)),
    gone.map(x => h('option', { value: x, selected: x === t }, x + ' (fora da carteira)')),
    h('option', { value: '__other' }, 'Outro código…'),
    h('option', { value: '' }, 'Total do mês (sem ativo)'));
  if (!t && held.length === 0) sel.value = '';
  const other = h('input', { class: 'field', placeholder: 'Ex.: HGLG11', autocomplete: 'off', autocapitalize: 'characters', maxlength: '8' });
  const otherBox = h('div', { class: 'hidden' }, label('Código do ativo', other));
  sel.addEventListener('change', () => { otherBox.classList.toggle('hidden', sel.value !== '__other'); if (sel.value === '__other') setTimeout(() => other.focus(), 50); });
  const v = h('input', { class: 'field', inputmode: 'decimal', placeholder: '0,00', autocomplete: 'off' });
  const d = h('input', { class: 'field', type: 'date', value: isoToday() });
  const err = h('div', { class: 'err' });
  const { close, body } = sheet('Provento recebido');
  body.append(label('Ativo', sel), otherBox, label('Valor recebido (R$)', v), label('Data', d), err,
    h('button', { class: 'btn', onclick: () => {
      const val = parseBR(v.value); if (val <= 0) return void (err.textContent = 'Informe o valor.');
      if (!d.value) return void (err.textContent = 'Informe a data.');
      let tk = sel.value;
      if (tk === '__other') { tk = other.value.trim().toUpperCase(); if (!/^[A-Z0-9]{4,8}$/.test(tk)) return void (err.textContent = 'Digite o código do ativo (ex.: HGLG11).'); }
      state.divs.push({ id: uid(), d: d.value, t: tk, v: val });
      saveState(); close(); provYear = Number(d.value.slice(0, 4));
      const mkey = d.value.slice(0, 7), mTotal = state.divs.filter(x => x.d.startsWith(mkey)).reduce((s, x) => s + x.v, 0);
      renderApp(); toast(`${MESES_NOME[Number(d.value.slice(5, 7)) - 1]}: ${money(mTotal)} em proventos`);
    } }, 'Lançar'),
    h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
  setTimeout(() => v.focus(), 50);
}

/* ================= APORTE (calculadora) ================= */
const spent = () => state.items.reduce((s, i) => s + i.p * i.qty, 0);
const avail = () => state.aporte - spent();

function viewAporte() {
  const aporteIn = h('input', { class: 'money', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'Valor para aporte', value: money(state.aporte) });
  aporteIn.addEventListener('input', () => {
    const cents = Number(aporteIn.value.replace(/\D/g, '').slice(0, 11) || 0);
    state.aporte = cents / 100; aporteIn.value = money(state.aporte);
    updateTotals(); saveState();
  });
  aporteIn.addEventListener('focus', () => setTimeout(() => aporteIn.setSelectionRange(99, 99), 0));
  const availB = h('b'), spentB = h('b'), bar = h('div', { class: 'bar' }, h('i'));
  const availBox = h('div', { class: 'stat avail' }, h('small', {}, 'Disponível'), availB);
  function updateTotals() {
    const a = avail(), s = spent();
    availB.textContent = money(a); spentB.textContent = money(s);
    availBox.classList.toggle('neg', a < 0); bar.classList.toggle('over', a < 0);
    bar.firstChild.style.width = Math.min(100, state.aporte > 0 ? (s / state.aporte) * 100 : 0) + '%';
  }
  const results = h('ul', { class: 'list' });
  const sInput = h('input', { type: 'search', placeholder: 'Digite o código ou nome (ex.: BBDC3, MXRF11)', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value: searchText, 'aria-label': 'Buscar ativo' });
  const drawResults = () => {
    const found = search(searchText);
    results.replaceChildren(...found.map(q => h('li', {}, row(q, null, h('b', {}, money(q.p)), () => openCalc(q)))));
    if (searchText.trim() && !found.length) results.append(h('li', { class: 'empty' }, quotes.length ? 'Nenhum ativo encontrado.' : 'Atualize as cotações primeiro.'));
  };
  sInput.addEventListener('input', () => { searchText = sInput.value; drawResults(); });
  const items = state.items.map(it => h('li', {}, row(it, null, [h('b', {}, money(it.p * it.qty)), h('span', {}, `${it.qty} × ${money(it.p)}`)], () => openCalc(it, true))));

  const view = h('div', {},
    h('div', { class: 'card' }, h('label', {}, 'Valor para aporte'), aporteIn,
      h('div', { class: 'stats' }, availBox, h('div', { class: 'stat' }, h('small', {}, 'Gasto'), spentB)), bar),
    quoteBar(),
    h('div', { class: 'search' }, sInput), results,
    h('h2', {}, 'Meu aporte', h('small', {}, state.items.length ? `${state.items.length} ativo(s)` : '')),
    items.length ? h('ul', { class: 'list' }, items) : h('div', { class: 'empty' }, 'Busque um ativo acima para começar.'),
    state.items.length ? h('button', { class: 'btn', onclick: registerAporte }, 'Registrar na carteira') : null,
    state.items.length ? h('button', { class: 'btn sec', onclick: () => { if (confirm('Limpar a lista deste aporte sem registrar?')) { state.items = []; saveState(); renderApp(); } } }, 'Limpar lista') : null);
  setTimeout(() => { updateTotals(); drawResults(); });
  return view;
}

function registerAporte() {
  if (!confirm(`Registrar ${state.items.length} ativo(s) na carteira com a data de hoje (${money(spent())})?`)) return;
  const d = isoToday();
  for (const it of state.items) state.txs.push({ id: uid(), d, t: it.t, n: it.n, l: it.l, k: it.k, c: it.c || classOf(it.t), qty: it.qty, p: it.p, s: 'C' });
  state.items = []; saveState(); tab = 'cart'; renderApp(); window.scrollTo(0, 0);
  toast(`Aporte registrado · patrimônio ${money(totals().value)}`);
}

function openCalc(q, editing) {
  const existing = state.items.find(i => i.t === q.t);
  let qty = existing ? existing.qty : 1;
  const live = qmap.get(q.t), price = (!editing && live) ? live.p : q.p;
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
  const { close, body } = sheet(null);
  body.append(
    row(q, null, h('b', {}, money(price)), () => {}),
    h('div', { class: 'qty' }, h('button', { onclick: () => step(-1), 'aria-label': 'Menos' }, '−'), qIn, h('button', { onclick: () => step(1), 'aria-label': 'Mais' }, '+')),
    maxV,
    h('div', { class: 'sum' }, h('div', {}, 'Total da compra', totalV), h('div', {}, 'Sobra do aporte', availV)),
    h('button', { class: 'btn', onclick: () => {
      upd();
      state.items = state.items.filter(i => i.t !== q.t);
      if (qty > 0) state.items.unshift({ t: q.t, n: q.n, l: q.l, k: q.k, c: q.c, p: price, qty });
      saveState(); close(); searchText = ''; renderApp();
    } }, existing ? 'Salvar quantidade' : 'Adicionar ao aporte'),
    existing ? h('button', { class: 'btn danger', onclick: () => { state.items = state.items.filter(i => i.t !== q.t); saveState(); close(); renderApp(); } }, 'Remover') : null,
    h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
  upd();
  setTimeout(() => qIn.focus(), 50);
}

/* ================= CONFIGURAÇÕES / NOTAS / BACKUP ================= */
function openSettings() {
  const tok = h('input', { class: 'field', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Token da brapi.dev', value: state.token });
  const { close, body } = sheet('Configurações');
  body.append(
    h('p', { class: 'note' }, 'Token gratuito em brapi.dev. Fica salvo cifrado, só neste aparelho, e é enviado apenas à brapi.dev.'), tok,
    h('button', { class: 'btn', onclick: () => { state.token = tok.value.trim(); saveState(); close(); toast('Token salvo'); renderApp(); } }, 'Salvar token'),
    h('h3', { class: 'mt' }, 'Dados'),
    h('button', { class: 'btn sec', onclick: () => { close(); openNotesImport(); } }, 'Importar das Notas (colar texto)'),
    h('button', { class: 'btn sec', onclick: () => { close(); openBackupExport(); } }, 'Exportar backup cifrado'),
    h('button', { class: 'btn sec', onclick: () => { close(); openBackupImport(); } }, 'Importar backup'),
    h('button', { class: 'btn danger', onclick: () => { if (confirm('Apagar TODOS os dados deste app (carteira, token, Face ID)? Faça um backup antes.')) { wipe(); close(); showSetup(); } } }, 'Apagar todos os dados'),
    h('button', { class: 'btn sec', onclick: close }, 'Fechar'));
}

function openNotesImport() {
  const ta = h('textarea', { class: 'field ta', placeholder: 'Cole aqui o texto da sua nota de investimentos…', spellcheck: 'false' });
  const out = h('div'), { close, body } = sheet('Importar das Notas');
  let parsed = null;
  const go = h('button', { class: 'btn hidden', onclick: async () => {
    if (!parsed) return;
    state.txs = state.txs.filter(x => x.src !== 'notas'); state.divs = state.divs.filter(x => x.src !== 'notas');
    for (const x of parsed.txs) { const q = qmap.get(x.t); state.txs.push({ ...x, n: q ? q.n : x.t, l: q ? q.l : '', k: q ? q.k : '', c: classOf(x.t) }); }
    for (const x of parsed.divs) state.divs.push({ ...x, id: uid() });
    await saveState(); close(); renderApp(); toast('Notas importadas');
  } }, 'Importar');
  body.append(
    h('p', { class: 'note' }, 'Reconhece o formato das suas notas (Mês/26, Dia 11, ticker, “10 cotas - R$9,44” e a lista de DIVIDENDOS). Importar de novo substitui o que veio das notas antes; lançamentos feitos no app não são tocados.'),
    ta, h('button', { class: 'btn sec', onclick: () => {
      parsed = parseNotes(ta.value);
      const tot = parsed.txs.reduce((s, x) => s + x.qty * x.p, 0), dv = parsed.divs.reduce((s, x) => s + x.v, 0);
      const tickers = new Set(parsed.txs.map(x => x.t));
      out.replaceChildren(h('div', { class: 'sum' },
        h('div', {}, 'Compras', h('span', {}, `${parsed.txs.length} em ${tickers.size} ativo(s)`)), h('div', {}, 'Total investido', h('span', {}, money(tot))),
        h('div', {}, 'Proventos mensais', h('span', {}, `${parsed.divs.length} · ${money(dv)}`))),
        parsed.skipped.length ? h('p', { class: 'note' }, `${parsed.skipped.length} linha(s) com valor não reconhecida(s), por exemplo: “${parsed.skipped[0]}”.`) : null,
        !quotes.length ? h('p', { class: 'note' }, 'Dica: atualize as cotações depois para o app classificar Ações, FIIs e ETFs e trazer nomes e logos.') : null);
      go.classList.toggle('hidden', !(parsed.txs.length || parsed.divs.length));
    } }, 'Analisar'),
    out, go, h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
}

async function openBackupExport() {
  const pin = h('input', { class: 'field', type: 'password', inputmode: 'numeric', placeholder: 'Seu PIN', maxlength: '12', autocomplete: 'off' });
  const err = h('div', { class: 'err' }), { close, body } = sheet('Backup cifrado');
  const make = h('button', { class: 'btn', onclick: async () => {
    make.disabled = true; err.textContent = 'Gerando…';
    try {
      if (!(await checkPin(pin.value))) { err.textContent = 'PIN incorreto.'; return; }
      const salt = rand(16), key = await pinKey(pin.value, salt);
      const payload = { txs: state.txs, divs: state.divs, rf: state.rf, items: state.items, aporte: state.aporte };
      const file = JSON.stringify({ app: 'aporte-backup', v: 1, salt: toB64(salt), data: await aesEnc(key, enc.encode(JSON.stringify(payload))) });
      const name = `aporte-backup-${isoToday()}.json`, f = new File([file], name, { type: 'application/json' });
      body.replaceChildren(h('h3', {}, 'Backup pronto'),
        h('p', { class: 'note' }, `${name} — cifrado com o seu PIN. Salve em Arquivos/iCloud. Sem o PIN ele não abre.`),
        h('button', { class: 'btn', onclick: async () => {
          try {
            if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f] });
            else { const a = h('a', { href: URL.createObjectURL(f), download: name }); document.body.append(a); a.click(); a.remove(); }
          } catch (e) { if (e && e.name !== 'AbortError') toast('Não foi possível salvar o arquivo.'); }
        } }, 'Salvar arquivo'),
        h('button', { class: 'btn sec', onclick: close }, 'Fechar'));
    } catch (e) { err.textContent = 'Erro: ' + (e.message || e); } finally { make.disabled = false; }
  } }, 'Gerar backup');
  body.append(h('p', { class: 'note' }, 'Inclui compras, proventos, renda fixa e a lista do aporte. Não inclui o token da brapi.'), pin, err, make, h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
}

function openBackupImport() {
  const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden' });
  const pin = h('input', { class: 'field', type: 'password', inputmode: 'numeric', placeholder: 'PIN usado no backup', maxlength: '12', autocomplete: 'off' });
  const err = h('div', { class: 'err' }), { close, body } = sheet('Importar backup');
  const pick = h('button', { class: 'btn sec', onclick: () => file.click() }, 'Escolher arquivo…');
  file.addEventListener('change', () => { pick.textContent = file.files[0] ? file.files[0].name : 'Escolher arquivo…'; });
  const go = h('button', { class: 'btn', onclick: async () => {
    err.textContent = '';
    try {
      if (!file.files[0]) return void (err.textContent = 'Escolha o arquivo.');
      const j = JSON.parse(await file.files[0].text());
      if (j.app !== 'aporte-backup') throw new Error('Arquivo inválido.');
      let p; try { p = JSON.parse(dec.decode(await aesDec(await pinKey(pin.value, fromB64(j.salt)), j.data))); } catch { throw new Error('PIN incorreto ou arquivo corrompido.'); }
      const merge = (mine, theirs) => { const ids = new Set(mine.map(x => x.id)); return [...mine, ...(theirs || []).filter(x => x && x.id && !ids.has(x.id))]; };
      state.txs = merge(state.txs, p.txs); state.divs = merge(state.divs, p.divs); state.rf = merge(state.rf, p.rf);
      await saveState(); close(); renderApp(); toast('Backup importado (mesclado)');
    } catch (e) { err.textContent = e.message || 'Falha ao importar.'; }
  } }, 'Importar');
  body.append(h('p', { class: 'note' }, 'Os dados do arquivo são mesclados aos atuais (nada é apagado; itens repetidos são ignorados).'), file, pick, pin, err, go, h('button', { class: 'btn sec', onclick: close }, 'Cancelar'));
}

/* ================= início ================= */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
showLock();
