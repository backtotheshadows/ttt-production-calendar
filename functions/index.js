// Two-way sync between The Board (Firestore) and the studio's Airtable base.
// Airtable owns projects; the Board can edit status, colour, notes, hours and B dates.
// Each linked project has a state doc sync/{airtableRecordId} holding the values both sides
// agreed on last time ("base"). A side that differs from base has changed; Airtable wins ties.
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {onDocumentWritten} = require('firebase-functions/v2/firestore');
const {onRequest} = require('firebase-functions/v2/https');
const {defineSecret} = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
admin.initializeApp();
const db = admin.firestore();
const TOKEN = defineSecret('AIRTABLE_TOKEN');
const C = require('./config');
const TZ = 'America/New_York';

// ---------- Airtable ----------
async function at(path, opt = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://api.airtable.com/v0/' + path, {
      ...opt, headers: {Authorization: 'Bearer ' + TOKEN.value().trim(), 'Content-Type': 'application/json'}});
    if (r.status === 429 && i < 4) { await new Promise(s => setTimeout(s, 1500 * (i + 1))); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Airtable ${r.status} ${path.split('?')[0]}: ${JSON.stringify(j.error || j)}`);
    return j;
  }
}
async function listAll(table, formula, fields) {
  const out = []; let offset;
  do {
    const q = new URLSearchParams({returnFieldsByFieldId: 'true', pageSize: '100'});
    if (formula) q.set('filterByFormula', formula);
    for (const f of fields) q.append('fields[]', f);
    if (offset) q.set('offset', offset);
    const j = await at(`${C.base}/${table}?${q}`);
    out.push(...j.records); offset = j.offset;
  } while (offset);
  return out;
}
let schemaCache = null;
async function schema() {
  if (schemaCache && Date.now() - schemaCache.t < 10 * 60e3) return schemaCache;
  const j = await at(`meta/bases/${C.base}/tables`);
  const byId = {};
  for (const t of j.tables) for (const f of t.fields) byId[f.id] = f;
  return (schemaCache = {t: Date.now(), byId, name: id => byId[id].name, choices: id => byId[id].options.choices});
}
const write = (table, method, records) => records.length ? chunked(records, 10, part =>
  at(`${C.base}/${table}`, {method, body: JSON.stringify({records: part})})) : [];
const del = (table, ids) => ids.length ? chunked(ids, 10, part =>
  at(`${C.base}/${table}?${part.map(i => 'records[]=' + i).join('&')}`, {method: 'DELETE'})) : [];
async function chunked(list, n, fn) { const out = []; for (let i = 0; i < list.length; i += n) out.push(await fn(list.slice(i, i + n))); return out; }

// ---------- conversions ----------
const FAM = ['blue', 'cyan', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'gray'];
const SUF = ['Light2', 'Light1', 'Bright', 'Dark1'];
const colToHex = c => { const m = /^([a-z]+)(Light2|Light1|Bright|Dark1)$/.exec(c || ''); return m ? C.palette[FAM.indexOf(m[1]) * 4 + SUF.indexOf(m[2])] : null; };
const hexToCol = h => { const i = C.palette.indexOf((h || '').toLowerCase()); return i < 0 ? null : FAM[i >> 2] + SUF[i & 3]; };
const ST_IN = {'Upcoming': 'upcoming', '_Live': 'live', 'At Client': 'client', 'Delivered': 'delivered'};
const ST_OUT = Object.fromEntries(Object.entries(ST_IN).map(([a, b]) => [b, a]));
const boardStatus = s => ['done', 'archive', 'canceled'].includes(s) ? 'delivered' : (s || 'upcoming');
const KIND_IN = {Start: 'sd', Milestone: 'ms', Deadline: 'dl'}, KIND_OUT = {sd: 'Start', ms: 'Milestone', dl: 'Deadline'};
const AT_IN = {'Midday': 'mid', 'End of day': 'eod'}, AT_OUT = {mid: 'Midday', eod: 'End of day'};
function nyParts(dt) {
  const p = new Intl.DateTimeFormat('en-US', {timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'}).formatToParts(dt);
  const g = t => +p.find(x => x.type === t).value;
  return {y: g('year'), mo: g('month'), d: g('day'), h: g('hour'), mi: g('minute'), s: g('second')};
}
function etIso(day, hh) {
  const guess = new Date(`${day}T${String(hh).padStart(2, '0')}:00:00Z`), p = nyParts(guess);
  const off = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - guess.getTime();
  return new Date(guess.getTime() - off).toISOString();
}
function etDay(iso) { const p = nyParts(new Date(iso)); return {d: `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`, h: p.h}; }
const clean = s => (s || '').replace(/\s+/g, ' ').trim();
const key = s => clean(s).toLowerCase();

// The fields both sides share, as plain values.
function fromAirtable(rec, dates, S) {
  const f = rec.fields, v = {
    name: clean(f[C.f.name]), ini: clean([].concat(f[C.f.ini] || [])[0]),
    status: ST_IN[f[C.f.status]] || null, col: colToHex(((S.choices(C.f.color).find(x => x.name === f[C.f.color])) || {}).color) };
  if (C.f.notes) v.note = (f[C.f.notes] || '').trim();
  if (C.f.hours) v.hrs = f[C.f.hours] == null ? null : +f[C.f.hours];
  // The Board holds one start and one deadline: extra ones show as milestones.
  const ds = dates.map(r => {
    const g = r.fields; if (!g[C.f.dDate]) return null; const t = etDay(g[C.f.dDate]);
    return {rec: r.id, k: KIND_IN[g[C.f.dKind]] || 'ms', d: t.d, at: AT_IN[g[C.f.dTime]] || (t.h < 14 ? 'mid' : 'eod'), l: clean(g[C.f.dLabel]), n: clean(g[C.f.dNote])};
  }).filter(Boolean).sort((a, b) => (a.d + a.at).localeCompare(b.d + b.at));
  const sd = ds.find(x => x.k === 'sd'), dl = [...ds].reverse().find(x => x.k === 'dl'), seen = new Set();
  v.dates = ds.map(x => {
    const k = x === sd ? 'sd' : x === dl ? 'dl' : 'ms';
    if (k === 'ms') { if (seen.has(x.d)) return {...x, k, hidden: true}; seen.add(x.d); }
    return {...x, k};
  });
  return v;
}
function fromBoard(p) {
  const v = {status: boardStatus(p.status), col: (p.col || '').toLowerCase(), hrs: (p.c || []).length * 4 || null, note: (p.note || '').trim()};
  const ds = [];
  if (p.sd) ds.push({rec: p.sdRec || null, k: 'sd', d: p.sd, at: p.sdAt || 'mid', l: clean(p.sdLabel), n: clean(p.sdNote)});
  for (const d of p.ms || []) ds.push({rec: (p.msRec || {})[d] || null, k: 'ms', d, at: (p.msAt || {})[d] || 'eod', l: clean((p.msLabel || {})[d]), n: clean((p.msNote || {})[d])});
  if (p.dl) ds.push({rec: p.dlRec || null, k: 'dl', d: p.dl, at: p.dlAt || 'eod', l: clean(p.dlLabel), n: clean(p.dlNote)});
  v.dates = ds;
  return v;
}
const SCALARS = () => ['status', 'col', ...(C.f.notes ? ['note'] : []), ...(C.f.hours ? ['hrs'] : [])];
const sameDate = (a, b) => a && b && a.k === b.k && a.d === b.d && a.at === b.at && a.l === b.l && a.n === b.n;

// Writes a merged view back onto a Board project doc.
function applyToBoard(p, v) {
  p.name = v.name; p.ini = v.ini; p.status = v.status; if (v.col) p.col = v.col;
  if ('note' in v) { if (v.note) p.note = v.note; else delete p.note; }
  if ('hrs' in v && v.hrs != null) {
    const want = Math.max(0, Math.ceil(v.hrs / 4)); p.c = p.c || [];
    while (p.c.length < want) p.c.push({at: null, done: false});
    while (p.c.length > want) { let j = p.c.findIndex(c => !c.at && !c.done); if (j < 0) j = p.c.findIndex(c => !c.done); if (j < 0) j = p.c.length - 1; p.c.splice(j, 1); }
  }
  for (const k of ['sd', 'sdAt', 'sdNote', 'sdLabel', 'sdRec', 'dl', 'dlAt', 'dlNote', 'dlLabel', 'dlRec']) delete p[k];
  p.ms = []; p.msAt = {}; p.msNote = {}; p.msLabel = {}; p.msRec = {};
  for (const x of v.dates) {
    if (x.hidden) continue;
    if (x.k === 'ms') { p.ms.push(x.d); p.msAt[x.d] = x.at; if (x.n) p.msNote[x.d] = x.n; if (x.l) p.msLabel[x.d] = x.l; if (x.rec) p.msRec[x.d] = x.rec; }
    else { p[x.k] = x.d; p[x.k + 'At'] = x.at; if (x.n) p[x.k + 'Note'] = x.n; if (x.l) p[x.k + 'Label'] = x.l; if (x.rec) p[x.k + 'Rec'] = x.rec; }
  }
  p.ms.sort();
  p.at = p.at || null;
  return p;
}

// ---------- reconcile one project ----------
async function reconcile(rec, dates, opt) {
  const S = await schema();
  const stRef = db.doc('sync/' + rec.id), st0 = (await stRef.get()).data(), st = st0 && st0.base ? st0 : null;
  const a = fromAirtable(rec, dates, S);
  let docId = st && st.doc, snap = docId ? await db.doc('projects/' + docId).get() : null;
  if (!snap || !snap.exists) { docId = opt.byName && opt.byName[key(a.name)] || rec.id; snap = await db.doc('projects/' + docId).get(); }
  const p = snap.exists ? snap.data() : {c: [], est0: 0};
  if (snap.exists && opt.fresh && st && Date.now() - snap.updateTime.toMillis() < 90e3) { await stRef.set({lock: 0}, {merge: true}); return {r: 'skipped', doc: docId}; }
  const b = snap.exists ? fromBoard(p) : null, o = st && st.base;
  const v = {name: a.name, ini: a.ini, dates: []}, pushRec = {}, creates = [], updates = [], deletes = [];

  for (const f of SCALARS()) {
    let val;
    if (!o) val = (a[f] == null || a[f] === '') && b && b[f] != null ? b[f] : a[f];      // first link: Airtable wins unless empty
    else if (a[f] !== o[f]) val = a[f];                                                  // changed in Airtable
    else if (b && b[f] !== o[f]) val = b[f];                                             // changed on the Board
    else val = a[f];
    if (f === 'status' && !val) val = b ? b.status : 'upcoming';
    v[f] = val;
    if (val !== a[f] && (val != null || f === 'hrs' || f === 'note')) pushRec[f] = val;
  }

  // Dates: matched by Airtable record id.
  const aBy = new Map(a.dates.map(x => [x.rec, x])), oBy = new Map(((o && o.dates) || []).map(x => [x.rec, x]));
  const bBy = new Map(((b && b.dates) || []).filter(x => x.rec).map(x => [x.rec, x]));
  const firstLink = !o, boardWins = firstLink && C.firstLinkDates === 'board' && b && b.dates.length;
  if (boardWins) {
    for (const x of a.dates) if (!x.hidden && !b.dates.some(y => y.rec === x.rec)) deletes.push(x.rec);
    for (const y of b.dates) { if (y.rec && aBy.has(y.rec)) { v.dates.push(y); if (!sameDate(y, aBy.get(y.rec))) updates.push(y); } else creates.push({...y, rec: null}); }
  } else {
    for (const x of a.dates) {
      const ob = oBy.get(x.rec), bb = bBy.get(x.rec);
      if (x.hidden) { v.dates.push(x); continue; }
      if (!ob || !sameDate(x, ob)) { v.dates.push(x); continue; }                          // new or changed in Airtable
      if (b && !bb) { deletes.push(x.rec); continue; }                                      // removed on the Board
      if (bb && !sameDate(bb, ob)) { v.dates.push(bb); updates.push(bb); continue; }       // changed on the Board
      v.dates.push(x);
    }
    if (b && !firstLink) for (const y of b.dates) if (!y.rec) creates.push(y);              // added on the Board
    if (b && firstLink && C.firstLinkDates === 'merge') for (const y of b.dates) {
      // First link: keep every Airtable date and add the Board's dates that Airtable doesn't have.
      if (a.dates.some(x => x.d === y.d && (x.k === y.k || y.k === 'ms'))) continue;
      const ax = y.k !== 'ms' && a.dates.find(x => x.k === y.k && !x.hidden);
      if (ax) {
        if (C.firstLinkEnds === 'board') {                                                  // Board's start/deadline update Airtable's row
          const nb = {...y, l: y.l || ax.l, n: y.n || ax.n, rec: ax.rec}; updates.push(nb); v.dates = v.dates.map(x => x.rec === ax.rec ? nb : x);
        } else opt.conflicts && opt.conflicts.push(`${a.name}: Board ${KIND_OUT[y.k].toLowerCase()} ${y.d} replaced by Airtable's`);
        continue;
      }
      creates.push({...y, rec: null});
    }
  }

  // Push Board changes to Airtable.
  if (Object.keys(pushRec).length) {
    const fields = {};
    if (pushRec.status) fields[C.f.status] = ST_OUT[pushRec.status];
    if (pushRec.col) { const c = hexToCol(pushRec.col), ch = c && S.choices(C.f.color).find(x => x.color === c); if (ch) fields[C.f.color] = ch.name; }
    if ('note' in pushRec) fields[C.f.notes] = pushRec.note;
    if ('hrs' in pushRec) fields[C.f.hours] = pushRec.hrs == null ? null : pushRec.hrs;
    if (Object.keys(fields).length) await write(C.t.proj, 'PATCH', [{id: rec.id, fields}]);
  }
  const labelName = l => { if (!l) return null; const ch = S.choices(C.f.dLabel).find(x => key(x.name) === key(l)); return ch ? ch.name : null; };
  const dateFields = y => ({[C.f.dKind]: KIND_OUT[y.k], [C.f.dDate]: etIso(y.d, y.at === 'mid' ? 12 : 17), [C.f.dTime]: AT_OUT[y.at],
    [C.f.dLabel]: labelName(y.l), [C.f.dNote]: y.n || ''});
  await write(C.t.dates, 'PATCH', updates.map(y => ({id: y.rec, fields: dateFields(y)})));
  // New Board dates come back from Airtable in the order they were sent.
  let i = 0;
  for (const part of await write(C.t.dates, 'POST', creates.map(y => ({fields: {...dateFields(y), [C.f.dBoard]: 'B', [C.f.dProj]: [rec.id], [C.f.dBoardId]: docId}}))))
    for (const r of part.records) v.dates.push({...creates[i++], rec: r.id});
  await del(C.t.dates, deletes);

  const base = {name: v.name, ini: v.ini, dates: v.dates};
  for (const f of SCALARS()) base[f] = v[f];
  // Apply onto the doc as it is now, so circle moves made meanwhile are kept.
  const ref = db.doc('projects/' + docId);
  const changed = await db.runTransaction(async t => {
    const fresh = await t.get(ref), cur = fresh.exists ? fresh.data() : {c: [], est0: 0};
    const np = applyToBoard(JSON.parse(JSON.stringify(cur)), v); np.at = rec.id; delete np.gone;
    if (!np.est0) np.est0 = (np.c || []).length;
    const ch = !fresh.exists || JSON.stringify(np) !== JSON.stringify(cur);
    if (ch) t.set(ref, np);
    t.set(stRef, {doc: docId, base, t: Date.now(), lock: 0});
    return ch;
  });
  return {r: changed ? 'updated' : 'same', doc: docId};
}

