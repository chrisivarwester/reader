'use strict';
/* Narration. An entry is read by a recorded voice fetched from a speech service on the reader's own key,
   mixed on the phone with a quiet background into ONE sound (one player: the surest thing on a phone,
   also with the screen locked), and the voice is kept on the phone so it is fetched only once. */

const VCACHE = 'voice-1';
const EL = 'https://api.elevenlabs.io';
const NR = 32000;                                   // working sample rate of the mix
const NBEDS = [[0, 'None'], [1, 'Desert'], [2, 'Reading room'], [3, 'Between the stars']];
const NPART = 2500;                                 // characters per request, at most: a part that breaks off on the way costs little
const NPART_OLD = 9000;                             // the size used until 15 Dec 2026: what was narrated then is still found
for (const [k, v] of Object.entries({ nbed: 2, nlvl: 'q', nrate: 1, npos: {}, nmodel: 'eleven_v4', nmodels: [] })) if (S[k] == null) S[k] = v;

const NAR = { fly: new Map(), got: {}, wake: null, el: null, id: null, url: null, marks: [], dur: 0, seq: 0, state: 'idle', bed: null, bedN: 0, silent: null, lastSave: 0, touched: 0, drag: false, mixKey: '' };

/* ---------- the text that is read ---------- */
function narItems(e) {
  const items = [{ i: -1, t: spokenHead(e.h) + '.' }];
  e.P.forEach(([k, , t], i) => {
    if (k === 'refs' || k === 'float') return;
    let x = t.replace(/[⁰-⁹¹²³]+/g, '').replace(/\s+/g, ' ').trim();
    if (k === 'row') x = x.replace(/(\d)\s*[–-]\s*(\d)/g, '$1 to $2');
    if (x) items.push({ i, t: x });
  });
  return items;
}
function narParts(e, max) {
  const parts = []; let cur = null;
  for (const it of narItems(e)) {
    if (!cur || cur.n + it.t.length + 2 > max) { cur = { items: [], n: 0 }; parts.push(cur); }
    cur.items.push(it); cur.n += it.t.length + 2;
  }
  for (const p of parts) p.text = p.items.map(x => x.t).join('\n\n');
  return parts;
}
const narChars = e => narItems(e).reduce((s, x) => s + x.t.length + 2, 0);
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }
const narModel = () => S.nmodels.find(m => m.id === S.nmodel) || { id: S.nmodel, name: S.nmodel, max: 5000, mult: 1 };
const narMax = cap => Math.max(1000, Math.min(cap || NPART, Math.floor((narModel().max || 5000) * 0.9)));
const narKeyOf = (e, p) => 'v/' + e.id + '/' + S.nvoice + '/' + S.nmodel + '/' + fnv(p.text);
const narCost = n => (n / 1000 * 0.08 * (narModel().mult || 1)).toFixed(2);
/* The parts of an entry and which of them are on the phone. An entry narrated in the earlier, larger parts is taken as it is. */
async function narPlan(e) {
  let c = null; try { c = await caches.open(VCACHE); } catch (err) { c = null; }
  const look = async parts => { const have = []; for (const p of parts) have.push(!!(c && S.nvoice && await c.match(narKeyOf(e, p)))); return have; };
  const old = narParts(e, narMax(NPART_OLD)), oldHave = await look(old);
  if (oldHave.every(Boolean)) return { parts: old, have: oldHave, c, all: true, missing: 0 };
  const parts = narParts(e, narMax()), have = await look(parts);
  return { parts, have, c, all: have.every(Boolean), missing: parts.reduce((n, p, k) => n + (have[k] ? 0 : p.text.length), 0) };
}
/* One part of the voice: from the phone, from a request already under way (never a second paid request for the same part), or from the service. What arrives is kept whether or not anyone still waits for it. */
function narGetPart(e, plan, k) {
  const parts = plan.parts, key = narKeyOf(e, parts[k]), c = plan.c;
  if (NAR.fly.has(key)) return NAR.fly.get(key);
  const job = (async () => {
    const r = c ? await c.match(key) : null;
    if (r) { const b = await r.blob(); NAR.got[key] = b.size; return b; }
    if (!S.elKey || !S.nvoice) throw new Error('The narrator is not set up yet: Mine, the gear.');
    const prev = k ? parts[k - 1].text.slice(-700) : null, next = k + 1 < parts.length ? parts[k + 1].text.slice(0, 700) : null;
    const blob = await narFetchPart(parts[k], prev, next, n => { NAR.got[key] = n; });
    NAR.got[key] = blob.size;
    if (c) { try { await c.put(key, new Response(blob, { headers: { 'content-type': 'audio/mpeg' } })); } catch (err) { /* cache full: played once, not kept */ } }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (err) { /* not offered */ }
    return blob;
  })();
  NAR.fly.set(key, job);
  const done = () => { if (NAR.fly.get(key) === job) NAR.fly.delete(key); };
  job.then(done, done);
  return job;
}
/* the screen is kept on while the voice is on its way: a phone that locks drops the connection, and the part under way is lost */
async function narWake(on) {
  try {
    if (on) { if (!NAR.wake && navigator.wakeLock) { NAR.wake = await navigator.wakeLock.request('screen'); NAR.wake.addEventListener('release', () => { NAR.wake = null; }); } }
    else if (NAR.wake) { const w = NAR.wake; NAR.wake = null; await w.release(); }
  } catch (err) { /* not offered, or refused */ }
}

