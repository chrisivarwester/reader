'use strict';
/* Questions answered from passages of the book: local retrieval, then one call to the Claude API with the reader's own key. */

const ASK_MODEL = 'claude-opus-5-5';
const STOPW = new Set(('the a an of and or to in on for with by is are was were be been being it its this that these those as at from which who whom whose ' +
  'what when where why how did do does not no but his her their he she they them i you we had has have if then than so into about over under ' +
  'between after before during can could would should may might will shall tell me explain describe say said according').split(' '));
let IDX = null, ASKCUR = null, ASKBUSY = null;

function askTokens(text) {
  const out = [];
  for (let w of (fold(text).match(/[a-z0-9]+(?:'[a-z]+)*/g) || [])) {
    w = w.replace(/'s$/, '').replace(/'/g, '');
    w = w.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1');
    if (w.length < 2 || STOPW.has(w)) continue;
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}
function askIndex() {
  if (IDX) return IDX;
  const docs = [];
  const build = (kind, obj, head, pageOf) => {
    let buf = [], start = -1, page = '', words = 0;
    const flush = () => { if (buf.length) docs.push({ kind, id: obj.id, pi: start, page, head, text: buf.join('\n') }); buf = []; start = -1; words = 0; };
    obj.P.forEach((p, i) => {
      if (p[0] === 'refs') return;
      if (start < 0) { start = i; page = pageOf(p); }
      buf.push(p[2]); words += p[2].split(' ').length;
      if (words >= (p[0] === 'row' || p[0] === 'tablehead' ? 260 : 170)) flush();
    });
    flush();
  };
  for (const e of E) build('e', e, e.h, p => 'p. ' + p[1]);
  for (const s of B.sections) build('s', s, s.title, p => leafLabel(p[1]));
  const post = new Map(); let total = 0;
  docs.forEach((d, di) => {
    const tf = new Map(); const toks = askTokens(d.text); d.len = toks.length; total += d.len;
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of askTokens(d.head)) tf.set(t, (tf.get(t) || 0) + 3);
    for (const [t, n] of tf) { let a = post.get(t); if (!a) post.set(t, a = []); a.push([di, n]); }
  });
  const first = {}; docs.forEach((d, di) => { if (d.kind === 'e' && first[d.id] == null) first[d.id] = di; });
  IDX = { docs, post, avg: total / docs.length, first };
  return IDX;
}
function retrieve(question, want) {
  const X = askIndex(), N = X.docs.length, score = new Float64Array(N);
  const qt = [...new Set(askTokens(question))];
  for (const t of qt) {
    const a = X.post.get(t); if (!a) continue;
    const idf = Math.log(1 + (N - a.length + 0.5) / (a.length + 0.5));
    for (const [di, n] of a) score[di] += idf * (n * 2.4) / (n + 1.4 * (0.3 + 0.7 * X.docs[di].len / X.avg));
  }
  const order = [...score.keys()].filter(i => score[i] > 0).sort((a, b) => score[b] - score[a]);
  const picked = [], per = {};
  const fq = ' ' + fold(question).replace(/[^a-z0-9' -]/g, ' ') + ' ';
  for (const [name, ids] of B.alias) {
    if (picked.length >= 3) break;
    if (name.length < 4 || ids.length !== 1 || !fq.includes(' ' + fold(name) + ' ')) continue;
    const di = X.first[ids[0]]; if (di != null && !picked.includes(di)) { picked.push(di); per[ids[0]] = 1; }
  }
  for (const di of order) {
    if (picked.length >= want) break;
    const id = X.docs[di].id; if (picked.includes(di) || (per[id] || 0) >= 4) continue;
    per[id] = (per[id] || 0) + 1; picked.push(di);
  }
  const out = picked.map(di => X.docs[di]);
  // a year in the question: add the rows of the dated table whose span holds it
  const te = E.find(e => e.P.some(p => p[0] === 'row'));
  const nums = (question.match(/\b\d{1,5}\b/g) || []).map(Number);
  if (te && nums.length) {
    const neg = new RegExp('\\b' + B.meta.ui.neg.replace(/\./g, '\\.?') + '(?![a-z])', 'i').test(question);
    const rows = [];
    for (const n of nums) { const y = neg ? -n : n; for (const r of B.timeline.table) if (r.y <= y && y <= r.y2 && !rows.includes(r)) rows.push(r); }
    if (rows.length && rows.length <= 8) {
      const first = rows[0], pi = Math.max(0, te.P.findIndex(p => p[0] === 'row' && p[2].startsWith(first.t)));
      out.splice(Math.min(out.length, 1), 0, { kind: 'e', id: te.id, pi, page: leafLabel(first.leaf), head: te.h,
        text: rows.map(r => r.house + ': ' + r.t + ', ' + (r.label || span(r.y, r.y2))).join('\n') });
      if (out.length > want) out.pop();
    }
  }
  return out;
}

function answerHTML(text, n) {
  const paras = esc(text).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  return paras.map(p => '<p>' + p.replace(/\n/g, '<br>').replace(/\[(\d+(?:\s*[,;–-]\s*\d+)*)\]/g, (m, g) => {
    const nums = [];
    for (const part of g.split(/\s*[,;]\s*/)) {
      const r = part.split(/\s*[–-]\s*/).map(Number);
      if (r.length === 2 && r[1] >= r[0] && r[1] - r[0] < 20) for (let i = r[0]; i <= r[1]; i++) nums.push(i); else nums.push(r[0]);
    }
    return '<sup>' + nums.map(i => i >= 1 && i <= n ? `<a data-act="asksrc" data-n="${i}">${i}</a>` : String(i)).join('') + '</sup>';
  }) + '</p>').join('');
}
function askDraw() {
  const box = $('#askout'); if (!box) return;
  const a = ASKCUR; if (!a) { box.innerHTML = ''; return; }
  let h = `<div class="card"><h3>Question</h3><div>${esc(a.q)}</div></div>`;
  if (a.err) h += `<p class="err">${esc(a.err)}</p>`;
  h += `<div class="answer">${a.a ? answerHTML(a.a, a.src.length) : (a.busy ? '<p class="muted">Reading the passages…</p>' : '')}</div>`;
  if (a.note) h += `<p class="muted small">${esc(a.note)}</p>`;
  if (a.src.length) {
    h += `<details${a.busy || !a.a ? '' : ' open'}><summary>The ${a.src.length} passages it was given</summary><ul class="srcs">` +
      a.src.map((s, i) => `<li data-act="asksrc" data-n="${i + 1}"><b>${i + 1}</b><span>${esc(s.head)} <span class="muted">· ${esc(s.page)}</span></span></li>`).join('') + '</ul></details>';
  }
  box.innerHTML = h;
}
ACTS.asksrc = t => {
  const s = ASKCUR && ASKCUR.src[+t.dataset.n - 1]; if (!s) return;
  const hl = [...new Set(askTokens(ASKCUR.q))].filter(w => w.length > 3).slice(0, 6);
  if (s.kind === 'e') openEntry(s.id, { pi: s.pi, hl }); else go({ v: 'section', id: s.id, pi: s.pi, hl });
};
ACTS.askold = t => { ASKCUR = S.asks[+t.dataset.n]; askDraw(); VIEW.scrollTo({ top: 0 }); };
ACTS.askclear = () => { S.asks = []; save(); ASKCUR = null; rep({ v: 'ask' }); };

VIEWS.ask = st => {
  setTitle('Ask');
  if (!S.apiKey) {
    VIEW.innerHTML = `<div class="card"><h3>Ask a question in plain words</h3>
      <p>A question is answered from the passages of the book that bear on it, and every statement points back to the entry and the page.</p>
      <p class="small muted">This is the one part that needs a connection: the question and those passages go to Claude, on an API key of your own from the Claude Console. The key is kept on this phone only.</p>
      <label class="lab">API key</label><input class="field" id="ak" type="password" autocomplete="off" placeholder="sk-ant-…">
      <div class="row-btns"><button class="btn" id="aks">Store the key</button></div></div>`;
    $('#aks').onclick = () => { const v = $('#ak').value.trim(); if (!v) return toast('Paste the key first.'); S.apiKey = v; save(); rep({ v: 'ask' }); };
    return;
  }
  const old = S.asks.map((a, i) => `<li><button data-act="askold" data-n="${i}"><span class="h" style="font-size:15px">${esc(a.q)}</span></button></li>`).join('');
  VIEW.innerHTML = `<div class="ask"><textarea id="aq" rows="3" placeholder="${esc(B.meta.ui.askExample)}"></textarea>
    <div class="row-btns"><button class="btn" id="ago">Ask</button></div></div><div id="askout" style="margin-top:14px"></div>
    ${old ? `<div class="sec">Asked before</div><ul class="list">${old}</ul><div class="row-btns"><button class="btn ghost" data-act="askclear">Forget these</button></div>` : ''}
    <p class="muted small" style="margin-top:18px">Answered from the book’s text only, by ${ASK_MODEL}. If that model declines a question, Anthropic’s stand-in model answers instead.</p>`;
  $('#ago').onclick = () => askRun($('#aq').value);
  askDraw();
};

async function askRun(q) {
  q = (q || '').trim(); if (q.length < 3) return toast('Write the question first.');
  if (ASKBUSY) return;
  const docs = retrieve(q, 12);
  const a = ASKCUR = { q, a: '', src: docs.map(d => ({ kind: d.kind, id: d.id, pi: d.pi, page: d.page, head: d.head })), ts: Date.now(), busy: true };
  askDraw();
  if (!docs.length) { a.busy = false; a.err = 'No passage of the book bears on those words.'; return askDraw(); }
  const passages = docs.map((d, i) => `[${i + 1}] ${d.head} (${d.page})\n${d.text}`).join('\n\n');
  const body = {
    model: ASK_MODEL, max_tokens: 16000, stream: true, fallbacks: 'default',
    system: B.meta.ask,
    messages: [{ role: 'user', content: 'Passages from the book:\n\n' + passages + '\n\nQuestion: ' + q }]
  };
  const ctl = ASKBUSY = new AbortController(); const btn = $('#ago'); if (btn) btn.disabled = true;
  let pending = false; const draw = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; if (ASKCUR === a) askDraw(); }); };
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: {
        'content-type': 'application/json', 'x-api-key': S.apiKey, 'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(body)
    });
    if (!r.ok) {
      let msg = 'The request was refused (' + r.status + ').';
      try { const j = await r.json(); if (j && j.error && j.error.message) msg = (r.status === 401 ? 'The API key was not accepted: ' : r.status === 429 ? 'Too many requests or no credit: ' : '') + j.error.message; } catch (e) { /* not JSON */ }
      throw new Error(msg);
    }
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '', stop = null;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { a.a += ev.delta.text; draw(); }
          else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
          else if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || 'The answer was interrupted.');
        }
      }
    }
    if (stop === 'refusal') a.err = a.a ? 'The answer was cut off: the model declined to go on.' : 'The model declined to answer this question.';
    else if (stop === 'max_tokens') a.note = 'The answer was cut short at the length limit.';
    if (a.a) { S.asks = [{ q: a.q, a: a.a, src: a.src, ts: a.ts }, ...S.asks.filter(x => x.q !== a.q)].slice(0, 12); save(); }
  } catch (e) {
    a.err = e.name === 'AbortError' ? 'Stopped.' : (e instanceof TypeError ? 'No answer came: no connection, or the request was blocked on the way.' : (e.message || String(e)));
  }
  a.busy = false; ASKBUSY = null; if (btn) btn.disabled = false;
  if (ASKCUR === a) askDraw();
}