// One reconcile at a time per project.
async function locked(id, fn, tries = 1) {
  const ref = db.doc('sync/' + id);
  for (let n = 0; n < tries; n++) {
    const ok = await db.runTransaction(async t => {
      const d = await t.get(ref), l = (d.exists && d.data().lock) || 0;
      if (l > Date.now()) return false;
      t.set(ref, {lock: Date.now() + 120e3}, {merge: true}); return true;
    });
    if (ok) { try { return await fn(); } catch (e) { await ref.set({lock: 0}, {merge: true}); throw e; } }
    await new Promise(s => setTimeout(s, 5000));
  }
  return {r: 'busy'};
}

// ---------- entry points ----------
async function boardRecords(S, recIds) {
  const st = S.name(C.f.status), board = S.name(C.f.dBoard), proj = S.name(C.f.dProj);
  let live = Object.keys(ST_IN).map(s => `{${st}}='${s}'`).join(',');
  const pf = [C.f.name, C.f.ini, C.f.status, C.f.color, C.f.notes, C.f.hours].filter(Boolean);
  const df = [C.f.dKind, C.f.dDate, C.f.dTime, C.f.dLabel, C.f.dNote, C.f.dProj];
  const pn = C.f.prod && S.name(C.f.prod), hide = (C.hideProduction || []).map(n => `{${pn}}='${n.replace(/'/g, "\\'")}'`);
  if (pn && hide.length) live = `AND(NOT(OR(${hide.join(',')})),OR(${live}))`;
  const live0 = C.testPrefix ? `AND(LEFT({${S.name(C.f.name)}},${C.testPrefix.length})='${C.testPrefix}',OR(${live}))` : `OR(${live})`;
  const projects = await listAll(C.t.proj, recIds ? `AND(OR(${recIds.map(r => `RECORD_ID()='${r}'`).join(',')}),OR(${live}))` : live0, pf);
  const dates = await listAll(C.t.dates, `AND(OR({${board}}='B',{${board}}='AB'),{${proj}}!='')`, df);
  const byProj = {};
  for (const d of dates) for (const pid of d.fields[C.f.dProj] || []) (byProj[pid] = byProj[pid] || []).push(d);
  return {projects, byProj};
}