/* ---------- the speech service ---------- */
async function elFetch(path, opt) {
  let r;
  try { r = await fetch(EL + path, Object.assign({ headers: { 'xi-api-key': S.elKey } }, opt || {})); }
  catch (e) { throw new Error('No connection to the voice service.'); }
  if (!r.ok) {
    let msg = 'The voice service answered ' + r.status + '.';
    try { const d = (await r.json()).detail; const m = d && (d.message || (Array.isArray(d) && d[0] && d[0].msg) || (typeof d === 'string' && d)); if (m) msg = String(m); } catch (e) { /* no detail */ }
    const err = new Error(msg); err.status = r.status; throw err;
  }
  return r;
}
async function narFetchPart(part, prev, next, onBytes) {
  const call = body => elFetch('/v1/text-to-speech/' + encodeURIComponent(S.nvoice) + '/stream?output_format=mp3_44100_128',
    { method: 'POST', headers: { 'xi-api-key': S.elKey, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const plain = { text: part.text, model_id: S.nmodel };
  const full = Object.assign({}, plain); if (prev) full.previous_text = prev; if (next) full.next_text = next;
  let r, tries = 0;
  for (;;) {
    try { r = await call(tries === -1 ? plain : full); break; }
    catch (e) {
      if ((e.status === 400 || e.status === 422) && (prev || next) && tries !== -1) { tries = -1; continue; }   // a model that takes no context
      if (e.status === 429 && tries >= 0 && tries < 3) { tries++; await new Promise(res => setTimeout(res, 2500 * tries)); continue; }
      throw e;
    }
  }
  const chunks = []; let n = 0;
  if (r.body && r.body.getReader) {
    const rd = r.body.getReader();
    try { for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); n += value.length; onBytes(n); } }
    catch (e) { throw new Error('The connection broke off while the narrator was reading. The parts that had arrived are kept; press Narrate again for the rest.'); }
  } else { const b = await r.arrayBuffer(); chunks.push(new Uint8Array(b)); n = b.byteLength; }
  if (n < 2000) throw new Error('The voice service sent no sound.');
  return new Blob(chunks, { type: 'audio/mpeg' });
}
async function narLoadLists() {
  const out = { voices: [], err: null };
  try {                                             // a key may be barred from the list of models: then the stored choice stands
    const ms = await (await elFetch('/v1/models')).json();
    S.nmodels = ms.filter(m => m.can_do_text_to_speech).map(m => ({
      id: m.model_id, name: m.name || m.model_id, max: m.maximum_text_length_per_request || 5000,
      mult: (m.model_rates && m.model_rates.character_cost_multiplier) || (/turbo|flash/.test(m.model_id) ? 0.5 : 1) }));
    if (S.nmodels.length && !S.nmodels.some(m => m.id === S.nmodel)) S.nmodel = (S.nmodels.find(m => m.id === 'eleven_v4') || S.nmodels.find(m => m.id === 'eleven_multilingual_v2') || S.nmodels[0]).id;
  } catch (e) { if (e.status === 401 && /invalid/i.test(e.message)) { out.err = e; return out; } }
  try {
    let token = null;
    for (let page = 0; page < 4; page++) {
      const j = await (await elFetch('/v2/voices?page_size=100' + (token ? '&next_page_token=' + encodeURIComponent(token) : ''))).json();
      for (const v of j.voices || []) out.voices.push({ id: v.voice_id, name: v.name, cat: v.category, lab: v.labels || {}, pre: v.preview_url });
      if (!j.has_more || !j.next_page_token) break; token = j.next_page_token;
    }
    if (out.voices.length && !out.voices.some(v => v.id === S.nvoice)) {
      const pick = out.voices.find(v => /george/i.test(v.name)) || out.voices.find(v => /daniel|brian/i.test(v.name)) || out.voices[0];
      S.nvoice = pick.id; S.nvname = pick.name;
    }
  } catch (e) { out.err = e; }
  save();
  return out;
}

/* ---------- decoding and mixing ---------- */
const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
function narDecode(buf) {
  return new Promise((res, rej) => {
    try { const c = new OAC(2, 2, NR); const p = c.decodeAudioData(buf, res, rej); if (p && p.catch) p.catch(rej); } catch (e) { rej(e); }
  });
}
async function narBed(n) {
  if (NAR.bed && NAR.bedN === n) return NAR.bed;
  NAR.bed = null;
  const url = 'a/b' + n + '.bin'; let c = null, r = null;
  try { c = await caches.open(ACACHE); r = await c.match(url); } catch (e) { c = null; }
  if (!r) {
    try { r = await fetch(url); } catch (e) { throw new Error('The background is not on the phone yet, and there is no connection.'); }
    if (!r.ok) throw new Error('The background could not be fetched.');
    if (c) { try { await c.put(url, r.clone()); } catch (e) { /* cache full */ } }
  }
  const ab = await narDecode(await decrypt(await r.arrayBuffer()));
  const l = ab.getChannelData(0), rr = ab.numberOfChannels > 1 ? ab.getChannelData(1) : l;
  let a = 0, b = l.length - 1;                      // a decoder may leave a little silence at either end: cut it
  while (a < b && Math.abs(l[a]) < 1e-4 && Math.abs(rr[a]) < 1e-4) a++;
  while (b > a && Math.abs(l[b]) < 1e-4 && Math.abs(rr[b]) < 1e-4) b--;
  const X = NR, len = b - a + 1 - X; if (len < NR * 5) throw new Error('The background could not be read.');
  const L = new Float32Array(len), R = new Float32Array(len); let sq = 0;
  for (let i = 0; i < len; i++) {                   // the start is blended from the end, so the loop has no seam
    let x = l[a + i], y = rr[a + i];
    if (i < X) { const w = i / X; x = x * w + l[a + len + i] * (1 - w); y = y * w + rr[a + len + i] * (1 - w); }
    L[i] = x; R[i] = y; sq += x * x + y * y;
  }
  NAR.bed = { L, R, len, rms: Math.sqrt(sq / (2 * len)) || 1e-6 }; NAR.bedN = n;
  return NAR.bed;
}
function wavHeader(frames, ch) {
  const b = new ArrayBuffer(44), d = new DataView(b), bytes = frames * ch * 2;
  const str = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); d.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, ch, true);
  d.setUint32(24, NR, true); d.setUint32(28, NR * ch * 2, true); d.setUint16(32, ch * 2, true); d.setUint16(34, 16, true); str(36, 'data'); d.setUint32(40, bytes, true);
  return b;
}
/* blobs: the voice, one sound per part. Returns { blob, dur, marks: [{ i, t }] }. */
async function narMix(blobs, parts, bedN, lvl, prog) {
  const bed = bedN ? await narBed(bedN) : null;
  const est = blobs.reduce((s, b) => s + b.size, 0) / 16000;           // seconds, at 128 kbit/s
  const ch = bed && est < 17 * 60 ? 2 : 1;                             // long entries in one channel: half the memory
  const intro = Math.round((bed ? 3.2 : 0.25) * NR), gap = Math.round(0.5 * NR), tail = Math.round((bed ? 5 : 0.4) * NR), fadeIn = 2.5 * NR;
  const chunks = [], marks = []; let pos = 0, g = 0;
  const emit = (voice, frames, fadeOut) => {
    const out = new Int16Array(frames * ch);
    for (let i = 0; i < frames; i++) {
      let x = voice ? voice[i] : 0, y = x;
      if (bed) {
        const n = pos + i, k = n % bed.len; let w = g * (n < fadeIn ? n / fadeIn : 1); if (fadeOut) w *= 1 - i / frames;
        if (ch === 2) { x += bed.L[k] * w; y += bed.R[k] * w; } else x += (bed.L[k] + bed.R[k]) * 0.5 * w;
      }
      if (ch === 2) {
        out[2 * i] = x > 1 ? 32767 : x < -1 ? -32767 : x * 32767; out[2 * i + 1] = y > 1 ? 32767 : y < -1 ? -32767 : y * 32767;
      } else out[i] = x > 1 ? 32767 : x < -1 ? -32767 : x * 32767;
    }
    chunks.push(out); pos += frames;
  };
  for (let p = 0; p < blobs.length; p++) {
    prog(p, blobs.length);
    const ab = await narDecode(await blobs[p].arrayBuffer());
    let v = ab.getChannelData(0);
    if (ab.numberOfChannels > 1) { const v2 = ab.getChannelData(1), m = new Float32Array(v.length); for (let i = 0; i < v.length; i++) m[i] = (v[i] + v2[i]) * 0.5; v = m; }
    if (p === 0) {
      if (bed) {                                     // the background is set against the loudness of the voice itself
        let sq = 0, n = 0; for (let i = 0; i < v.length; i += 3) { const x = v[i]; if (x > 0.01 || x < -0.01) { sq += x * x; n++; } }
        const vr = n ? Math.sqrt(sq / n) : 0.1; g = vr * Math.pow(10, (lvl === 'p' ? -14 : -20) / 20) / bed.rms;
      }
      emit(null, intro);
    } else emit(null, gap);
    const t0 = pos / NR, secs = v.length / NR, total = parts[p].n || 1; let acc = 0;
    for (const it of parts[p].items) { marks.push({ i: it.i, t: t0 + secs * acc / total }); acc += it.t.length + 2; }
    emit(v, v.length);
    await new Promise(res => setTimeout(res));       // let the screen breathe between parts
  }
  emit(null, tail, true);
  return { blob: new Blob([wavHeader(pos, ch)].concat(chunks), { type: 'audio/wav' }), dur: pos / NR, marks };
}

