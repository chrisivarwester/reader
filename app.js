'use strict';
/* Encrypted reader shell. All content arrives in one encrypted bundle; this file holds no content. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const VIEW = $('#view');
const LS = 'reader.v1';
const PCACHE = 'pages-1';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const attr = o => esc(JSON.stringify(o));
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };

let S = {};
try { S = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { S = {}; }
for (const [k, v] of Object.entries({ bm: {}, notes: {}, hist: [], pos: {}, asks: [], font: 1, rate: 1 })) if (S[k] == null) S[k] = v;
function save() { try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) { /* storage full or private mode */ } }

let KEY = null, B = null, E = [], byId = {}, OFF = 9;
let ALIAS = new Map(), ALIAS_RE = null, LIBBY = {}, PLATE = {}, ONLEAF = {}, FOLDED = false;
const VIEWS = {};

/* ---------- text folding ---------- */
const FOLDMAP = { '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-' };
function fold(s) {
  let o = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 128) o += (code >= 65 && code <= 90) ? String.fromCharCode(code + 32) : s[i];
    else {
      const m = FOLDMAP[s[i]];
      if (m) o += m;
      else { const n = s[i].normalize('NFD')[0].toLowerCase(); o += n.length === 1 ? n : s[i]; }
    }
  }
  return o;
}
function ranges(f, toks) {
  const rs = [];
  for (const t of toks) { let j = 0; while ((j = f.indexOf(t, j)) >= 0) { rs.push([j, j + t.length]); j += t.length; } }
  rs.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of rs) { if (out.length && r[0] <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], r[1]); else out.push(r); }
  return out;
}
function hiHTML(text, toks) {
  const rs = ranges(fold(text), toks); let out = '', last = 0;
  for (const [a, b] of rs) { out += esc(text.slice(last, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>'; last = b; }
  return out + esc(text.slice(last));
}
function markEl(root, toks) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes = [];
  while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    if (n.parentNode.closest('.pg')) continue;
    const t = n.nodeValue, rs = ranges(fold(t), toks); if (!rs.length) continue;
    const frag = document.createDocumentFragment(); let last = 0;
    for (const [a, b] of rs) { frag.append(t.slice(last, a)); const m = document.createElement('mark'); m.textContent = t.slice(a, b); frag.append(m); last = b; }
    frag.append(t.slice(last)); n.replaceWith(frag);
  }
}

/* ---------- crypto ---------- */
function b64uDec(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
async function importKey(k) { return crypto.subtle.importKey('raw', b64uDec(k), 'AES-GCM', false, ['decrypt']); }
async function decrypt(buf) { const u = new Uint8Array(buf); return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, KEY, u.subarray(12)); }
async function gunzip(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text(); }
function keyFrom(text) { const m = /(?:#k=|^)([A-Za-z0-9_-]{43})\s*$/.exec((text || '').trim()); return m ? m[1] : null; }

/* ---------- boot ---------- */
async function boot() {
  const fromLink = keyFrom(location.hash.startsWith('#k=') ? location.hash : '');
  const k = fromLink || S.key;
  if (!k) return unlockScreen();
  try {
    KEY = await importKey(k);
    const r = await fetch('d.bin'); if (!r.ok) throw new Error('The book file could not be fetched (' + r.status + ').');
    let plain;
    try { plain = await decrypt(await r.arrayBuffer()); } catch (e) { throw new Error('This key does not open the book.'); }
    B = JSON.parse(await gunzip(plain));
  } catch (e) { KEY = null; return unlockScreen(e.message || String(e)); }
  if (S.key !== k) { S.key = k; save(); }
  init();
}
function unlockScreen(msg) {
  $('#tabs').hidden = true; $('#back').hidden = true; $('#title').textContent = ''; $('#tools').innerHTML = '';
  VIEW.innerHTML = `<div class="card" style="margin-top:14vh"><h3>Key needed</h3>
    <p>Open the link you were given, or paste the link or the key here.</p>
    ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
    <input class="field" id="k" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Key">
    <div class="row-btns"><button class="btn" id="kgo">Open</button></div></div>`;
  $('#kgo').onclick = () => { const k = keyFrom($('#k').value); if (!k) return toast('That is not a key.'); S.key = k; save(); VIEW.innerHTML = '<div class="boot">Opening&hellip;</div>'; boot(); };
}
function init() {
  E = B.entries; OFF = B.meta.offset;
  const seenH = {};
  E.forEach((e, i) => { byId[e.id] = e; e._i = i; e._fh = fold(e.h); seenH[e.h] = (seenH[e.h] || 0) + 1; });
  for (const e of E) if (seenH[e.h] > 1 && !e.q && e.P.length) e._sub = e.P[0][2].slice(0, 70).replace(/\s+\S*$/, '') + '…';
  for (const [name, ids] of B.alias) ALIAS.set(name, ids);
  try {
    const names = B.alias.map(a => a[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    ALIAS_RE = new RegExp("(?<![A-Za-z’'\\-])(" + names.join('|') + ')(?![A-Za-z])', 'g');
  } catch (e) { ALIAS_RE = null; }
  B.library.sections.forEach((s, si) => s.items.forEach((it, ii) => { for (const id of it.cited) (LIBBY[id] = LIBBY[id] || []).push([si, ii]); }));
  B.library.other.forEach((it, ii) => { for (const id of it.cited) (LIBBY[id] = LIBBY[id] || []).push(['other', ii]); });
  for (const e of E) {
    for (const p of (e.pl || [])) PLATE[p.leaf] = p.rotate;
    for (let l = e.lf; l <= e.lfe; l++) (ONLEAF[l] = ONLEAF[l] || []).push(e.id);
  }
  document.title = B.meta.short || B.meta.title;
  const mt = $('meta[name="apple-mobile-web-app-title"]'); if (mt) mt.content = B.meta.short || 'Reader';
  document.documentElement.style.setProperty('--fs', S.font);
  $('#tabs').hidden = false;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const st = history.state && history.state.v ? history.state : { v: 'home', tab: 'home', d: 0 };
  history.replaceState(st, '');
  render(st);
}
function foldAll() {
  if (FOLDED) return; FOLDED = true;
  for (const e of E) e._fp = e.P.map(p => fold(p[2]));
  for (const s of B.sections) s._fp = s.P.map(p => fold(p[2]));
}

/* ---------- navigation ---------- */
let curKey = null;
const TABOF = { home: 'home', browse: 'browse', time: 'time', ask: 'ask', mine: 'mine' };
function viewKey(st) { const o = {}; for (const k of Object.keys(st).sort()) if (!['top', 'pg', 'd', 'q', 'f', 'tab'].includes(k)) o[k] = st[k]; return JSON.stringify(o); }
function keepTop() { const st = history.state; if (st && !st.pg) { st.top = VIEW.scrollTop; history.replaceState(st, ''); } }
function go(st) {
  keepTop(); const cur = history.state || {};
  st.d = (cur.d || 0) + 1; st.tab = st.tab || TABOF[st.v] || cur.tab || 'home';
  history.pushState(st, ''); render(st);
}
function rep(st) {
  const cur = history.state || {}; st.d = cur.d || 0; st.tab = st.tab || TABOF[st.v] || cur.tab || 'home';
  history.replaceState(st, ''); curKey = null; render(st);
}
function render(st) {
  const k = viewKey(st);
  if (k !== curKey) {
    curKey = k; stopSpeak(); ltStop(); closeSheet();
    $('#tools').innerHTML = '';
    (VIEWS[st.v] || VIEWS.home)(st);
    VIEW.scrollTop = st.top || 0;
    $('#back').hidden = !(st.d > 0);
    for (const b of $$('#tabs button')) b.classList.toggle('on', b.dataset.tab === st.tab);
  }
  if (st.pg) showPager(st.pg); else hidePager();
}
window.addEventListener('popstate', e => { if (!B) return; render(e.state && e.state.v ? e.state : { v: 'home', tab: 'home', d: 0 }); });
$('#back').onclick = () => history.back();
$('#tabs').onclick = ev => {
  const b = ev.target.closest('button[data-tab]'); if (!b) return;
  const cur = history.state || {};
  if (cur.v === b.dataset.tab) { VIEW.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  go({ v: b.dataset.tab });
};
document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-e],[data-go],[data-rep],[data-leaf],[data-ids],[data-act]'); if (!t || !B) return;
  if (t.dataset.act) { const f = ACTS[t.dataset.act]; if (f) f(t, ev); return; }
  if (t.dataset.leaf != null) { ev.preventDefault(); return openPage(+t.dataset.leaf); }
  if (t.dataset.ids) {
    ev.preventDefault(); const ids = t.dataset.ids.split(',');
    if (ids.length === 1) return openEntry(ids[0]);
    const box = sheet(`<h3>${esc(t.textContent)}</h3><ul class="list">${ids.map(i => entryRow(byId[i])).join('')}</ul>`);
    return box;
  }
  if (t.dataset.e) { ev.preventDefault(); return openEntry(t.dataset.e); }
  if (t.dataset.go) return go(JSON.parse(t.dataset.go));
  if (t.dataset.rep) return rep(JSON.parse(t.dataset.rep));
});
function openEntry(id, extra) {
  if (!byId[id]) return;
  closeSheet();
  const cur = history.state || {};
  if (cur.pg) { const st = Object.assign({ v: 'entry', id, d: cur.d, tab: cur.tab }, extra || {}); history.replaceState(st, ''); return render(st); }
  go(Object.assign({ v: 'entry', id }, extra || {}));
}
const ACTS = {};
function setTitle(t) { $('#title').textContent = t || ''; }
function tool(label, glyph, fn, on) {
  const b = document.createElement('button'); b.className = 'ic' + (on ? ' on' : ''); b.setAttribute('aria-label', label); b.textContent = glyph; b.onclick = () => fn(b);
  $('#tools').append(b); return b;
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }
function sheet(html) {
  const s = $('#sheet'), box = $('.sheet-box', s); box.innerHTML = html; s.hidden = false; box.scrollTop = 0; return box;
}
function closeSheet() { $('#sheet').hidden = true; }
$('.sheet-bg').onclick = closeSheet;

/* ---------- shared pieces ---------- */
const pp = e => e.p === e.pe ? 'p. ' + e.p : 'pp. ' + e.p + '–' + e.pe;
const leafLabel = l => l >= OFF + 1 ? 'p. ' + (l - OFF) : (B.meta.front[l] || 'front matter');
function entryRow(e, sub, extra) {
  return `<li><button data-e="${e.id}"${extra || ''}><span class="h">${esc(e.h)}${sub != null ? sub : (e.q || e._sub ? `<small>${esc(e.q || e._sub)}</small>` : '')}</span><span class="n">${pp(e)}</span></button></li>`;
}
const echip = id => byId[id] ? `<button class="chip e" data-e="${id}">${esc(byId[id].h)}</button>` : '';
function linkify(text, selfId) {
  if (!ALIAS_RE) return esc(text);
  let out = '', last = 0, m; const seen = new Set(); ALIAS_RE.lastIndex = 0;
  while ((m = ALIAS_RE.exec(text))) {
    const ids = (ALIAS.get(m[1]) || []).filter(i => i !== selfId && byId[i]); const key = ids.join(',');
    if (!ids.length || seen.has(key)) continue; seen.add(key);
    out += esc(text.slice(last, m.index)) + `<a class="x" data-ids="${key}">${esc(m[1])}</a>`; last = m.index + m[1].length;
  }
  return out + esc(text.slice(last));
}
function refsHTML(e, text) {
  const spans = [];
  for (const [label, to] of e.x) { const j = text.indexOf(label); if (j >= 0 && byId[to]) spans.push([j, j + label.length, to]); }
  spans.sort((a, b) => a[0] - b[0]); let out = '', last = 0;
  for (const [a, b, to] of spans) { if (a < last) continue; out += esc(text.slice(last, a)) + `<a class="x" data-e="${to}">${esc(text.slice(a, b))}</a>`; last = b; }
  return out + esc(text.slice(last));
}
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/* ---------- search ---------- */
const SMALL = new Set('a an and as at by for from in of on or the to with'.split(' '));
function search(q) {
  const fq = fold(q).trim().replace(/\s+/g, ' '); if (fq.length < 2) return null;
  const quoted = fq.length > 2 && fq.startsWith('"');
  const whole = fq.replace(/"/g, '').trim(); if (whole.length < 2) return null;
  let toks = quoted ? [whole] : whole.split(' ').filter(w => !SMALL.has(w));
  if (!toks.length) toks = [whole];
  const multi = !quoted && toks.length > 1;
  const heads = new Map();
  for (const e of E) {
    const h = e._fh; let s = 0;
    if (h === whole) s = 5; else if (h.startsWith(whole)) s = 4; else if (h.includes(whole)) s = 3; else if (toks.every(t => h.includes(t))) s = 2;
    if (s) heads.set(e.id, [s, null]);
  }
  for (const [name, ids] of B.alias) {
    if (!fold(name).includes(whole)) continue;
    for (const id of ids) if (byId[id] && !heads.has(id)) heads.set(id, [1, name]);
  }
  foldAll();
  const hits = [];
  const scan = (obj, kind) => {
    let n = 0, first = -1, pos = 0, exact = 0;
    for (let i = 0; i < obj._fp.length; i++) {
      const t = obj._fp[i]; let ok = true, p0 = -1;
      for (const k of toks) { const j = t.indexOf(k); if (j < 0) { ok = false; break; } if (p0 < 0) p0 = j; }
      if (!ok) continue;
      n++; if (first < 0) { first = i; pos = p0; }
      if (multi) { const j = t.indexOf(whole); if (j >= 0) { if (!exact) { first = i; pos = j; } exact++; } }
    }
    if (n) hits.push({ kind, obj, n, first, pos, exact });
  };
  for (const e of E) scan(e, 'e');
  for (const s of B.sections) scan(s, 's');
  hits.sort((a, b) => (heads.has(b.obj.id) ? 1 : 0) - (heads.has(a.obj.id) ? 1 : 0) || b.exact - a.exact || b.n - a.n);
  return { toks, heads: [...heads.entries()].sort((a, b) => b[1][0] - a[1][0] || byId[a[0]]._i - byId[b[0]]._i), hits };
}
function snippet(text, pos, toks) {
  let a = Math.max(0, pos - 60); if (a > 0) { const sp = text.indexOf(' ', a); if (sp >= 0 && sp < pos) a = sp + 1; }
  let b = Math.min(text.length, a + 170); if (b < text.length) { const sp = text.lastIndexOf(' ', b); if (sp > a + 80) b = sp; }
  return (a > 0 ? '…' : '') + hiHTML(text.slice(a, b), toks) + (b < text.length ? '…' : '');
}

VIEWS.home = st => {
  setTitle(B.meta.short || B.meta.title);
  VIEW.innerHTML = `<div class="search"><input id="q" type="search" enterkeyhint="search" placeholder="Look up a name, a word, a phrase" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div><div id="res"></div>`;
  const q = $('#q'); q.value = st.q || '';
  q.oninput = debounce(() => { const s = history.state; s.q = q.value; history.replaceState(s, ''); showRes(q.value); }, 130);
  q.onkeydown = ev => { if (ev.key === 'Enter') q.blur(); };
  showRes(q.value);
};
function showRes(q) {
  const res = $('#res'); if (!res) return;
  const r = search(q);
  if (!r) { res.innerHTML = homeCards(); return; }
  let h = '';
  if (r.heads.length) {
    h += `<div class="sec">Entries</div><ul class="list">` + r.heads.slice(0, 40).map(([id, [, via]]) => entryRow(byId[id], via ? `<small>as “${esc(via)}”</small>` : null)).join('') + '</ul>';
  }
  if (r.hits.length) {
    const total = r.hits.reduce((s, x) => s + x.n, 0);
    h += `<div class="sec">In the text · ${total} passage${total === 1 ? '' : 's'} in ${r.hits.length} place${r.hits.length === 1 ? '' : 's'}</div><ul class="list">`;
    for (const x of r.hits.slice(0, 80)) {
      const o = x.obj, text = o.P[x.first][2];
      const stt = x.kind === 'e' ? { v: 'entry', id: o.id, hl: r.toks, pi: x.first } : { v: 'section', id: o.id, hl: r.toks, pi: x.first };
      h += `<li><button data-go="${attr(stt)}"><span class="h">${esc(x.kind === 'e' ? o.h : o.title)}<span class="snip">${snippet(text, x.pos, r.toks)}</span></span><span class="n">${x.n}</span></button></li>`;
    }
    h += '</ul>';
    if (r.hits.length > 80) h += `<p class="muted small">${r.hits.length - 80} more places; add a word to narrow it.</p>`;
  }
  if (!h) h = `<p class="muted" style="margin-top:24px">Nothing found for “${esc(q.trim())}”. The text was read by machine, so try a shorter form of the word.</p>`;
  res.innerHTML = h;
}
function homeCards() {
  let h = '';
  if (!standalone() && !S.hint) {
    h += `<div class="card"><h3>Put it on the Home Screen</h3><div class="small">In Safari: the Share button, then “Add to Home Screen”. If the installed app asks for the key, paste it there.</div>
      <div class="row-btns"><button class="btn ghost" data-act="copykey">Copy the key</button><button class="btn ghost" data-act="hidehint">Hide</button></div></div>`;
  }
  const r = S.resume && byId[S.resume];
  if (r) h += `<div class="card"><h3>Continue reading</h3><ul class="list">${entryRow(r, null, ` data-act="resume"`)}</ul></div>`;
  h += `<div class="row-btns"><button class="btn" data-act="random">A random entry</button><button class="btn ghost" data-go="${attr({ v: 'browse' })}">All ${E.length} entries</button></div>`;
  const hist = S.hist.filter(i => byId[i]).slice(0, 8);
  if (hist.length) h += `<div class="sec">Recently opened</div><ul class="list">${hist.map(i => entryRow(byId[i])).join('')}</ul>`;
  const words = E.reduce((s, e) => s + e.w, 0);
  h += `<p class="muted small" style="margin-top:22px">${esc(B.meta.title)}. ${esc(B.meta.by)}. ${esc(B.meta.pub)}. ${E.length} entries, about ${Math.round(words / 1000)},000 words.</p>`;
  return h;
}
ACTS.random = () => openEntry(E[Math.floor(Math.random() * E.length)].id);
ACTS.resume = () => { const id = S.resume; go({ v: 'entry', id, top: S.pos[id] || 0 }); };
ACTS.hidehint = () => { S.hint = 1; save(); showRes(''); };
ACTS.copykey = async () => { try { await navigator.clipboard.writeText(S.key); toast('Key copied.'); } catch (e) { sheet(`<h3>The key</h3><textarea class="field" readonly style="min-height:70px">${esc(S.key)}</textarea>`); } };

/* ---------- entry ---------- */
function paraHTML(e, i, last) {
  const [k, page, text] = e.P[i];
  const pill = page !== last ? `<button class="pg" data-leaf="${page + OFF}">p. ${page}</button>` : '';
  if (k === 'tablehead') return `<div class="thead" data-i="${i}">${pill}${esc(text)}</div>`;
  if (k === 'row') {
    const j = text.lastIndexOf(' — ');
    const a = j >= 0 ? text.slice(0, j) : text, b = j >= 0 ? text.slice(j + 3) : '';
    return `<div class="trow${/^\d/.test(a) ? '' : ' period'}" data-i="${i}"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;
  }
  if (k === 'refs') return `<p class="refs" data-i="${i}">${pill}<b>Further references</b>${refsHTML(e, text)}</p>`;
  return `<p${k === 'float' ? ' class="float"' : ''} data-i="${i}">${pill}${linkify(text, e.id)}</p>`;
}
VIEWS.entry = st => {
  const e = byId[st.id]; if (!e) return VIEWS.home(st);
  setTitle(e.h);
  let h = `<article class="entry"><h1 class="head">${esc(e.h)}</h1>`;
  if (e.q) h += `<div class="qual">${esc(e.q)}</div>`;
  h += `<div class="meta"><button class="chip" data-leaf="${e.lf}">${pp(e)} · see the page</button>`;
  if (e.au) h += `<button class="chip" data-go="${attr({ v: 'list', kind: 'sig', id: e.sig })}">${esc(e.au)}</button>`;
  else if (e.sig) h += `<span>signed ${esc(e.sig)}</span>`;
  h += e.cat.map(c => `<button class="chip" data-go="${attr({ v: 'list', kind: 'cat', id: c })}">${esc(catName(c))}</button>`).join('') + '</div>';
  h += `<div id="note">${noteHTML(e.id)}</div>`;
  if (e.pl) h += `<div class="card" style="font-family:var(--sans);font-size:14px">Printed sideways in the book. See the pages: <span class="chips" style="margin-top:6px">${e.pl.map(p => `<button class="chip" data-leaf="${p.leaf}">${leafLabel(p.leaf)}</button>`).join('')}</span></div>`;
  let last = e.p;
  for (let i = 0; i < e.P.length; i++) { h += paraHTML(e, i, last); last = e.P[i][1]; }
  if (e.sig && !e.pl) h += `<p class="sig">${esc(e.sig)}</p>`;
  h += '<div class="foot">';
  const xs = [...new Set(e.x.map(x => x[1]))].filter(i => byId[i] && i !== e.id);
  if (xs.length) h += `<div class="sec">See also</div><div class="chips">${xs.map(echip).join('')}</div>`;
  const xf = e.xf.filter(i => !xs.includes(i));
  if (xf.length) h += `<div class="sec">Referred to from</div><div class="chips">${xf.map(echip).join('')}</div>`;
  if (e.mi.length) h += `<div class="sec">Mentioned in ${e.mi.length} other entr${e.mi.length === 1 ? 'y' : 'ies'}</div><div class="chips">${e.mi.map(echip).join('')}</div>`;
  const lib = LIBBY[e.id];
  if (lib) {
    h += `<div class="sec">Its sources in the book’s bibliography</div><ul class="list">` + lib.map(([si, ii]) => {
      const it = si === 'other' ? B.library.other[ii] : B.library.sections[si].items[ii];
      return `<li><button data-go="${attr({ v: 'lib', s: si, it: ii })}"><span class="h" style="font-size:14.5px">${esc(it.t)}</span></button></li>`;
    }).join('') + '</ul>';
  }
  const pv = E[e._i - 1], nx = E[e._i + 1];
  h += `<div class="pn">${pv ? `<button data-act="sib" data-id="${pv.id}">‹ Before<b>${esc(pv.h)}</b></button>` : '<span style="flex:1"></span>'}${nx ? `<button data-act="sib" data-id="${nx.id}">After ›<b>${esc(nx.h)}</b></button>` : '<span style="flex:1"></span>'}</div>`;
  h += '</div></article>';
  VIEW.innerHTML = h;
  const art = $('article', VIEW);
  if (st.hl && st.hl.length) markEl(art, st.hl);
  if (st.pi != null && st.top == null) {
    const p = $(`[data-i="${st.pi}"]`, art);
    if (p) setTimeout(() => { p.classList.add('target'); p.scrollIntoView({ block: 'center' }); }, 30);
  }
  S.hist = [e.id, ...S.hist.filter(i => i !== e.id)].slice(0, 60); S.resume = e.id; save();
  const bm = tool('Bookmark', S.bm[e.id] ? '★' : '☆', b => {
    if (S.bm[e.id]) delete S.bm[e.id]; else S.bm[e.id] = Date.now(); save();
    b.textContent = S.bm[e.id] ? '★' : '☆'; toast(S.bm[e.id] ? 'Bookmarked.' : 'Bookmark removed.');
  });
  bm.style.fontSize = '24px';
  tool('Note', '✎', () => editNote(e.id));
  tool('Read aloud', '▶', b => listenSheet(b, e)).id = 'speakbtn';
  tool('Text size', 'Aa', () => sizeSheet()).style.fontSize = '17px';
};
ACTS.sib = t => rep({ v: 'entry', id: t.dataset.id });
const catName = c => (B.cats.find(x => x.id === c) || { name: c }).name;
function noteHTML(id) { const n = S.notes[id]; return n && n.t ? `<div class="note-box" data-act="note" data-id="${id}">${esc(n.t)}</div>` : ''; }
ACTS.note = t => editNote(t.dataset.id);
function editNote(id) {
  const n = S.notes[id];
  const box = sheet(`<h3>Note on ${esc(byId[id].h)}</h3><textarea class="field" id="nt" placeholder="Your note">${esc(n ? n.t : '')}</textarea>
    <div class="row-btns"><button class="btn" id="ns">Save</button>${n ? '<button class="btn ghost" id="nd">Delete</button>' : ''}</div>`);
  $('#ns', box).onclick = () => { const t = $('#nt', box).value.trim(); if (t) S.notes[id] = { t, ts: Date.now() }; else delete S.notes[id]; save(); closeSheet(); const el = $('#note'); if (el) el.innerHTML = noteHTML(id); };
  const d = $('#nd', box); if (d) d.onclick = () => { delete S.notes[id]; save(); closeSheet(); const el = $('#note'); if (el) el.innerHTML = ''; };
}
function sizeSheet() {
  const box = sheet(`<h3>Text size</h3><input type="range" id="fs" min="0.8" max="1.6" step="0.05" value="${S.font}">
    <p class="entry" style="margin-top:10px">The quick brown fox jumps over the lazy dog.</p>`);
  $('#fs', box).oninput = ev => { S.font = +ev.target.value; document.documentElement.style.setProperty('--fs', S.font); save(); };
}
VIEW.addEventListener('scroll', debounce(() => {
  const st = history.state; if (!st || st.v !== 'entry' || st.pg) return;
  S.pos[st.id] = VIEW.scrollTop; S.resume = st.id;
  const ks = Object.keys(S.pos); if (ks.length > 60) delete S.pos[ks[0]];
  save();
}, 500), { passive: true });

/* ---------- read aloud ---------- */
let SPK = null;
function chunks(text) {
  const out = []; let cur = '';
  for (const s of text.split(/(?<=[.!?;:]["”’)]?)\s+/)) {
    if ((cur + ' ' + s).length > 240 && cur) { out.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s;
  }
  if (cur) out.push(cur); return out;
}
/* The good voice is in a reading app he already has: hand the entry over as a text file. */
function spokenHead(h) { return h.replace(/[A-Za-zÀ-ÿ]{2,}/g, w => w === w.toUpperCase() && !/^(II|III|IV|VI|VII|VIII|IX|XI|CHOAM)$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w); }
function listenText(e) {
  const out = [spokenHead(e.h) + '.'];
  if (e.q) out.push(e.q);
  if (e.au) out.push('By ' + e.au + '.');
  for (const [k, , t] of e.P) {
    const x = t.replace(/[⁰-⁹¹²³]+/g, '').replace(/\s+/g, ' ').trim();
    if (!x || (k === 'float' && (x[0] === '©' || x.length < 4))) continue;
    out.push(k === 'refs' ? 'Further references: ' + x : x);
  }
  return out.join('\n\n') + '\n';
}
async function handOver(e) {
  const text = listenText(e);
  const name = spokenHead(e.h).replace(/[^\w ,.'()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) + '.txt';
  const file = new File([text], name, { type: 'text/plain' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
    if (navigator.share) { await navigator.share({ title: spokenHead(e.h), text }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('Text copied. Paste it into the reading app.'); }
  catch (err) { sheet(`<h3>The text</h3><textarea class="field" readonly>${esc(text)}</textarea>`); }
}
function listenSheet(btn, e) {
  if (SPK) return stopSpeak();
  const box = sheet(`<h3>Listen</h3>
    <div class="row-btns"><button class="btn" id="lh">Send to a reading app</button><button class="btn ghost" id="lp">The phone’s own voice</button></div>
    <p class="muted small" style="margin-top:12px">A reading app has the far better voice. The entry goes over as a text file: choose the app in the list that opens.</p>`);
  $('#lh', box).onclick = () => { closeSheet(); handOver(e); };
  $('#lp', box).onclick = () => { closeSheet(); toggleSpeak(btn); };
}
function toggleSpeak(btn) {
  if (!('speechSynthesis' in window)) return toast('This device offers no voice.');
  if (SPK) return stopSpeak();
  const ps = $$('article.entry p[data-i]:not(.refs)', VIEW); if (!ps.length) return;
  const top = VIEW.getBoundingClientRect().top;
  let start = ps.findIndex(p => p.getBoundingClientRect().bottom > top + 40); if (start < 0) start = 0;
  SPK = { ps, i: start, q: [], btn }; btn.textContent = '■'; btn.classList.add('on');
  speakNext();
}
function speakNext() {
  if (!SPK) return;
  if (!SPK.q.length) {
    $$('.speaking', VIEW).forEach(p => p.classList.remove('speaking'));
    if (SPK.i >= SPK.ps.length) return stopSpeak();
    const p = SPK.ps[SPK.i++]; p.classList.add('speaking'); p.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const clone = p.cloneNode(true); $$('.pg', clone).forEach(x => x.remove());
    SPK.q = chunks(clone.textContent.replace(/[⁰-⁹¹²³]+/g, ''));
  }
  const u = new SpeechSynthesisUtterance(SPK.q.shift()); u.rate = S.rate || 1; u.lang = 'en-GB';
  const v = S.voice && speechSynthesis.getVoices().find(x => x.name === S.voice); if (v) { u.voice = v; u.lang = v.lang; }
  const me = SPK; u.onend = () => { if (SPK === me) speakNext(); }; u.onerror = () => { if (SPK === me) stopSpeak(); };
  speechSynthesis.speak(u);
}
function stopSpeak() {
  if (!SPK) return; const b = SPK.btn; SPK = null;
  try { speechSynthesis.cancel(); } catch (e) { /* none */ }
  $$('.speaking', VIEW).forEach(p => p.classList.remove('speaking'));
  if (b) { b.textContent = '▶'; b.classList.remove('on'); }
}

/* ---------- front matter sections ---------- */
VIEWS.section = st => {
  const s = B.sections.find(x => x.id === st.id); if (!s) return VIEWS.home(st);
  setTitle(s.title);
  let h = `<article class="entry"><h1 class="head">${esc(s.title)}</h1><div class="meta"><button class="chip" data-leaf="${s.lf}">${leafLabel(s.lf)} · see the page</button></div>`;
  if (s.id === 'chronology') h += `<div class="card" style="font-family:var(--sans);font-size:14px">The same chronology, line by line: <button class="chip" data-go="${attr({ v: 'time', tab: 'time' })}">open it under Time</button></div>`;
  let last = s.lf;
  s.P.forEach((p, i) => {
    const pill = p[1] !== last ? `<button class="pg" data-leaf="${p[1]}">${leafLabel(p[1])}</button>` : ''; last = p[1];
    h += `<p data-i="${i}">${pill}${linkify(p[2], null)}</p>`;
  });
  VIEW.innerHTML = h + '</article>';
  const art = $('article', VIEW);
  if (st.hl && st.hl.length) markEl(art, st.hl);
  if (st.pi != null && st.top == null) { const p = $(`[data-i="${st.pi}"]`, art); if (p) setTimeout(() => { p.classList.add('target'); p.scrollIntoView({ block: 'center' }); }, 30); }
  tool('Read aloud', '▶', b => toggleSpeak(b));
  tool('Text size', 'Aa', () => sizeSheet()).style.fontSize = '17px';
};

/* ---------- browse ---------- */
const SEG = (cur, items, base) => `<div class="seg">${items.map(([id, name]) => `<button class="${id === cur ? 'on' : ''}" data-rep="${attr(Object.assign({}, base, { t: id }))}">${esc(name)}</button>`).join('')}</div>`;
VIEWS.browse = st => {
  const t = st.t || 'az'; setTitle('Browse');
  let h = SEG(t, [['az', 'A–Z'], ['subj', 'Subjects'], ['auth', 'Contributors'], ['src', 'Sources'], ['book', 'The book']], { v: 'browse' });
  if (t === 'az') {
    const letters = []; let body = '', cur = '';
    for (const e of E) {
      const L = e._fh.replace(/^the /, '')[0].toUpperCase();
      if (L !== cur) { if (cur) body += '</ul>'; cur = L; letters.push(L); body += `<div class="letter" id="L-${L}">${L}</div><ul class="list">`; }
      body += entryRow(e);
    }
    h += `<div class="strip" style="top:auto;position:static;margin-top:0;padding-top:0">${letters.map(L => `<button data-act="letter" data-l="${L}">${L}</button>`).join('')}</div>` + body + '</ul>';
  } else if (t === 'subj') {
    h += '<ul class="list">' + B.cats.map(c => `<li><button data-go="${attr({ v: 'list', kind: 'cat', id: c.id })}"><span class="h">${esc(c.name)}</span><span class="n">${E.filter(e => e.cat.includes(c.id)).length}</span></button></li>`).join('') + '</ul>';
    h += `<p class="muted small" style="margin-top:14px">The subject classes are the builder’s, not the book’s; an entry may stand in several.</p>`;
  } else if (t === 'auth') {
    const cs = B.contributors.slice().sort((a, b) => b.ids.length - a.ids.length || (a.name || a.sig).localeCompare(b.name || b.sig));
    h += '<ul class="list">' + cs.map(c => c.ids.length
      ? `<li><button data-go="${attr({ v: 'list', kind: 'sig', id: c.sig })}"><span class="h">${esc(c.name || c.sig)}<small>${c.name ? esc(c.sig) : 'initials not matched to a name in the book’s list'}</small></span><span class="n">${c.ids.length}</span></button></li>`
      : `<li><div class="it"><span class="h muted">${esc(c.name)}<small>${esc(c.sig)} · no entry matched to these initials</small></span></div></li>`).join('') + '</ul>';
    const uns = E.filter(e => !e.sig).length;
    h += `<p class="muted small" style="margin-top:14px">${uns} of the ${E.length} entries are unsigned.</p>`;
  } else if (t === 'src') {
    h += `<div class="search" style="position:static;margin-top:0;padding-top:0"><input id="lf" type="search" placeholder="Filter the sources" value="${esc(st.f || '')}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div><div id="libres"></div>`;
  } else {
    h += '<ul class="list">' + B.sections.map(s => `<li><button data-go="${attr({ v: 'section', id: s.id })}"><span class="h">${esc(s.title)}</span><span class="n">${leafLabel(s.lf)}</span></button></li>`).join('') + '</ul>';
    h += `<div class="card"><h3>Go to a page</h3><div style="display:flex;gap:8px"><input class="field" id="gp" type="number" inputmode="numeric" min="1" max="${B.meta.leaves - OFF - 1}" placeholder="1–${B.meta.leaves - OFF - 1}"><button class="btn" data-act="gopage">Open</button></div>
      <div class="row-btns">${Object.entries(B.meta.front).filter(([l, n], i, a) => i === a.findIndex(x => x[1] === n)).map(([l, n]) => `<button class="chip" data-leaf="${l}">${esc(n)}</button>`).join('')}</div></div>`;
    h += `<p class="muted small">${esc(B.meta.title)}. ${esc(B.meta.by)}. ${esc(B.meta.pub)}.</p><p class="muted small">${esc(B.meta.note)}</p><p class="muted small">This copy was built on ${esc(B.meta.built)}.</p>`;
  }
  VIEW.innerHTML = h;
  if (t === 'src') {
    const f = $('#lf'); const draw = () => { $('#libres').innerHTML = libHome(f.value); };
    f.oninput = debounce(() => { const s = history.state; s.f = f.value; history.replaceState(s, ''); draw(); }, 130); draw();
  }
};
ACTS.letter = t => { const el = document.getElementById('L-' + t.dataset.l); if (el) el.scrollIntoView({ block: 'start' }); };
ACTS.gopage = () => { const n = +$('#gp').value; if (n >= 1 && n + OFF < B.meta.leaves) openPage(n + OFF); else toast('No such page.'); };

function libItem(it, sec) {
  const pg = it.page && /^\d+$/.test(String(it.page)) ? `<button class="chip" data-leaf="${+it.page + OFF}">p. ${it.page}</button>` : '';
  return `<li><div class="it" style="display:block"><div class="h" style="font-size:15.5px">${esc(it.t)}${it.star ? ' <span class="muted">*</span>' : ''}</div>
    <div class="chips" style="margin-top:6px">${pg}${sec ? `<span class="chip" style="background:none;border:1px solid var(--line);color:var(--dim)">${esc(sec)}</span>` : ''}${it.cited.map(echip).join('')}</div></div></li>`;
}
function libHome(f) {
  const L = B.library, ff = fold(f || '').trim();
  if (ff.length >= 2) {
    let h = '', n = 0;
    L.sections.forEach(s => s.items.forEach(it => { if (fold(it.t).includes(ff)) { h += libItem(it, s.code); n++; } }));
    L.other.forEach(it => { if (fold(it.t).includes(ff)) { h += libItem(it, 'not in the bibliography'); n++; } });
    return n ? `<div class="sec">${n} source${n === 1 ? '' : 's'}</div><ul class="list">${h}</ul>` : '<p class="muted">No source matches.</p>';
  }
  let h = `<p class="muted small">The book’s own bibliography of its invented sources, section by section, with the entries that cite each.</p><ul class="list">`;
  L.sections.forEach((s, i) => { h += `<li><button data-go="${attr({ v: 'lib', s: i })}"><span class="h"><span class="muted">${esc(s.code)}.</span> ${esc(s.title)}</span><span class="n">${s.items.length}</span></button></li>`; });
  h += `<li><button data-go="${attr({ v: 'lib', s: 'other' })}"><span class="h">Cited in entries, not found in the bibliography</span><span class="n">${L.other.length}</span></button></li></ul>`;
  h += `<details><summary>Abbreviations</summary><ul class="list">${Object.entries(L.abbr).map(([k, v]) => `<li><div class="it"><span class="n" style="width:56px">${esc(k)}</span><span class="h" style="font-size:15px">${esc(v)}</span></div></li>`).join('')}</ul></details>`;
  return h;
}
VIEWS.lib = st => {
  const L = B.library, other = st.s === 'other', s = other ? { code: '', title: 'Cited in entries, not found in the bibliography', items: L.other } : L.sections[st.s];
  setTitle(other ? 'Other sources' : 'Sources · ' + s.code);
  let h = `<h2 style="font-size:20px;margin:6px auto 2px">${esc(s.title)}</h2>`;
  if (s.items.some(i => i.star)) h += `<p class="muted small">${esc(B.meta.ui.starNote)}</p>`;
  h += `<ul class="list">${s.items.map((it, i) => libItem(it).replace('<li>', `<li id="it-${i}">`)).join('')}</ul>`;
  VIEW.innerHTML = h;
  if (st.it != null && st.top == null) { const el = document.getElementById('it-' + st.it); if (el) setTimeout(() => { el.scrollIntoView({ block: 'center' }); el.style.background = 'var(--acc-bg)'; }, 30); }
};
VIEWS.list = st => {
  let title = '', es = [], note = '';
  if (st.kind === 'cat') { title = catName(st.id); es = E.filter(e => e.cat.includes(st.id)); }
  else if (st.kind === 'sig') { const c = B.contributors.find(x => x.sig === st.id); title = c && c.name ? c.name : st.id; es = E.filter(e => e.sig === st.id); note = c ? `Entries signed ${c.sig}.` : ''; }
  setTitle(title);
  VIEW.innerHTML = `<h2 style="font-size:21px;margin:6px auto 2px">${esc(title)}</h2><p class="muted small">${es.length} entr${es.length === 1 ? 'y' : 'ies'}. ${esc(note)}</p><ul class="list">${es.map(e => entryRow(e)).join('')}</ul>`;
};

/* ---------- timeline ---------- */
const yr = y => y < 0 ? (-y) + ' ' + B.meta.ui.neg : y + ' ' + B.meta.ui.pos;
function span(y, y2) { if (y === y2) return yr(y); if ((y < 0) === (y2 < 0)) return Math.abs(y) + '–' + Math.abs(y2) + ' ' + (y < 0 ? B.meta.ui.neg : B.meta.ui.pos); return yr(y) + ' – ' + yr(y2); }
VIEWS.time = st => {
  const t = st.t || 'chron', T = B.timeline; setTitle('Time');
  let h = SEG(t, [['chron', 'Chronology'], ['lives', 'Lives'], ['all', 'Both together'], ['emp', B.meta.ui.table]], { v: 'time' });
  if (t === 'emp') {
    h += `<div class="search" style="position:static;margin-top:0;padding-top:0"><input id="ef" type="search" placeholder="Filter by name, house or year" value="${esc(st.f || '')}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div><ul class="tl" id="emp"></ul>`;
    VIEW.innerHTML = h;
    const f = $('#ef'); const draw = () => {
      const ff = fold(f.value).trim(), num = /^-?\d+$/.test(ff) ? +ff : null; let out = '', house = null, n = 0;
      for (const r of T.table) {
        if (ff && !(num != null ? (r.y <= num && num <= r.y2) || r.t.startsWith(ff + '.') : fold(r.t + ' ' + r.house).includes(ff))) continue;
        if (r.house !== house) { house = r.house; out += `<li class="era"><div>${esc(house)}</div></li>`; }
        out += `<li class="${r.k === 'period' ? 'period' : ''}" data-leaf="${r.leaf}"><div class="yr">${esc(r.label || span(r.y, r.y2))}</div><div class="tx">${esc(r.t)}</div></li>`; n++;
      }
      $('#emp').innerHTML = out || '<li class="era"><div>No row matches</div></li>';
    };
    f.oninput = debounce(() => { const s = history.state; s.f = f.value; history.replaceState(s, ''); draw(); }, 130); draw();
    return;
  }
  let rows = [];
  if (t !== 'lives') rows = rows.concat(T.events);
  if (t !== 'chron') rows = rows.concat(T.lives);
  rows = rows.map((r, i) => [r, i]).sort((a, b) => a[0].y - b[0].y || a[1] - b[1]).map(x => x[0]);
  if (t === 'chron') rows = T.events;
  let era = null;
  h += '<ul class="tl">';
  for (const r of rows) {
    const e2 = r.y < 0 ? B.meta.ui.negName : B.meta.ui.posName;
    if (e2 !== era) { era = e2; h += `<li class="era"><div>${era}</div></li>`; }
    if (r.k === 'life') h += `<li class="life" data-e="${r.id}"><div class="yr">${span(r.y, r.y2)}</div><div class="tx">${esc(r.t)}</div></li>`;
    else { const m = /(\d+)$/.exec(r.page || ''); h += `<li data-leaf="${m ? 5 + (+m[1]) : 6}"><div class="yr">${esc(r.label)}</div><div class="tx">${esc(r.t)}</div></li>`; }
  }
  h += '</ul>';
  h += `<p class="muted small" style="margin-top:14px">${t === 'lives' ? 'Dates of the persons who have an entry with dates in its heading.' : 'The chronology printed at the front of the book'}${t === 'all' ? ', with the persons who have dated entries (♦) set among its events.' : t === 'chron' ? '. Tap a line for the printed page.' : ''} ${esc(B.meta.ui.timeNote)}</p>`;
  VIEW.innerHTML = h;
};

/* ---------- mine ---------- */
VIEWS.mine = st => {
  setTitle('Mine');
  const bms = Object.keys(S.bm).filter(i => byId[i]).sort((a, b) => S.bm[b] - S.bm[a]);
  const notes = Object.keys(S.notes).filter(i => byId[i]).sort((a, b) => S.notes[b].ts - S.notes[a].ts);
  const hist = S.hist.filter(i => byId[i]);
  let h = `<div class="sec" style="margin-top:4px">Bookmarks</div>` + (bms.length ? `<ul class="list">${bms.map(i => entryRow(byId[i])).join('')}</ul>` : `<p class="muted small">None yet. The star at the top of an entry sets one.</p>`);
  h += `<div class="sec">Notes</div>` + (notes.length ? `<ul class="list">${notes.map(i => entryRow(byId[i], `<span class="snip">${esc(S.notes[i].t.slice(0, 160))}</span>`)).join('')}</ul><div class="row-btns"><button class="btn ghost" data-act="copynotes">Copy all notes</button></div>` : `<p class="muted small">None yet. The pencil at the top of an entry writes one.</p>`);
  h += `<div class="sec">Opened</div>` + (hist.length ? `<ul class="list">${hist.slice(0, 40).map(i => entryRow(byId[i])).join('')}</ul>` : `<p class="muted small">Nothing opened yet.</p>`);
  VIEW.innerHTML = h;
  tool('Settings', '⚙', () => go({ v: 'settings', tab: 'mine' }));
};
ACTS.copynotes = async () => {
  const t = Object.keys(S.notes).filter(i => byId[i]).map(i => byId[i].h + ' (' + pp(byId[i]) + ')\n' + S.notes[i].t).join('\n\n');
  try { await navigator.clipboard.writeText(t); toast('Notes copied.'); } catch (e) { sheet(`<h3>Notes</h3><textarea class="field" readonly>${esc(t)}</textarea>`); }
};

/* ---------- settings ---------- */
VIEWS.settings = st => {
  setTitle('Settings');
  VIEW.innerHTML = `
    <div class="card"><h3>Reading</h3>
      <label class="lab">Text size</label><input type="range" id="fs" min="0.8" max="1.6" step="0.05" value="${S.font}">
      <label class="lab">Reading-aloud speed</label><input type="range" id="rate" min="0.7" max="1.4" step="0.05" value="${S.rate}">
      <label class="lab">Voice</label><select class="field" id="voice"><option value="">The phone’s own choice</option></select></div>
    <div class="card"><h3>Page images off line</h3>
      <div class="small">The text is always on the phone. The images of the printed pages are fetched when first looked at and kept; this fetches them all at once (about 30 MB).</div>
      <p class="small muted" id="pc"></p><progress id="pp" max="${B.meta.leaves}" value="0" hidden></progress>
      <div class="row-btns"><button class="btn ghost" id="dl">Fetch all page images</button></div></div>
    <div class="card"><h3>Questions (the Ask tab)</h3>
      <div class="small">A question is answered by Claude from passages of the book. That needs a connection and an API key from the Claude Console. The key is kept on this phone only and is sent to no one but Anthropic.</div>
      <label class="lab">API key</label><input class="field" id="ak" type="password" autocomplete="off" placeholder="${S.apiKey ? 'A key is stored. Paste a new one to replace it.' : 'sk-ant-…'}">
      <div class="row-btns"><button class="btn ghost" id="aks">Store</button>${S.apiKey ? '<button class="btn ghost" id="akd">Remove the key</button>' : ''}</div></div>
    <div class="card"><h3>Reading aloud: the listening test</h3>
      <div class="small">A trial of recorded narration with a quiet background, to find out what this phone will play, also with the screen locked.</div>
      <div class="row-btns"><button class="btn ghost" data-go="${attr({ v: 'listen', tab: 'mine' })}">Open the listening test</button></div></div>
    <div class="card"><h3>This copy</h3>
      <div class="small">${esc(B.meta.title)}. Built ${esc(B.meta.built)}. ${standalone() ? 'Running from the Home Screen.' : 'Running in the browser.'}</div>
      <div class="row-btns"><button class="btn ghost" data-act="copykey">Copy the key</button><button class="btn ghost" id="upd">Look for a newer build</button></div>
      <p class="small muted">Bookmarks, notes and the API key live on this phone only. Removing the app from the Home Screen removes them.</p></div>`;
  $('#fs').oninput = ev => { S.font = +ev.target.value; document.documentElement.style.setProperty('--fs', S.font); save(); };
  $('#rate').oninput = ev => { S.rate = +ev.target.value; save(); };
  const vs = $('#voice'); const fill = () => {
    const voices = ('speechSynthesis' in window ? speechSynthesis.getVoices() : []).filter(v => /^en/i.test(v.lang));
    vs.innerHTML = '<option value="">The phone’s own choice</option>' + voices.map(v => `<option value="${esc(v.name)}"${v.name === S.voice ? ' selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  };
  fill(); if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = fill;
  vs.onchange = () => { S.voice = vs.value; save(); };
  $('#aks').onclick = () => { const v = $('#ak').value.trim(); if (!v) return toast('Paste the key first.'); S.apiKey = v; save(); toast('Key stored on this phone.'); rep({ v: 'settings', tab: 'mine' }); };
  const akd = $('#akd'); if (akd) akd.onclick = () => { delete S.apiKey; save(); toast('Key removed.'); rep({ v: 'settings', tab: 'mine' }); };
  const count = async () => { try { const c = await caches.open(PCACHE); const n = (await c.keys()).length; $('#pc').textContent = n + ' of ' + B.meta.leaves + ' page images are on the phone.'; } catch (e) { $('#pc').textContent = ''; } };
  count();
  $('#dl').onclick = async () => {
    const btn = $('#dl'), pr = $('#pp'); btn.disabled = true; pr.hidden = false;
    try { const fails = await fetchAllPages(n => { pr.value = n; }); toast(fails ? fails + ' pages could not be fetched; try again.' : 'All page images are on the phone.'); }
    catch (e) { toast('Stopped: ' + (e.message || e)); }
    btn.disabled = false; count();
  };
  $('#upd').onclick = async () => {
    try { const r = await navigator.serviceWorker.getRegistration(); if (!r) return toast('Not available here.'); await r.update(); toast(r.installing || r.waiting ? 'A newer build is being fetched.' : 'This is the newest build.'); }
    catch (e) { toast('Could not look: no connection?'); }
  };
};

/* ---------- page images ---------- */
const purl = l => 'p/' + String(l).padStart(3, '0') + '.bin';
async function pageBlob(leaf) {
  const url = purl(leaf); let c = null, r = null;
  try { c = await caches.open(PCACHE); r = await c.match(url); } catch (e) { c = null; }
  if (!r) {
    r = await fetch(url); if (!r.ok) throw new Error('The page image could not be fetched.');
    if (c) { try { await c.put(url, r.clone()); } catch (e) { /* cache full */ } }
  }
  return new Blob([await decrypt(await r.arrayBuffer())], { type: 'image/png' });
}
async function fetchAllPages(prog) {
  const c = await caches.open(PCACHE); const q = [...Array(B.meta.leaves).keys()]; let done = 0, fails = 0;
  const worker = async () => {
    while (q.length) {
      const url = purl(q.shift());
      try { if (!(await c.match(url))) { const r = await fetch(url); if (r.ok) await c.put(url, r); else fails++; } } catch (e) { fails++; }
      prog(++done);
    }
  };
  await Promise.all([0, 1, 2, 3, 4, 5].map(worker)); return fails;
}
async function rotated(blob, deg) {
  const bm = await createImageBitmap(blob), flip = deg % 180 !== 0;
  const c = document.createElement('canvas'); c.width = flip ? bm.height : bm.width; c.height = flip ? bm.width : bm.height;
  const x = c.getContext('2d'); x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(bm, -bm.width / 2, -bm.height / 2);
  return new Promise(res => c.toBlob(res, 'image/png'));
}
const PGR = { leaf: -1, rot: 0, zoom: 1, url: null, seq: 0 };
function openPage(leaf, rot) {
  leaf = Math.max(0, Math.min(B.meta.leaves - 1, leaf));
  const cur = history.state || {}; const pg = { leaf, rot: rot != null ? rot : (PLATE[leaf] || 0) };
  closeSheet();
  if (cur.pg) { cur.pg = pg; history.replaceState(cur, ''); showPager(pg); }
  else { keepTop(); const st = Object.assign({}, history.state, { pg, d: (cur.d || 0) + 1 }); history.pushState(st, ''); showPager(pg); $('#back').hidden = false; }
}
async function showPager(pg) {
  const P = $('#pager'), img = $('img', P), sc = $('.pg-scroll', P);
  const fresh = P.hidden || PGR.leaf !== pg.leaf || PGR.rot !== pg.rot;
  P.hidden = false; if (!fresh) return;
  PGR.leaf = pg.leaf; PGR.rot = pg.rot; PGR.zoom = pg.rot % 180 ? 2.4 : 1; const seq = ++PGR.seq;
  $('.pg-label', P).textContent = leafLabel(pg.leaf);
  const on = (ONLEAF[pg.leaf] || []).slice(0, 3);
  $('.pg-on', P).innerHTML = on.map(i => `<a data-e="${i}">${esc(byId[i].h)}</a>`).join(' · ');
  img.style.visibility = 'hidden';
  try {
    let blob = await pageBlob(pg.leaf); if (pg.rot) blob = await rotated(blob, pg.rot);
    if (seq !== PGR.seq) return;
    if (PGR.url) URL.revokeObjectURL(PGR.url);
    PGR.url = URL.createObjectURL(blob); img.src = PGR.url; img.style.width = (PGR.zoom * 100) + '%'; img.style.visibility = 'visible';
    sc.scrollTop = 0; sc.scrollLeft = 0;
  } catch (e) { if (seq === PGR.seq) toast(e instanceof TypeError ? 'That page image is not on the phone yet, and there is no connection.' : (e.message || 'The page image could not be shown.')); }
}
function hidePager() { const P = $('#pager'); if (P.hidden) return; P.hidden = true; PGR.leaf = -1; $('#back').hidden = !((history.state || {}).d > 0); }
$('#pager').addEventListener('click', ev => {
  const b = ev.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a, img = $('#pager img');
  if (a === 'close') return history.back();
  if (a === 'prev') return openPage(PGR.leaf - 1);
  if (a === 'next') return openPage(PGR.leaf + 1);
  if (a === 'rot') return openPage(PGR.leaf, (PGR.rot + 90) % 360);
  if (a === 'zoom') { const zs = [1, 1.8, 3]; PGR.zoom = zs[(zs.findIndex(z => z >= PGR.zoom - 0.01) + 1) % zs.length]; img.style.width = (PGR.zoom * 100) + '%'; }
});
(() => {
  const sc = $('.pg-scroll'); let x0 = 0, y0 = 0, t0 = 0, lastTap = 0;
  sc.addEventListener('touchstart', ev => { if (ev.touches.length === 1) { x0 = ev.touches[0].clientX; y0 = ev.touches[0].clientY; t0 = Date.now(); } }, { passive: true });
  sc.addEventListener('touchend', ev => {
    const t = ev.changedTouches[0]; const dx = t.clientX - x0, dy = t.clientY - y0;
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) { const now = Date.now(); if (now - lastTap < 320) { $('#pager [data-a="zoom"]').click(); lastTap = 0; } else lastTap = now; return; }
    if (PGR.zoom <= 1.01 && Math.abs(dx) > 70 && Math.abs(dy) < 60 && Date.now() - t0 < 600) openPage(PGR.leaf + (dx < 0 ? 1 : -1));
  }, { passive: true });
})();

/* ---------- listening test: recorded narration and backgrounds ---------- */
const ACACHE = 'audio-1';
const LT = { els: [], urls: {}, log: [], t0: 0, tick: null, away: null, bed: 1, lvl: 'q' };
const LTBEDS = [[1, 'Desert'], [2, 'Reading room'], [3, 'Between the stars']];
async function audioURL(name) {
  if (LT.urls[name]) return LT.urls[name];
  const url = 'a/' + name + '.bin'; let c = null, r = null;
  try { c = await caches.open(ACACHE); r = await c.match(url); } catch (e) { c = null; }
  if (!r) {
    r = await fetch(url); if (!r.ok) throw new Error('A sound could not be fetched.');
    if (c) { try { await c.put(url, r.clone()); } catch (e) { /* cache full */ } }
  }
  return (LT.urls[name] = URL.createObjectURL(new Blob([await decrypt(await r.arrayBuffer())], { type: 'audio/mp4' })));
}
function ltLog(msg) {
  LT.log.push(((Date.now() - LT.t0) / 1000).toFixed(1) + ' s  ' + msg); if (LT.log.length > 80) LT.log.shift();
  const el = $('#ltlog'); if (el) el.textContent = LT.log.slice(-10).join('\n');
}
function ltStop() {
  clearInterval(LT.tick); LT.tick = null;
  for (const a of LT.els) { try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) { /* gone */ } }
  LT.els = [];
}
function ltPlay(names, label) {
  // everything here runs inside the tap itself: the sounds were fetched when the page opened
  ltStop(); if (!LT.t0) LT.t0 = Date.now(); ltLog('START ' + label);
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* not offered */ }
  names.forEach((name, i) => {
    const url = LT.urls[name]; if (!url) return ltLog(name + ': not ready');
    const a = new Audio(); a.preload = 'auto'; a.src = url; a._name = /^b/.test(name) ? 'background' : (/^m/.test(name) ? 'voice+background' : 'voice'); a.loop = /^b/.test(name);
    for (const ev of ['playing', 'pause', 'ended', 'error', 'stalled', 'waiting']) a.addEventListener(ev, () => ltLog(a._name + ': ' + ev + (ev === 'error' && a.error ? ' ' + a.error.code : '')));
    LT.els.push(a);
    const pr = a.play(); if (pr && pr.catch) pr.catch(e => ltLog(a._name + ': refused (' + e.name + ')'));
  });
  if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: label, artist: document.title }); } catch (e) { /* not offered */ } }
  LT.tick = setInterval(() => { for (const a of LT.els) a._last = a.currentTime; }, 1000);
}
document.addEventListener('visibilitychange', () => {
  if (!LT.els.length) return;
  if (document.hidden) { LT.away = { at: Date.now(), pos: LT.els.map(a => a.currentTime), played: LT.els.map(a => a._plays || 0) }; ltLog('screen away'); }
  else if (LT.away) {
    const secs = (Date.now() - LT.away.at) / 1000;
    ltLog('screen back after ' + secs.toFixed(0) + ' s: ' + LT.els.map((a, i) => {
      let d = a.currentTime - LT.away.pos[i]; if (a.loop && d < 0) d += a.duration || 0;
      return a._name + (a.paused ? ' PAUSED' : ' playing') + ', moved ' + d.toFixed(0) + ' s';
    }).join('; '));
    LT.away = null;
  }
});
function ltReport() {
  const ua = navigator.userAgent, m = /OS (\d+[_.]\d+(?:[_.]\d+)?)/.exec(ua), t = document.createElement('audio');
  const can = x => t.canPlayType(x) || 'no';
  let voices = []; try { voices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)).map(v => v.name); } catch (e) { /* none */ }
  return ['LISTENING TEST REPORT', 'system: ' + (m ? 'iOS ' + m[1].replace(/_/g, '.') : ua.slice(0, 80)), 'installed on the Home Screen: ' + (standalone() ? 'yes' : 'no'),
    'audio session control: ' + (navigator.audioSession ? 'offered (' + navigator.audioSession.type + ')' : 'not offered'), 'lock-screen controls: ' + ('mediaSession' in navigator ? 'offered' : 'not offered'),
    'formats: m4a ' + can('audio/mp4; codecs="mp4a.40.2"') + ', he-aac ' + can('audio/mp4; codecs="mp4a.40.5"') + ', webm-opus ' + can('audio/webm; codecs="opus"') + ', mp4-opus ' + can('audio/mp4; codecs="opus"'),
    'phone voices offered (' + voices.length + '): ' + voices.slice(0, 12).join(', '), '--- log ---'].concat(LT.log).join('\n');
}
VIEWS.listen = st => {
  setTitle('Listening test');
  const seg = (cur, items, act) => `<div class="seg" style="padding-bottom:6px">${items.map(([id, name]) => `<button class="${id === cur ? 'on' : ''}" data-act="${act}" data-id="${id}">${esc(name)}</button>`).join('')}</div>`;
  VIEW.innerHTML = `
    <p class="small muted">The voice in this test is a stand-in from a small free engine. It is here only to try the mechanics; the real voice is still to be chosen.</p>
    <p id="ltprep" class="small">Fetching the sounds…</p><progress id="ltpp" max="8" value="0"></progress>
    <div id="ltbody" hidden>
    <div class="card"><h3>The background</h3>${seg(LT.bed, LTBEDS, 'ltbed')}${seg(LT.lvl, [['q', 'Quiet'], ['p', 'More present']], 'ltlvl')}
      <div class="row-btns"><button class="btn ghost" data-act="ltgo" data-id="bed">Play the background alone</button></div></div>
    <div class="card"><h3>A · Voice and background as two players</h3><div class="small">The background can then be switched on and off and changed freely.</div>
      <div class="row-btns"><button class="btn" data-act="ltgo" data-id="two">Play</button></div></div>
    <div class="card"><h3>B · Voice and background in one recording</h3><div class="small">The safe way if A fails. Desert background, mixed in beforehand.</div>
      <div class="row-btns"><button class="btn" data-act="ltgo" data-id="one">Play</button></div></div>
    <div class="card"><h3>C · The voice alone</h3><div class="row-btns"><button class="btn ghost" data-act="ltgo" data-id="voice">Play</button><button class="btn ghost" data-act="ltgo" data-id="stop">Stop</button></div></div>
    <div class="card"><h3>What to try</h3><div class="small">With A playing, and again with B: lock the phone for ten seconds or more, then unlock. Flip the silent switch. Try once with earphones. Then press the button and paste the report to Claude, with a word on how each background sounded.</div>
      <pre id="ltlog" class="small" style="white-space:pre-wrap;margin:10px 0 0;font-family:ui-monospace,Menlo,monospace;font-size:11.5px"></pre>
      <div class="row-btns"><button class="btn ghost" data-act="ltcopy">Copy the report</button></div></div></div>`;
  const names = ['v1', 'm1', 'b1q', 'b2q', 'b3q', 'b1p', 'b2p', 'b3p']; let n = 0;
  Promise.all(names.map(x => audioURL(x).then(() => { const p = $('#ltpp'); if (p) p.value = ++n; })))
    .then(() => { const b = $('#ltbody'); if (b) { b.hidden = false; $('#ltprep').hidden = true; $('#ltpp').hidden = true; } })
    .catch(e => { const p = $('#ltprep'); if (p) { p.textContent = 'The sounds could not be fetched: a connection is needed the first time.'; p.className = 'small err'; } });
};
ACTS.ltbed = t => { LT.bed = +t.dataset.id; rep({ v: 'listen', tab: 'mine' }); };
ACTS.ltlvl = t => { LT.lvl = t.dataset.id; rep({ v: 'listen', tab: 'mine' }); };
ACTS.ltgo = t => {
  const bed = 'b' + LT.bed + LT.lvl, name = LTBEDS.find(x => x[0] === LT.bed)[1], id = t.dataset.id;
  if (id === 'stop') { ltLog('stopped by hand'); return ltStop(); }
  if (id === 'bed') return ltPlay([bed], 'background alone (' + name + ', ' + LT.lvl + ')');
  if (id === 'two') return ltPlay(['v1', bed], 'A two players (' + name + ', ' + LT.lvl + ')');
  if (id === 'one') return ltPlay(['m1'], 'B one recording');
  ltPlay(['v1'], 'C voice alone');
};
ACTS.ltcopy = async () => {
  const t = ltReport();
  try { await navigator.clipboard.writeText(t); toast('Report copied.'); } catch (e) { sheet(`<h3>The report</h3><textarea class="field" readonly>${esc(t)}</textarea>`); }
};

/* ---------- offline shell ---------- */
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { keepTop(); save(); } });
boot();