async function syncAll() {
  const S = await schema();
  let {projects, byProj} = await boardRecords(S);
  const docs = await db.collection('projects').get(), states = await db.collection('sync').get();
  const linked = new Set(states.docs.map(d => d.data().doc));
  const byName = {};
  for (const d of docs.docs) if (!linked.has(d.id) && !d.data().at) byName[key(d.data().name)] = d.id;
  // Old delivered jobs stay off the Board: a Delivered project shows only if it has B dates
  // or was already on the Board before the link.
  const stDoc = Object.fromEntries(states.docs.map(d => [d.id, d.data().doc]));
  const delivered = ST_OUT.delivered;
  const keep = r => r.fields[C.f.status] !== delivered || (byProj[r.id] || []).length ||
    (stDoc[r.id] && stDoc[r.id] !== r.id) || byName[key(r.fields[C.f.name])];
  // Undo the 0 hours an earlier version wrote onto those old jobs.
  if (C.f.hours) await write(C.t.proj, 'PATCH', projects.filter(r => !keep(r) && r.fields[C.f.hours] === 0).map(r => ({id: r.id, fields: {[C.f.hours]: null}})));
  projects = projects.filter(keep);
  const seen = new Set(), done = new Set(), errors = [], conflicts = [];
  for (const rec of projects) {
    seen.add(rec.id);
    try { const x = await locked(rec.id, () => reconcile(rec, byProj[rec.id] || [], {byName, fresh: true, conflicts})); if (x.doc) done.add(x.doc); }
    catch (e) { logger.error('reconcile', rec.id, e.message); errors.push(clean(rec.fields[C.f.name]) + ': ' + e.message); }
  }
  // Projects that left the Board's statuses in Airtable: hide them, keep their circles.
  for (const s of states.docs) if (s.data().doc && !seen.has(s.id)) {
    const ref = db.doc('projects/' + s.data().doc), d = await ref.get();
    if (d.exists && !d.data().gone) await ref.update({gone: true});
  }
  // Board projects with no Airtable match (not linked and not hidden).
  const unmatched = docs.docs.filter(d => !d.data().at && !done.has(d.id)).map(d => d.data().name);
  if (conflicts.length) await db.doc('sync/_conflicts').set({t: Date.now(), list: admin.firestore.FieldValue.arrayUnion(...conflicts)}, {merge: true});
  await db.doc('sync/_report').set({t: Date.now(), projects: projects.length, unmatched, errors});
  return {projects: projects.length, unmatched, errors, conflicts};
}