/* ---------- the player ---------- */
const mmss = t => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
function narSilent() {
  if (!NAR.silent) NAR.silent = URL.createObjectURL(new Blob([wavHeader(NR, 1), new Int16Array(NR)], { type: 'audio/wav' }));
  return NAR.silent;
}
function narEl() {
  if (NAR.el) return NAR.el;
  const a = NAR.el = new Audio(); a.preload = 'auto';
  a.addEventListener('timeupdate', narTick);
  a.addEventListener('play', narPaint); a.addEventListener('pause', () => { narKeep(true); narPaint(); });
  a.addEventListener('ended', () => { if (NAR.state !== 'on') return; delete S.npos[NAR.id]; save(); narClose(); toast('The end of the entry.'); });
  a.addEventListener('error', () => { if (NAR.state === 'on') { NAR.state = 'idle'; narBar('The sound could not be played.', true); } });
  return a;
}
function narBar(status, err) {
  const bar = $('#nbar'); bar.hidden = false;
  const e = byId[NAR.id], a = NAR.el, on = NAR.state === 'on';
  $('#nb-title').textContent = e ? spokenHead(e.h) : '';
  const st = $('#nb-status'); st.textContent = status != null ? status : (on ? mmss(a.currentTime) + ' / ' + mmss(NAR.dur) : ''); st.className = err ? 'err' : '';
  $('#nb-play').textContent = on && !a.paused ? '❚❚' : '▶'; $('#nb-play').disabled = !on;
  $('#nb-back').disabled = $('#nb-fwd').disabled = !on;
  const sl = $('#nb-seek'); sl.hidden = !on; if (on) { sl.max = Math.floor(NAR.dur); if (!NAR.drag) sl.value = Math.floor(a.currentTime); }
}
const narPaint = () => { if (NAR.state === 'on') narBar(); };
function narKeep(force) {
  if (NAR.state !== 'on' || !NAR.id) return; const now = Date.now(); if (!force && now - NAR.lastSave < 5000) return; NAR.lastSave = now;
  S.npos[NAR.id] = Math.floor(NAR.el.currentTime); const ks = Object.keys(S.npos); if (ks.length > 80) delete S.npos[ks[0]]; save();
}
function narTick() {
  if (NAR.state !== 'on') return; const a = NAR.el, t = a.currentTime;
  narBar(); narKeep(false);
  const st = history.state;
  if (!st || st.v !== 'entry' || st.id !== NAR.id || st.pg) return;
  let m = null; for (const x of NAR.marks) { if (x.t <= t + 0.05) m = x; else break; }
  const el = m && m.i >= 0 ? $(`article.entry [data-i="${m.i}"]`, VIEW) : null;
  if (el && el.classList.contains('speaking')) return;
  $$('.speaking', VIEW).forEach(p => p.classList.remove('speaking'));
  if (el) { el.classList.add('speaking'); if (!document.hidden && Date.now() - NAR.touched > 6000) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}
VIEW.addEventListener('touchstart', () => { NAR.touched = Date.now(); }, { passive: true });
VIEW.addEventListener('wheel', () => { NAR.touched = Date.now(); }, { passive: true });
function narClose() {
  NAR.seq++; narWake(false); narKeep(true); NAR.state = 'idle';
  const a = NAR.el; if (a) { try { a.pause(); a.loop = false; a.removeAttribute('src'); a.load(); } catch (e) { /* gone */ } }
  if (NAR.url) { URL.revokeObjectURL(NAR.url); NAR.url = null; }
  NAR.id = null; NAR.marks = []; NAR.mixKey = ''; $('#nbar').hidden = true;
  $$('.speaking', VIEW).forEach(p => p.classList.remove('speaking'));
  if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = 'none'; } catch (e) { /* not offered */ } }
}
function narSeek(t) { const a = NAR.el; if (NAR.state !== 'on') return; a.currentTime = Math.max(0, Math.min(NAR.dur - 0.2, t)); narBar(); }
function narToggle() { const a = NAR.el; if (NAR.state !== 'on') return; if (a.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); } else a.pause(); }
function narMedia(e) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: spokenHead(e.h), artist: (B.meta.short || document.title) });
    const set = (k, f) => { try { navigator.mediaSession.setActionHandler(k, f); } catch (err) { /* not offered */ } };
    set('play', () => narToggle()); set('pause', () => narToggle());
    set('seekbackward', d => narSeek(NAR.el.currentTime - (d.seekOffset || 15))); set('seekforward', d => narSeek(NAR.el.currentTime + (d.seekOffset || 15)));
    set('seekto', d => narSeek(d.seekTime)); set('previoustrack', null); set('nexttrack', null);
  } catch (err) { /* not offered */ }
}
/* Runs from the tap on "Narrate" or "Play". */
async function narStart(e) {
  const seq = ++NAR.seq, a = narEl();
  if (typeof stopSpeak === 'function') stopSpeak();
  if (NAR.url) { URL.revokeObjectURL(NAR.url); NAR.url = null; }
  NAR.state = 'prep'; NAR.id = e.id; NAR.marks = [];
  // inside the tap: a second of silence, looped, opens the phone's sound for this player and keeps the app awake while the voice is fetched
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (err) { /* not offered */ }
  a.loop = true; a.src = narSilent(); a.playbackRate = 1; { const p = a.play(); if (p && p.catch) p.catch(() => {}); }
  narMedia(e); narBar('Getting ready…');
  let ticker = null;
  try {
    const plan = await narPlan(e), parts = plan.parts, blobs = new Array(parts.length);
    if (seq !== NAR.seq) return;
    if (!plan.all) {
      narWake(true);
      const total = parts.reduce((n, p) => n + p.text.length, 0) / 15;          // seconds of speech to expect: about 15 characters a second
      const show = () => {
        if (seq !== NAR.seq) return;
        const got = parts.reduce((n, p, k) => n + (plan.have[k] && !NAR.got[narKeyOf(e, p)] ? p.text.length / 15 : (NAR.got[narKeyOf(e, p)] || 0) / 16000), 0);
        narBar('The narrator is reading · ' + mmss(Math.min(got, total)) + ' of about ' + mmss(total) + ' here. Keep the app open.');
      };
      show(); ticker = setInterval(show, 700);
    }
    let next = 0;                                    // two requests at a time: what the smallest plan of the service allows
    const worker = async () => { while (next < parts.length) { const k = next++; blobs[k] = await narGetPart(e, plan, k); if (seq !== NAR.seq) return; } };
    await Promise.all(parts.length > 1 ? [worker(), worker()] : [worker()]);
    clearInterval(ticker); ticker = null;
    if (seq !== NAR.seq) return;
    narBar(S.nbed ? 'Laying the background under the voice…' : 'Preparing the sound…');
    const mix = await narMix(blobs, parts, S.nbed, S.nlvl, () => {});
    if (seq !== NAR.seq) return;
    NAR.url = URL.createObjectURL(mix.blob); NAR.dur = mix.dur; NAR.marks = mix.marks; NAR.state = 'on'; NAR.mixKey = S.nbed + S.nlvl;
    const at = S.npos[e.id] && S.npos[e.id] < mix.dur - 8 ? S.npos[e.id] : 0;
    a.pause(); a.loop = false; a.src = NAR.url; a.playbackRate = S.nrate || 1;
    const begin = () => { a.playbackRate = S.nrate || 1; if (at) { try { a.currentTime = at; } catch (err) { /* not yet */ } } };
    a.addEventListener('loadedmetadata', begin, { once: true });
    narWake(false);
    try { await a.play(); } catch (err) { narBar('Ready. Press play.'); }
    narBar();
  } catch (err) {
    clearInterval(ticker);
    if (seq !== NAR.seq) return;
    narWake(false);
    try { a.pause(); a.loop = false; } catch (e2) { /* gone */ }
    NAR.state = 'idle'; narBar(err && err.message ? err.message : 'The narration failed.', true);
  }
}
/* a changed background or level: the same voice, mixed again, at the same place */
function narRemix() { if (NAR.state === 'on' && NAR.id && NAR.mixKey !== S.nbed + S.nlvl) { narKeep(true); narStart(byId[NAR.id]); } }

