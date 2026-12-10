'use strict';
/* Stefanino TCG Store — stock propio + precios Scryfall (tendencia Cardmarket). Solo Magic. */

// ---------- Utilidades ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const eur = n => (n == null || n === '' || isNaN(n)) ? '—' : Number(n).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const LANGS = ['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Japanese', 'Korean', 'Russian', 'S-Chinese', 'T-Chinese'];
const CM_LANG_IDS = { 1: 'English', 2: 'French', 3: 'German', 4: 'Spanish', 5: 'Italian', 6: 'S-Chinese', 7: 'Japanese', 8: 'Portuguese', 9: 'Russian', 10: 'Korean', 11: 'T-Chinese' };
const CONDS = ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'];

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast._h); toast._h = setTimeout(() => t.style.display = 'none', ms);
}
function speak(text) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'es-ES';
    const v = speechSynthesis.getVoices().find(v => v.lang.startsWith('es'));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) { /* sin voz */ }
}

// ---------- Stock (localStorage) ----------
let stock = JSON.parse(localStorage.getItem('stock') || '[]');
let log = JSON.parse(localStorage.getItem('log') || '[]');
function save() {
  localStorage.setItem('stock', JSON.stringify(stock));
  localStorage.setItem('log', JSON.stringify(log.slice(0, 300)));
  renderSummary();
}
function addLog(text) { log.unshift({ t: new Date().toISOString(), text }); }
function touch(it) { it.updated = Date.now(); it.dirty = true; }

function renderSummary() {
  const units = stock.reduce((a, i) => a + (+i.qty || 0), 0);
  const value = stock.reduce((a, i) => a + (+i.qty || 0) * (+i.price || 0), 0);
  $('#stockSummary').textContent = `${stock.length} refs · ${units} uds · ${eur(value)}`;
}

// Similitud de nombres para encontrar cartas del stock por voz/foto
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length; if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function sim(q, name) {
  q = norm(q); name = norm(name);
  if (!q || !name) return 0;
  if (q === name) return 1;
  if (name.startsWith(q) || name.includes(q)) return 0.9 * Math.min(1, q.length / Math.max(6, name.length) + 0.4);
  const qt = q.split(' '), nt = name.split(' ');
  const hits = qt.filter(w => nt.some(x => x === w || (w.length > 3 && lev(w, x) <= 1))).length;
  const tok = hits / Math.max(qt.length, nt.length);
  const lr = 1 - lev(q, name) / Math.max(q.length, name.length);
  return Math.max(tok, lr);
}
function findInStock(q, min = 0.55) {
  const scored = stock.map(i => ({ i, s: Math.max(sim(q, i.name), i.nameEs ? sim(q, i.nameEs) : 0) })).filter(x => x.s >= min).sort((a, b) => b.s - a.s);
  if (!scored.length) return [];
  const bestName = norm(scored[0].i.name);
  return scored.filter(x => norm(x.i.name) === bestName).map(x => x.i); // todas las versiones de la mejor carta
}

// ---------- Scryfall ----------
let lastCall = 0;
async function sf(url) {
  const wait = Math.max(0, lastCall + 110 - Date.now()); lastCall = Date.now() + wait;
  if (wait) await new Promise(r => setTimeout(r, wait));
  const r = await fetch(url.startsWith('http') ? url : 'https://api.scryfall.com' + url, { headers: { Accept: 'application/json' } });
  const j = await r.json();
  if (!r.ok) { const e = new Error(j.details || 'Error Scryfall'); e.status = r.status; throw e; }
  return j;
}
const priceOf = c => c?.prices?.eur != null ? +c.prices.eur : (c?.prices?.eur_foil != null ? +c.prices.eur_foil : null);
const imgOf = (c, size = 'normal') => c?.image_uris?.[size] || c?.card_faces?.[0]?.image_uris?.[size] || '';

// Busca una carta por nombre en inglés o en español (u otro idioma impreso).
async function findCard(text) {
  text = String(text || '').trim();
  if (!text) return null;
  try { return await sf('/cards/named?fuzzy=' + encodeURIComponent(text)); } catch (e) { if (e.status !== 404) throw e; }
  try {
    const r = await sf('/cards/search?include_multilingual=true&q=' + encodeURIComponent(text + ' game:paper'));
    const c = r.data?.[0];
    if (c) return await sf('/cards/named?exact=' + encodeURIComponent(c.name));
  } catch (e) { if (e.status !== 404) throw e; }
  return null;
}
async function printsOf(card) {
  const out = []; let url = card.prints_search_uri;
  while (url && out.length < 120) { const r = await sf(url); out.push(...r.data); url = r.has_more ? r.next_page : null; }
  return out.filter(c => !c.digital);
}

// ---------- Navegación ----------
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.v));
function show(v) {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
  if (v === 'data') renderLog();
  if (v === 'stock') renderStock();
  window.scrollTo(0, 0);
}