exports.pullAirtable = onSchedule({schedule: C.schedule, timeZone: TZ, secrets: [TOKEN], timeoutSeconds: 300}, async () => {
  logger.info('sync', await syncAll());
});

// A Board edit: push it to Airtable straight away (only when a shared field changed).
exports.pushBoard = onDocumentWritten({document: 'projects/{id}', secrets: [TOKEN]}, async ev => {
  const after = ev.data.after.exists ? ev.data.after.data() : null;
  if (!after || !after.at || after.gone) return;
  const st = (await db.doc('sync/' + after.at).get()).data();
  if (!st || !st.base) return;
  const b = fromBoard(after), o = st.base;
  const same = SCALARS().every(f => b[f] === o[f]) && b.dates.length === o.dates.filter(x => !x.hidden).length &&
    b.dates.every(y => y.rec && sameDate(y, o.dates.find(x => x.rec === y.rec)));
  if (same) return;
  const S = await schema();
  const {projects, byProj} = await boardRecords(S, [after.at]);
  if (!projects.length) return;
  logger.info('push', after.at, await locked(after.at, () => reconcile(projects[0], byProj[after.at] || [], {}), 8));
});

// Manual run, for the first link and for testing: GET with ?key=<SYNC_KEY>.
exports.syncNow = onRequest({secrets: [TOKEN]}, async (req, res) => {
  if (!C.syncKey || req.query.key !== C.syncKey) { res.status(403).send('no'); return; }
  try { res.json(await syncAll()); } catch (e) { res.status(500).send(e.message); }
});