$('#nb-play').onclick = narToggle;
$('#nb-back').onclick = () => narSeek(NAR.el.currentTime - 15);
$('#nb-fwd').onclick = () => narSeek(NAR.el.currentTime + 15);
$('#nb-close').onclick = narClose;
$('#nb-text').onclick = () => { if (NAR.id && !((history.state || {}).v === 'entry' && history.state.id === NAR.id)) openEntry(NAR.id); };
(() => { const sl = $('#nb-seek'); sl.addEventListener('input', () => { NAR.drag = true; $('#nb-status').textContent = mmss(+sl.value) + ' / ' + mmss(NAR.dur); }); sl.addEventListener('change', () => { NAR.drag = false; narSeek(+sl.value); }); })();
document.addEventListener('visibilitychange', () => { if (document.hidden) narKeep(true); else if (NAR.state === 'prep') narWake(true); });

/* ---------- the narrator's settings (a card in Settings) ---------- */
function narSettingsHTML() {
  const seg = (cur, items, act) => `<div class="seg" style="padding-bottom:6px">${items.map(([id, name]) => `<button class="${id === cur ? 'on' : ''}" data-act="${act}" data-id="${id}">${esc(name)}</button>`).join('')}</div>`;
  return `<div class="card" id="narcard"><h3>The narrator (a recorded voice)</h3>
    <div class="small">An entry is read by a voice from ElevenLabs, with a quiet background laid under it, and then kept on this phone. That needs a connection the first time and an ElevenLabs API key of your own. The key is kept on this phone only and is sent to no one but ElevenLabs. Each entry is paid for once, by its length.</div>
    <label class="lab">ElevenLabs API key</label><input class="field" id="nk" type="password" autocomplete="off" placeholder="${S.elKey ? 'A key is stored. Paste a new one to replace it.' : 'sk_…'}">
    <div class="row-btns"><button class="btn ghost" id="nks">Store</button>${S.elKey ? '<button class="btn ghost" id="nkd">Remove the key</button>' : ''}</div>
    ${S.elKey ? `<p class="small muted" id="nacct">Asking the voice service…</p>
    <label class="lab">Voice</label><select class="field" id="nvoice"><option value="${esc(S.nvoice || '')}">${esc(S.nvname || '…')}</option></select>
    <div class="row-btns"><button class="btn ghost" id="nsample">Hear a sample of this voice</button></div>
    <label class="lab">Model</label><select class="field" id="nmodel"><option value="${esc(S.nmodel)}">${esc(narModel().name)}</option></select>` : ''}
    <label class="lab">Background</label>${seg(S.nbed, NBEDS, 'nbed')}${seg(S.nlvl, [['q', 'Quiet'], ['p', 'More present']], 'nlvl')}
    <label class="lab">Speed of the narrator</label><input type="range" id="nrate" min="0.8" max="1.3" step="0.05" value="${S.nrate}">
    <p class="small muted" id="nkept"></p><div class="row-btns"><button class="btn ghost" id="nwipe" hidden>Remove the narrations from this phone</button></div></div>`;
}
function narSettingsWire() {
  const again = () => rep({ v: 'settings', tab: 'mine', top: VIEW.scrollTop });
  $('#nks').onclick = () => { const v = $('#nk').value.trim(); if (!v) return toast('Paste the key first.'); S.elKey = v; save(); toast('Key stored on this phone.'); again(); };
  const kd = $('#nkd'); if (kd) kd.onclick = () => { delete S.elKey; save(); toast('Key removed.'); again(); };
  $('#nrate').oninput = ev => { S.nrate = +ev.target.value; save(); if (NAR.state === 'on') NAR.el.playbackRate = S.nrate; };
  const kept = async () => {
    try {
      const c = await caches.open(VCACHE), ks = await c.keys(); let bytes = 0;
      for (const k of ks) { const r = await c.match(k); if (r) bytes += (await r.blob()).size; }
      const ids = new Set(ks.map(k => new URL(k.url).pathname.split('/v/')[1].split('/')[0]));
      const el = $('#nkept'); if (!el) return;
      el.textContent = ids.size ? ids.size + (ids.size === 1 ? ' entry is' : ' entries are') + ' narrated and kept on this phone (' + (bytes / 1048576).toFixed(1) + ' MB).' : 'No entry is narrated yet.';
      $('#nwipe').hidden = !ids.size;
    } catch (e) { /* no cache here */ }
  };
  kept();
  $('#nwipe').onclick = async () => {
    const box = sheet(`<h3>Remove the narrations?</h3><p class="small">They were paid for. Removed, an entry has to be narrated, and paid for, again.</p><div class="row-btns"><button class="btn" id="nwy">Remove them</button><button class="btn ghost" id="nwn">Keep them</button></div>`);
    $('#nwn', box).onclick = closeSheet;
    $('#nwy', box).onclick = async () => { closeSheet(); narClose(); try { await caches.delete(VCACHE); } catch (e) { /* none */ } toast('Removed.'); kept(); };
  };
  if (!S.elKey) return;
  let voices = [];
  narLoadLists().then(async out => {
    const acct = $('#nacct'); if (!acct) return;
    if (out.err) { acct.textContent = out.err.status === 401 ? 'The key was not accepted: ' + out.err.message : out.err.message; acct.className = 'small err'; return; }
    voices = out.voices;
    const vs = $('#nvoice'), ms = $('#nmodel');
    const desc = v => [v.lab.accent, v.lab.gender, v.lab.age, v.lab.descriptive || v.lab.description, v.lab.use_case].filter(Boolean).join(', ');
    vs.innerHTML = voices.map(v => `<option value="${esc(v.id)}"${v.id === S.nvoice ? ' selected' : ''}>${esc(v.name)}${desc(v) ? ' (' + esc(desc(v)) + ')' : ''}</option>`).join('') || '<option value="">No voice in this account</option>';
    if (S.nmodels.length) ms.innerHTML = S.nmodels.map(m => `<option value="${esc(m.id)}"${m.id === S.nmodel ? ' selected' : ''}>${esc(m.name)}</option>`).join('');
    acct.textContent = voices.length + ' voices in your account.';
    try {
      const u = await (await elFetch('/v1/user/subscription')).json();
      if (u && u.character_limit != null && $('#nacct')) $('#nacct').textContent = voices.length + ' voices in your account. Plan: ' + (u.tier || '?') + '; ' + Number(u.character_count || 0).toLocaleString('en') + ' of ' + Number(u.character_limit).toLocaleString('en') + ' characters used in this period.';
    } catch (e) { /* the key may not be allowed to read the account: no matter */ }
  });
  $('#nvoice').onchange = ev => { const v = voices.find(x => x.id === ev.target.value); if (v) { S.nvoice = v.id; S.nvname = v.name; save(); } };
  $('#nmodel').onchange = ev => { S.nmodel = ev.target.value; save(); };
  let smp = null;
  $('#nsample').onclick = () => {
    const v = voices.find(x => x.id === S.nvoice); if (!v || !v.pre) return toast('This voice has no sample.');
    if (smp) { try { smp.pause(); } catch (e) { /* gone */ } }
    if (NAR.state === 'on' && !NAR.el.paused) NAR.el.pause();
    smp = new Audio(v.pre); const p = smp.play(); if (p && p.catch) p.catch(() => toast('The sample could not be played.'));
  };
}
ACTS.nbed = t => { S.nbed = +t.dataset.id; save(); rep({ v: 'settings', tab: 'mine', top: VIEW.scrollTop }); narRemix(); };
ACTS.nlvl = t => { S.nlvl = t.dataset.id; save(); rep({ v: 'settings', tab: 'mine', top: VIEW.scrollTop }); narRemix(); };