// ---------- Vista Stock ----------
function itemRow(i) {
  return `<div class="item" data-id="${i.id}">
    ${i.img ? `<img src="${esc(i.img)}" style="width:40px;border-radius:4px" loading="lazy">` : ''}
    <div class="t"><div class="n">${esc(i.nameEs || i.name)}${i.variant ? `<span class="pill">${esc(i.variant)}</span>` : ''}${i.foil ? '<span class="pill foil">foil</span>' : ''}${i.dirty ? '<span class="pill">•</span>' : ''}</div>
    <div class="m">${i.nameEs && i.nameEs !== i.name ? esc(i.name) + ' · ' : ''}${i.setName ? esc(i.setName) : '<span style="color:var(--gold)">edición ?</span>'} · ${esc(i.cond || '')}${i.comments ? ' · ' + esc(i.comments) : ''}</div></div>
    <div><div class="p">${eur(i.price)}</div><div class="q">x${i.qty}</div></div></div>`;
}
function renderStock() {
  const q = $('#q').value, sort = $('#sort').value;
  let list = q.trim() ? stock.map(i => ({ i, s: Math.max(sim(q, i.name), sim(q, i.nameEs || ''), norm(i.setName + ' ' + i.set).includes(norm(q)) ? 0.7 : 0) })).filter(x => x.s > 0.5).sort((a, b) => b.s - a.s).map(x => x.i) : [...stock];
  if (!q.trim() || sort !== 'name') {
    const f = { name: (a, b) => a.name.localeCompare(b.name), price: (a, b) => (b.price || 0) - (a.price || 0), qty: (a, b) => b.qty - a.qty, updated: (a, b) => (b.updated || 0) - (a.updated || 0) }[sort];
    list.sort(f);
  }
  $('#stockList').innerHTML = stock.length
    ? (list.slice(0, 200).map(itemRow).join('') || '<p class="muted center">Nada encontrado.</p>') + (list.length > 200 ? `<p class="muted center">Mostrando 200 de ${list.length}</p>` : '')
    : '<div class="box center"><p>Tu stock está vacío.</p><p class="muted">Importa el CSV de Cardmarket en ⚙️ Datos, o añade cartas desde Precios o Foto.</p><button class="b" onclick="loadShop()">Cargar stock de la tienda</button></div>';
}
$('#q').oninput = renderStock; $('#sort').onchange = renderStock;
$('#stockList').onclick = e => { const el = e.target.closest('.item'); if (el) editItem(stock.find(i => i.id === el.dataset.id)); };