// Airtable automations ping this when a Board field changes there, so the Board updates
// right away instead of at the next 3-minute check. POST {"rec": ["rec…"]} with project ids.
// No key (the repo is public): it only re-reads Airtable for already-linked projects, so the
// worst a stranger can do is spend API calls, which the hourly cap below limits. New projects,
// renames and deleted dates are still picked up by the 3-minute check.
exports.pingAirtable = onRequest({secrets: [TOKEN], cors: false}, async (req, res) => {
  const ids = [...new Set([].concat((req.body && req.body.rec) || req.query.rec || []))]
    .filter(x => typeof x === 'string' && /^rec[A-Za-z0-9]{1,20}$/.test(x)).slice(0, 5);
  if (!ids.length) { res.status(400).send('no record'); return; }
  const capRef = db.doc('sync/_ping'), hour = Math.floor(Date.now() / 36e5);
  const ok = await db.runTransaction(async t => {
    const d = (await t.get(capRef)).data() || {}, n = d.hour === hour ? d.n || 0 : 0;
    if (n >= (C.pingPerHour || 400)) return false;
    t.set(capRef, {hour, n: n + 1}); return true;
  });
  if (!ok) { res.status(429).send('busy'); return; }
  const linked = [];
  for (const id of ids) { const s = (await db.doc('sync/' + id).get()).data(); if (s && s.doc && s.base) linked.push([id, s.doc]); }
  if (!linked.length) { res.json({r: 'not linked'}); return; }
  try {
    const S = await schema();
    const {projects, byProj} = await boardRecords(S, linked.map(x => x[0]));
    const out = {};
    for (const [id, doc] of linked) {
      const rec = projects.find(r => r.id === id);
      if (!rec) {   // left the Board's statuses: hide it, keep its circles
        const ref = db.doc('projects/' + doc), d = await ref.get();
        if (d.exists && !d.data().gone) await ref.update({gone: true});
        out[id] = 'hidden'; continue;
      }
      out[id] = (await locked(id, () => reconcile(rec, byProj[id] || [], {}), 4)).r;
    }
    logger.info('ping', out); res.json(out);
  } catch (e) { logger.error('ping', e.message); res.status(500).send(e.message); }
});