// ---------- Hoja de edición ----------
function openSheet(html) { $('#sheetBody').innerHTML = html; $('#sheet').classList.add('on'); }
function closeSheet() { $('#sheet').classList.remove('on'); }
$('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };

function itemForm(i) {
  return `
  <div class="row"><div><label>Cantidad</label><input id="f-qty" type="number" inputmode="numeric" value="${i.qty ?? 1}"></div>
  <div><label>Precio (€)</label><input id="f-price" type="number" inputmode="decimal" step="0.01" value="${i.price ?? ''}"></div></div>
  <div class="row"><div><label>Idioma</label><select id="f-lang">${LANGS.map(l => `<option ${l === (i.lang || 'English') ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
  <div><label>Estado</label><select id="f-cond">${CONDS.map(c => `<option ${c === (i.cond || 'NM') ? 'selected' : ''}>${c}</option>`).join('')}</select></div></div>
  <label><input id="f-foil" type="checkbox" style="width:auto" ${i.foil ? 'checked' : ''}> Foil</label>`;
}
function readForm(i) {
  i.qty = Math.max(0, parseInt($('#f-qty').value || '0', 10));
  const p = parseFloat(String($('#f-price').value).replace(',', '.')); i.price = isNaN(p) ? null : Math.round(p * 100) / 100;
  i.lang = $('#f-lang').value; i.cond = $('#f-cond').value; i.foil = $('#f-foil').checked;
}

function editItem(i) {
  if (!i) return;
  openSheet(`
    <div class="row" style="align-items:flex-start">${i.img ? `<img src="${esc(i.img)}" style="flex:0 0 90px;width:90px;border-radius:6px">` : ''}
    <div><b>${esc(i.nameEs || i.name)}</b>${i.nameEs && i.nameEs !== i.name ? `<div class="muted">${esc(i.name)}</div>` : ''}<div class="muted">${i.setName ? esc(i.setName) + (i.num ? ' #' + esc(i.num) : '') : 'Edición sin asignar'} ${i.variant ? '· ' + esc(i.variant) : ''}</div>
    <button class="b s" style="padding:6px 10px;font-size:14px;margin-top:6px" id="chEd">${i.setName ? 'Cambiar edición' : 'Elegir edición'}</button>
    <div id="livePrice" class="muted" style="margin-top:6px">Precio tendencia: …</div></div></div>
    ${itemForm(i)}
    <div class="row" style="margin-top:12px"><button class="b s" id="m1">−1</button><button class="b s" id="p1">+1</button></div>
    <div class="row" style="margin-top:8px"><button class="b" id="sv">Guardar</button><button class="b d" id="del" style="flex:0 0 auto">Borrar</button></div>`);
  $('#chEd').onclick = () => chooseEdition(i);
  $('#m1').onclick = () => $('#f-qty').value = Math.max(0, +$('#f-qty').value - 1);
  $('#p1').onclick = () => $('#f-qty').value = +$('#f-qty').value + 1;
  $('#sv').onclick = () => {
    const before = `x${i.qty} ${eur(i.price)}`; readForm(i); touch(i);
    addLog(`${i.name} (${i.set || ''}): ${before} → x${i.qty} ${eur(i.price)}`);
    save(); closeSheet(); renderStock(); toast('Guardado');
  };
  $('#del').onclick = () => {
    if (!confirm(`¿Borrar ${i.name} del stock?`)) return;
    stock = stock.filter(x => x !== i); addLog(`Borrada ${i.name} (${i.set || ''})`); save(); closeSheet(); renderStock();
  };
  livePrice(i).then(t => { const el = $('#livePrice'); if (el) el.innerHTML = t; });
}
async function livePrice(i) {
  try {
    let c;
    if (i.scry) c = await sf('/cards/' + i.scry);
    else if (i.set && i.num) c = await sf(`/cards/${encodeURIComponent(i.set.toLowerCase())}/${encodeURIComponent(i.num)}`);
    else if (i.set) c = await sf('/cards/named?exact=' + encodeURIComponent(i.name) + '&set=' + encodeURIComponent(i.set.toLowerCase())).catch(() => findCard(i.name));
    else {
      const base = await findCard(i.name); if (!base) return 'Precio tendencia: no encontrado';
      const ps = (await printsOf(base)).filter(p => i.foil ? p.prices.eur_foil : p.prices.eur).sort((a, b) => (i.foil ? a.prices.eur_foil - b.prices.eur_foil : a.prices.eur - b.prices.eur));
      if (!ps.length) return 'Precio tendencia: sin datos';
      const lo = ps[0], hi = ps[ps.length - 1], f = i.foil ? 'eur_foil' : 'eur';
      return `Tendencia Cardmarket (edición sin asignar): <b style="color:var(--gold)">${eur(lo.prices[f])}</b> (${esc(lo.set.toUpperCase())}) a ${eur(hi.prices[f])} (${esc(hi.set.toUpperCase())})`;
    }
    const p = i.foil ? c.prices.eur_foil : c.prices.eur;
    return `Tendencia Cardmarket${c.set.toUpperCase() === String(i.set).toUpperCase() ? '' : ' (otra edición: ' + esc(c.set.toUpperCase()) + ')'}: <b style="color:var(--gold)">${eur(p)}</b>${c.purchase_uris?.cardmarket ? ` · <a href="${esc(c.purchase_uris.cardmarket)}" target="_blank">Cardmarket</a>` : ''}`;
  } catch (e) { return 'Precio tendencia: sin conexión'; }
}

// Añadir carta (desde Scryfall) al stock
function addFromCard(c, preset = {}) {
  const existing = stock.find(i => i.scry === c.id && !!i.foil === !!preset.foil);
  const draft = existing ? { ...existing } : { qty: 1, price: preset.foil ? +c.prices.eur_foil || null : priceOf(c), lang: preset.lang || 'English', cond: 'NM', foil: !!preset.foil };
  openSheet(`
    <div class="row" style="align-items:flex-start"><img src="${esc(imgOf(c, 'small'))}" style="flex:0 0 90px;width:90px;border-radius:6px">
    <div><b>${esc(c.name)}</b><div class="muted">${esc(c.set_name)} #${esc(c.collector_number)}</div>
    <div class="muted">Tendencia: ${eur(c.prices.eur)} · foil ${eur(c.prices.eur_foil)}</div>
    ${existing ? `<div style="color:var(--gold)">Ya tienes ${existing.qty} en stock</div>` : ''}</div></div>
    ${itemForm(draft)}
    <button class="b" style="width:100%;margin-top:12px" id="addOk">${existing ? 'Actualizar stock' : 'Añadir al stock'}</button>`);
  $('#addOk').onclick = () => {
    readForm(draft);
    let it = stock.find(i => i.scry === c.id && !!i.foil === draft.foil && i.lang === draft.lang && i.cond === draft.cond);
    if (it) { Object.assign(it, { qty: draft.qty, price: draft.price }); }
    else {
      it = { id: uid(), name: c.name, nameEs: c.printed_name || '', set: c.set.toUpperCase(), setName: c.set_name, num: c.collector_number, scry: c.id, cm: c.cardmarket_id || '', img: imgOf(c, 'small'), ...draft };
      stock.push(it);
    }
    touch(it); addLog(`${existing ? 'Actualizada' : 'Añadida'} ${it.name} (${it.set}) x${it.qty} ${eur(it.price)}`); save(); closeSheet(); toast('Stock actualizado');
  };
}

// ---------- Vista Precios ----------
let acTimer;
$('#pq').oninput = () => {
  clearTimeout(acTimer); const v = $('#pq').value.trim(); if (v.length < 3) return;
  acTimer = setTimeout(async () => {
    try { const r = await sf('/cards/autocomplete?q=' + encodeURIComponent(v)); $('#acList').innerHTML = r.data.slice(0, 10).map(n => `<option value="${esc(n)}">`).join(''); } catch (e) { }
  }, 250);
};
$('#pq').onkeydown = e => { if (e.key === 'Enter') { $('#pq').blur(); priceLookup($('#pq').value, $('#priceOut')); } };
$('#pgo').onclick = () => priceLookup($('#pq').value, $('#priceOut'));

async function priceLookup(text, out, { say = false } = {}) {
  out.innerHTML = '<p class="muted center">Buscando…</p>';
  let c;
  try { c = await findCard(text); } catch (e) { out.innerHTML = '<p class="muted center">Sin conexión con Scryfall.</p>'; return null; }
  if (!c) { out.innerHTML = `<p class="muted center">No encuentro “${esc(text)}”.</p>`; if (say) speak('No encuentro esa carta'); return null; }
  const prints = await printsOf(c).catch(() => [c]);
  const priced = prints.filter(p => p.prices.eur || p.prices.eur_foil);
  const cheapest = priced.filter(p => p.prices.eur).sort((a, b) => a.prices.eur - b.prices.eur)[0];
  const mine = stock.filter(i => norm(i.name) === norm(c.name));
  out.innerHTML = `
    <img class="cardimg" src="${esc(imgOf(c))}" alt="">
    <div class="center"><b>${esc(c.name)}</b></div>
    <div class="box">
      <div class="stat"><span>Edición más barata</span><b>${cheapest ? eur(cheapest.prices.eur) + ' · ' + esc(cheapest.set.toUpperCase()) : '—'}</b></div>
      <div class="stat"><span>Esta edición (${esc(c.set.toUpperCase())})</span><b>${eur(c.prices.eur)} / foil ${eur(c.prices.eur_foil)}</b></div>
      ${mine.length ? `<div class="stat"><span>En tu stock</span><b>${mine.map(i => `x${i.qty} ${esc(i.set)} ${eur(i.price)}`).join(', ')}</b></div>` : '<div class="stat"><span>En tu stock</span><b class="muted">no</b></div>'}
      ${c.purchase_uris?.cardmarket ? `<p style="margin:8px 0 0"><a href="${esc(c.purchase_uris.cardmarket)}" target="_blank">Ver en Cardmarket ↗</a></p>` : ''}
    </div>
    <p class="muted" style="font-size:13px">Precio = tendencia de Cardmarket (vía Scryfall, se actualiza cada 24 h). Toca una edición para añadirla al stock.</p>
    <div id="printList">${prints.map((p, k) => `
      <div class="item" data-k="${k}"><img src="${esc(imgOf(p, 'small'))}" style="width:40px;border-radius:4px" loading="lazy">
      <div class="t"><div class="n">${esc(p.set_name)}</div><div class="m">${esc(p.set.toUpperCase())} #${esc(p.collector_number)} · ${esc(p.released_at?.slice(0, 4) || '')}</div></div>
      <div><div class="p">${eur(p.prices.eur)}</div><div class="q">foil ${eur(p.prices.eur_foil)}</div></div></div>`).join('')}</div>`;
  out.querySelector('#printList').onclick = e => {
    const el = e.target.closest('.item'); if (!el) return;
    const p = prints[+el.dataset.k];
    const foil = !p.prices.eur && !!p.prices.eur_foil ? true : (p.prices.eur_foil && p.finishes?.includes('foil') && confirm('¿Es foil? (Aceptar = foil, Cancelar = normal)'));
    addFromCard(p, { foil });
  };
  if (say) {
    const parts = [`${c.name}.`];
    if (cheapest) parts.push(`La edición más barata está a ${spokenEur(cheapest.prices.eur)}.`);
    if (mine.length) parts.push(`Tienes ${mine.reduce((a, i) => a + i.qty, 0)} en stock, a ${spokenEur(mine[0].price)}.`);
    speak(parts.join(' '));
  }
  return c;
}
function spokenEur(n) { if (n == null) return 'sin precio'; n = +n; const e = Math.floor(n), c = Math.round((n - e) * 100); return c ? `${e} euros con ${c}` : `${e} euros`; }

// ---------- Vista Voz ----------
const NUMW = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, cero: 0 };
const NUM = '(?:(\\d+(?:[.,]\\d+)?|' + Object.keys(NUMW).sort((a, b) => b.length - a.length).join('|') + ')(?= ))';
const toNum = s => s == null ? null : (NUMW[s] ?? parseFloat(String(s).replace(',', '.')));
function parsePrice(s) {
  s = norm(s.replace(/(\d),(\d)/g, '$1.$2').replace(/€/g, ' euros'));
  const m = s.match(/(\d+(?:\.\d+)?|[a-z]+)\s*(?:euros?|eur)?\s*(?:con|y|coma)?\s*(\d{1,2}|[a-z]+)?\s*(?:centimos?)?$/);
  if (!m) return null;
  let v = toNum(m[1]); if (v == null || isNaN(v)) return null;
  const c = toNum(m[2]); if (c != null && !isNaN(c) && Number.isInteger(v)) v += (c < 10 && /^\d$/.test(m[2]) && /coma/.test(s) ? c / 10 : c / 100);
  return Math.round(v * 100) / 100;
}
function parseCommand(raw) {
  const t = norm(raw.replace(/(\d),(\d)/g, '$1.$2'));
  let m;
  if ((m = t.match(/precio (?:de |del |de la )?(?:carta )?(.+?) (?:a|en|por) (.+)$/)) && /^(pon|cambia|actualiza|modifica|sube|baja|ajusta|deja|el|precio)/.test(t))
    { const p = parsePrice(m[2]); if (p != null) return { type: 'setPrice', name: m[1], value: p }; }
  if ((m = t.match(/cantidad (?:de |del |de la )?(?:carta )?(.+?) (?:a|en) (.+)$/)))
    { const q = toNum(m[2].split(' ')[0]); if (q != null && !isNaN(q)) return { type: 'setQty', name: m[1], value: Math.round(q) }; }
  if ((m = t.match(new RegExp('^(?:anade|agrega|suma|mete|pon|he comprado|compre)\\s+' + NUM + '?\\s*(?:copias? |unidades? |cartas? )?(?:de |del )?(.+)$'))) && !/precio|cantidad/.test(t))
    return { type: 'add', name: m[2], value: toNum(m[1]) ?? 1 };
  if ((m = t.match(new RegExp('^(?:quita|resta|saca|elimina|he vendido|vendi|vendido)\\s+' + NUM + '?\\s*(?:copias? |unidades? |cartas? )?(?:de |del )?(.+)$'))))
    return { type: 'remove', name: m[2], value: toNum(m[1]) ?? 1 };
  if ((m = t.match(/(?:cuanto (?:vale|cuesta|esta)|que precio tiene|a cuanto esta|precio (?:de |del )?|valor (?:de )?|busca|consulta)\s*(?:la carta |el |la )?(.+)$/)))
    return { type: 'price', name: m[1] };
  return { type: 'price', name: t };
}

async function runCommand(raw) {
  const out = $('#voiceOut');
  $('#heard').style.display = 'block'; $('#heard').innerHTML = `<span class="muted">He entendido:</span> “${esc(raw)}”`;
  const cmd = parseCommand(raw);
  if (cmd.type === 'price') { await priceLookup(cmd.name, out, { say: true }); return; }

  let matches = findInStock(cmd.name);
  if (!matches.length) {
    // ¿Quizás el nombre dicho en español o mal reconocido? Pregunta a Scryfall y reintenta.
    const c = await findCard(cmd.name).catch(() => null);
    if (c) matches = stock.filter(i => norm(i.name) === norm(c.name));
    if (!matches.length) {
      if (cmd.type === 'add' && c) { speak(`${c.name} no está en tu stock. Elige la edición para añadirla.`); await priceLookup(c.name, out); return; }
      out.innerHTML = `<p class="muted center">No tengo “${esc(cmd.name)}” en el stock.</p>`; speak('No encuentro esa carta en tu stock'); return;
    }
  }
  const verb = { setPrice: 'Cambiar precio', setQty: 'Cambiar cantidad', add: 'Sumar', remove: 'Restar' }[cmd.type];
  const after = i => cmd.type === 'setPrice' ? `${eur(i.price)} → <b>${eur(cmd.value)}</b>`
    : cmd.type === 'setQty' ? `x${i.qty} → <b>x${cmd.value}</b>`
    : cmd.type === 'add' ? `x${i.qty} → <b>x${i.qty + cmd.value}</b>` : `x${i.qty} → <b>x${Math.max(0, i.qty - cmd.value)}</b>`;
  out.innerHTML = `<div class="box"><b>${verb}: ${esc(matches[0].name)}</b>
    <p class="muted" style="font-size:14px">${matches.length > 1 ? 'Tienes varias versiones. Toca la que quieres cambiar:' : 'Toca para confirmar:'}</p>
    ${matches.map((i, k) => `<div class="item" data-k="${k}"><div class="t"><div class="n">${esc(i.setName || i.set)}${i.foil ? '<span class="pill foil">foil</span>' : ''}</div><div class="m">${esc(i.lang)} · ${esc(i.cond)}</div></div><div class="p">${after(i)}</div></div>`).join('')}
    <button class="b s" style="width:100%;margin-top:6px" id="vCancel">Cancelar</button></div>`;
  speak(`${verb} de ${matches[0].name}${cmd.type === 'setPrice' ? ' a ' + spokenEur(cmd.value) : ' ' + cmd.value}. Confirma en pantalla.`);
  $('#vCancel').onclick = () => { out.innerHTML = '<p class="muted center">Cancelado.</p>'; };
  out.querySelectorAll('.item').forEach(el => el.onclick = () => {
    const i = matches[+el.dataset.k], before = `x${i.qty} ${eur(i.price)}`;
    if (cmd.type === 'setPrice') i.price = cmd.value;
    else if (cmd.type === 'setQty') i.qty = cmd.value;
    else if (cmd.type === 'add') i.qty += cmd.value;
    else i.qty = Math.max(0, i.qty - cmd.value);
    touch(i); addLog(`(voz) ${i.name} (${i.set}): ${before} → x${i.qty} ${eur(i.price)}`); save();
    out.innerHTML = `<div class="box center">✅ ${esc(i.name)} (${esc(i.set)}): x${i.qty} · ${eur(i.price)}</div>`;
    speak('Hecho');
  });
}

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec, listening = false;
$('#mic').onclick = () => {
  if (!SR) { toast('Tu navegador no permite dictado aquí. Usa el micro del teclado en el cuadro de texto.', 4000); $('#typed').focus(); return; }
  if (listening) { rec.stop(); return; }
  rec = new SR(); rec.lang = 'es-ES'; rec.interimResults = false; rec.maxAlternatives = 1;
  rec.onstart = () => { listening = true; $('#mic').classList.add('live'); $('#micState').textContent = 'Escuchando…'; };
  rec.onend = () => { listening = false; $('#mic').classList.remove('live'); $('#micState').textContent = 'Toca y habla'; };
  rec.onerror = e => { toast('Error de micrófono: ' + e.error + '. Prueba con el cuadro de texto.', 3500); };
  rec.onresult = e => runCommand(e.results[0][0].transcript);
  rec.start();
};
$('#typedGo').onclick = () => { const v = $('#typed').value.trim(); if (v) { runCommand(v); $('#typed').value = ''; } };
$('#typed').onkeydown = e => { if (e.key === 'Enter') $('#typedGo').click(); };

// ---------- Vista Foto (OCR del nombre) ----------
let tess;
async function loadTesseract() {
  if (window.Tesseract) return;
  await new Promise((ok, ko) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js'; s.onload = ok; s.onerror = ko; document.head.appendChild(s); });
}
$('#cam').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; e.target.value = '';
  const out = $('#scanOut'), st = $('#scanState'); out.innerHTML = ''; st.textContent = 'Preparando la imagen…';
  const img = await createImageBitmap(f);
  // Franja del nombre: parte superior de la carta.
  const W = img.width, H = img.height;
  const sx = W * 0.04, sy = H * 0.03, sw = W * 0.80, sh = H * 0.11;
  const cv = $('#crop'), scale = Math.min(3, 1400 / sw);
  cv.width = sw * scale; cv.height = sh * scale;
  const ctx = cv.getContext('2d'); ctx.filter = 'grayscale(1) contrast(1.6)';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height); cv.style.display = 'block';
  try {
    st.textContent = 'Leyendo el nombre… (la primera vez tarda un poco)';
    await loadTesseract();
    if (!tess) tess = await Tesseract.createWorker(['eng', 'spa']);
    const { data } = await tess.recognize(cv);
    const lines = data.text.split('\n').map(s => s.replace(/[^A-Za-zÀ-ÿ',\- ]/g, '').trim()).filter(s => s.length >= 3);
    st.textContent = lines.length ? 'Texto leído: ' + lines[0] : 'No he podido leer el nombre.';
    let card = null;
    for (const l of lines.slice(0, 3)) { card = await findCard(l).catch(() => null); if (card) break; }
    scanResult(card, lines[0] || '');
  } catch (err) {
    st.textContent = 'No he podido leer la foto. Escribe el nombre:'; scanResult(null, '');
  }
};
function scanResult(card, guess) {
  const out = $('#scanOut');
  out.innerHTML = `
    <div class="box"><label style="margin-top:0">${card ? 'Carta detectada. ¿No es esta? Corrige el nombre:' : 'Escribe o corrige el nombre:'}</label>
    <div class="row"><input id="scanName" value="${esc(card ? card.name : guess)}"><button class="b s" id="scanRetry" style="flex:0 0 auto">Buscar</button></div></div>
    <div id="scanPrice"></div>`;
  $('#scanRetry').onclick = () => priceLookup($('#scanName').value, $('#scanPrice'));
  if (card) priceLookup(card.name, $('#scanPrice'), { say: false });
}

// ---------- Vista Datos: CSV ----------
function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split('\n')[0];
  const d = [';', ',', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
const COLS = {
  cm: ['idproduct', 'productid', 'cardmarketid', 'mkmid', 'cardmarketproductid'], name: ['englishname', 'name', 'cardname', 'card', 'productname', 'nombre'], nameEs: ['localname'],
  set: ['exp', 'setcode', 'expansioncode', 'set', 'edition'], setName: ['expname', 'expansionname', 'expansion', 'setname', 'edicion'],
  num: ['collectornumber', 'number', 'cardnumber', 'nr'], lang: ['language', 'idlanguage', 'lang', 'idioma'], cond: ['condition', 'cond', 'estado'],
  foil: ['foil', 'isfoil', 'foilq', 'printing', 'finish'], qty: ['amount', 'quantity', 'qty', 'count', 'cantidad', 'stock'], price: ['price', 'precio', 'yourprice', 'sellprice'], comments: ['comments', 'comment', 'comentarios'],
};
function importCSV(text, replace) {
  const rows = parseCSV(text); if (rows.length < 2) throw new Error('El archivo no tiene filas');
  const head = rows[0].map(h => norm(h).replace(/ /g, ''));
  const idx = {}; for (const [k, names] of Object.entries(COLS)) { const j = names.map(n => head.indexOf(n)).find(j => j >= 0); if (j != null && j >= 0) idx[k] = j; }
  if (idx.name == null) throw new Error('No encuentro la columna del nombre. Cabeceras: ' + rows[0].join(', '));
  const get = (r, k) => idx[k] != null ? (r[idx[k]] ?? '').trim() : '';
  const yes = v => /^(1|x|y|yes|si|true|foil)$/i.test(norm(v));
  if (replace) stock = [];
  let n = 0;
  for (const r of rows.slice(1)) {
    const name = get(r, 'name'); if (!name) continue;
    let lang = get(r, 'lang'); if (/^\d+$/.test(lang)) lang = CM_LANG_IDS[lang] || lang; lang = LANGS.find(l => norm(l) === norm(lang)) || lang || 'English';
    const set = get(r, 'set'), setName = get(r, 'setName'), foil = yes(get(r, 'foil')), cond = (get(r, 'cond') || 'NM').toUpperCase();
    const qty = parseInt(get(r, 'qty') || '1', 10) || 0, p = parseFloat(get(r, 'price').replace(/[€\s]/g, '').replace(',', '.'));
    const same = stock.find(i => norm(i.name) === norm(name) && (i.set || '') === set && (i.setName || '') === setName && i.lang === lang && i.cond === cond && !!i.foil === foil);
    if (same) { same.qty = qty; same.price = isNaN(p) ? same.price : p; same.dirty = false; }
    else stock.push({ id: uid(), name, nameEs: get(r, 'nameEs'), set, setName, num: get(r, 'num'), cm: get(r, 'cm'), lang, cond, foil, qty, price: isNaN(p) ? null : p, comments: get(r, 'comments'), updated: Date.now(), dirty: false });
    n++;
  }
  addLog(`Importadas ${n} filas desde CSV${replace ? ' (reemplazando stock)' : ''}`); save();
  return n;
}
$('#csvIn').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; e.target.value = '';
  try { const n = importCSV(await f.text(), $('#replaceAll').checked); toast(`${n} cartas importadas`); renderLog(); }
  catch (err) { alert(err.message); }
};
function exportCSV(onlyDirty) {
  const list = onlyDirty ? stock.filter(i => i.dirty) : stock;
  if (!list.length) { toast('No hay nada que exportar'); return; }
  const H = ['idProduct', 'English Name', 'Exp.', 'Exp. Name', 'Collector Number', 'Language', 'Condition', 'Foil?', 'Amount', 'Price', 'Comments'];
  const q = v => /[",;\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
  const lines = [H.join(';'), ...list.map(i => [i.cm, i.name, i.set, i.setName, i.num, i.lang, i.cond, i.foil ? 'X' : '', i.qty, i.price != null ? String(i.price).replace('.', ',') : '', i.comments].map(q).join(';'))];
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `stock-stefanino-${onlyDirty ? 'cambios-' : ''}${new Date().toISOString().slice(0, 10)}.csv`; a.click();
}
$('#expAll').onclick = () => exportCSV(false);
$('#expChanged').onclick = () => exportCSV(true);
$('#markSynced').onclick = () => { const n = stock.filter(i => i.dirty).length; stock.forEach(i => i.dirty = false); addLog(`${n} cambios marcados como subidos a Cardmarket`); save(); renderLog(); toast('Listo'); };
$('#wipe').onclick = () => { if (confirm('¿Seguro? Se borra todo el stock de este móvil.')) { stock = []; addLog('Stock borrado'); save(); renderLog(); } };
$('#addManual').onclick = () => { show('price'); $('#pq').focus(); toast('Busca la carta y toca la edición para añadirla'); };
function renderLog() {
  const pending = stock.filter(i => i.dirty).length;
  $('#log').innerHTML = `<p style="color:var(--gold)">${pending} cartas con cambios pendientes de subir</p>` +
    (log.slice(0, 50).map(l => `<div class="stat"><span>${esc(l.text)}</span><span class="muted">${new Date(l.t).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') || '<p class="muted">Sin cambios todavía.</p>');
}



// ---------- Stock pegado desde la web de Cardmarket (nombre, estado, [comentario], precio, cantidad) ----------
const NOISE = /^(\d+ resultados|p[aá]gina \d+ de \d+|nombre|informaci[oó]n|oferta|name|information|offer|\d+ results|page \d+ of \d+)$/i;
function parsePasted(text) {
  const L = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !NOISE.test(s));
  const out = [];
  for (let k = 1; k < L.length; k++) {
    if (!CONDS.includes(L[k].toUpperCase())) continue;
    const name = L[k - 1]; let j = k + 1; const comments = [];
    while (j < L.length && !/^\d[\d.]*(,\d{1,2})?\s*€$/.test(L[j]) && comments.length < 3) comments.push(L[j++]);
    if (j >= L.length) break;
    const price = parseFloat(L[j].replace(/[€\s.]/g, '').replace(',', '.') ) ;
    const qty = parseInt(L[j + 1], 10);
    if (isNaN(qty)) continue;
    out.push({ name, cond: L[k].toUpperCase(), comments: comments.join(' '), price, qty });
    k = j + 1;
  }
  return out;
}
function addListings(rows, replace) {
  if (replace) stock = [];
  for (const r of rows) {
    const variant = (r.name.match(/\((V\.\d+)\)\s*$/) || [])[1] || '';
    const es = r.name.replace(/\s*\(V\.\d+\)\s*$/, '');
    stock.push({ id: uid(), name: es, nameEs: es, variant, set: '', setName: '', lang: '', cond: r.cond, foil: false, qty: r.qty, price: isNaN(r.price) ? null : r.price, comments: r.comments, needsId: true, updated: Date.now(), dirty: false });
  }
  addLog(`Importadas ${rows.length} ofertas pegadas${replace ? ' (reemplazando stock)' : ''}`); save(); renderStock(); renderLog();
  identifyAll();
}
$('#pasteGo').onclick = () => {
  const rows = parsePasted($('#pasteIn').value);
  if (!rows.length) { alert('No he reconocido ninguna oferta. Copia la lista de tu tienda tal cual (nombre, estado, precio, cantidad).'); return; }
  if (!confirm(`He encontrado ${rows.length} ofertas. ¿Importarlas${$('#replaceAll').checked ? ' reemplazando el stock actual' : ''}?`)) return;
  addListings(rows, $('#replaceAll').checked); $('#pasteIn').value = ''; show('stock');
};
async function loadShop() {
  const t = await (await fetch('stock-tienda.txt', { cache: 'no-store' })).text();
  const rows = t.split('\n').filter(Boolean).map(l => { const [name, cond, comments, price, qty] = l.split('|'); return { name, cond, comments, price: parseFloat(price.replace(',', '.')), qty: parseInt(qty, 10) }; });
  addListings(rows, true); localStorage.setItem('shopLoaded', '1'); show('stock');
}
$('#shopLoad').onclick = () => { if (!stock.length || confirm('Esto reemplaza el stock actual por el de la tienda (lista del 10/12). ¿Seguir?')) loadShop(); };

// Identifica cartas con nombre en español: busca en Scryfall el nombre en inglés, imagen y precio de referencia.
async function findSpanish(es) {
  const front = es.split('//')[0].trim();
  for (const q of [`!"${front}" lang:es`, `"${front}" lang:es`]) {
    try {
      const r = await sf('/cards/search?include_multilingual=true&unique=prints&q=' + encodeURIComponent(q));
      const hit = r.data.find(c => norm(c.printed_name || c.card_faces?.[0]?.printed_name || '') === norm(front)) || r.data[0];
      if (hit) return hit;
    } catch (e) { if (e.status !== 404) throw e; }
  }
  return null;
}
let identifying = false;
async function identifyAll() {
  if (identifying) return; identifying = true;
  const todo = stock.filter(i => i.needsId);
  const cache = {}; let ok = 0, fail = 0, n = 0;
  for (const i of todo) {
    n++; $('#stockSummary').textContent = `Identificando cartas ${n}/${todo.length}…`;
    const key = norm(i.nameEs || i.name);
    try {
      if (!(key in cache)) {
        let es = await findSpanish(i.nameEs || i.name);
        let en = es ? await sf('/cards/named?exact=' + encodeURIComponent(es.name)) : await findCard(i.nameEs || i.name);
        cache[key] = en ? { en, esImg: es ? imgOf(es, 'small') : '' } : null;
      }
      const hit = cache[key];
      if (hit) {
        Object.assign(i, { name: hit.en.name, oracle: hit.en.oracle_id, img: hit.esImg || imgOf(hit.en, 'small'), needsId: false, editionUnknown: !i.set });
        ok++;
      } else { i.needsId = false; i.notFound = true; fail++; }
    } catch (e) { break; /* sin conexión: se reintenta al abrir la app */ }
    if (n % 10 === 0) save();
  }
  identifying = false; save(); renderStock();
  if (todo.length) toast(`Identificadas ${ok} cartas${fail ? `, ${fail} sin encontrar` : ''}`, 3500);
}

// Elegir edición de una carta del stock
async function chooseEdition(i) {
  openSheet('<p class="muted center">Cargando ediciones…</p>');
  try {
    const base = i.oracle ? (await sf('/cards/search?unique=prints&q=' + encodeURIComponent('oracleid:' + i.oracle))).data[0] : await findCard(i.name);
    const prints = await printsOf(base);
    openSheet(`<b>${esc(i.nameEs || i.name)}</b>${i.variant ? ` <span class="pill">${esc(i.variant)}</span>` : ''}<p class="muted" style="font-size:14px">Elige la edición de esta oferta (precio tendencia normal / foil):</p>
      <div id="edList">${prints.map((p, k) => `<div class="item" data-k="${k}"><img src="${esc(imgOf(p, 'small'))}" style="width:40px;border-radius:4px" loading="lazy">
      <div class="t"><div class="n">${esc(p.set_name)}</div><div class="m">${esc(p.set.toUpperCase())} #${esc(p.collector_number)} · ${esc(p.released_at?.slice(0, 4) || '')}</div></div>
      <div><div class="p">${eur(p.prices.eur)}</div><div class="q">foil ${eur(p.prices.eur_foil)}</div></div></div>`).join('')}</div>`);
    $('#edList').onclick = e => {
      const el = e.target.closest('.item'); if (!el) return; const p = prints[+el.dataset.k];
      Object.assign(i, { set: p.set.toUpperCase(), setName: p.set_name, num: p.collector_number, scry: p.id, cm: p.cardmarket_id || i.cm || '', img: imgOf(p, 'small'), editionUnknown: false });
      addLog(`Edición asignada: ${i.nameEs || i.name} → ${p.set_name}`); save(); renderStock(); editItem(i);
    };
  } catch (e) { openSheet('<p class="muted center">Sin conexión con Scryfall.</p>'); }
}

// ---------- Stock de ejemplo (para probar sin CSV) ----------
const SAMPLE = [
  ['Sheoldred, the Apocalypse', 'DMU', 'Dominaria United', 2, 72.5],
  ['Ragavan, Nimble Pilferer', 'MH2', 'Modern Horizons 2', 1, 45],
  ['Fable of the Mirror-Breaker', 'NEO', 'Kamigawa: Neon Dynasty', 3, 18.9],
  ['Lightning Bolt', 'M11', 'Magic 2011', 12, 1.2],
  ['Counterspell', 'MH2', 'Modern Horizons 2', 8, 0.9],
  ['Thoughtseize', 'THS', 'Theros', 4, 14.5],
  ['The One Ring', 'LTR', 'The Lord of the Rings: Tales of Middle-earth', 1, 59],
  ['Orcish Bowmasters', 'LTR', 'The Lord of the Rings: Tales of Middle-earth', 2, 28],
  ['Unholy Heat', 'MH2', 'Modern Horizons 2', 6, 1.5],
  ['Solitude', 'MH2', 'Modern Horizons 2', 2, 22],
  ['Cultivate', 'M21', 'Core Set 2021', 15, 0.35],
  ['Swords to Plowshares', '2X2', 'Double Masters 2022', 5, 2.4],
  ['Sol Ring', 'C21', 'Commander 2021', 10, 1.8],
  ['Arcane Signet', 'CMR', 'Commander Legends', 9, 0.7],
  ['Cyclonic Rift', '2XM', 'Double Masters', 2, 24],
];
function loadSample() {
  if (stock.length && !confirm('Se añadirán cartas de ejemplo a tu stock. ¿Seguir?')) return;
  for (const [name, set, setName, qty, price] of SAMPLE)
    stock.push({ id: uid(), name, set, setName, lang: 'English', cond: 'NM', foil: false, qty, price, sample: true, updated: Date.now(), dirty: false });
  addLog('Cargado stock de ejemplo'); save(); renderStock(); renderLog(); toast('Stock de ejemplo cargado');
}
function removeSample() { const n = stock.length; stock = stock.filter(i => !i.sample); addLog(`Quitadas ${n - stock.length} cartas de ejemplo`); save(); renderStock(); renderLog(); toast('Ejemplo quitado'); }
$('#sampleLoad').onclick = loadSample;
$('#sampleDel').onclick = removeSample;

// ---------- Arranque ----------
renderSummary(); renderStock();
// Primera vez: carga sola el stock de la tienda (si el stock está vacío o solo tiene cartas de ejemplo).
if (!localStorage.getItem('shopLoaded') && stock.every(i => i.sample)) loadShop().catch(() => toast('No he podido cargar el stock de la tienda'));
else if (stock.some(i => i.needsId)) identifyAll();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
if (navigator.storage?.persist) navigator.storage.persist();
