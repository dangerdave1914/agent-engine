/**
 * Runs the Apps Script files in Node against a fake Mariana Tek and a fake
 * spreadsheet. No real member data, no network.
 *
 *   node engine/agents/retention/test/harness.js            run the checks
 *   node engine/agents/retention/test/harness.js --json out  also save the report
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = path.join(__dirname, '..', 'apps-script');
const TODAY = '2026-12-07';   // a Monday
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ------------------------------------------------ fake Mariana Tek data */
const FIRST = ['Marcus', 'Tasha', 'Devon', 'Kayla', 'Andre', 'Brianna', 'Luis', 'Jasmine', 'Trey', 'Monique',
  'Caleb', 'Ashley', 'Darius', 'Lauren', 'Isaiah', 'Erin', 'Jordan', 'Nia', 'Cole', 'Renee'];
const LAST = ['Bell', 'Hughes', 'Reed', 'Price', 'Ward', 'Fields', 'Moss', 'Grant', 'Hale', 'Burke'];
const users = {};
for (let i = 1; i <= 40; i++) users[i] = {
  first_name: FIRST[i % 20], last_name: LAST[i % 10], email: `member${i}@example.com`,
  phone_number: i % 9 === 0 ? '' : `(205) 555-${String(1000 + i).slice(-4)}`,
};
const CLASSES = [['6:00 AM', 'The Gauntlet 45'], ['12:00 PM', 'Muay Thai'], ['5:30 PM', 'Kickboxing'],
  ['6:30 PM', 'Jiu-Jitsu'], ['7:30 PM', 'Muay Thai']];
const sessions = [];
let sid = 1000;
for (let d = add(TODAY, -60); d <= add(TODAY, 7); d = add(d, 1)) {
  CLASSES.forEach(([t, n]) => {
    const [hm, ap] = t.split(' '); let [h, m] = hm.split(':').map(Number);
    if (ap === 'PM' && h !== 12) h += 12;
    sessions.push({ id: String(sid++), date: d, start: `${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-06:00`, name: n });
  });
  sessions.push({ id: String(sid++), date: d, start: `${d}T14:00:00-06:00`, name: 'Private Lesson - Coach D' });
}
// Who attends what. Patterns by member id.
const plan = uid => {
  if (uid <= 12) return { from: -60, to: 0, every: 3 };          // active regulars
  if (uid <= 20) return { from: -60, to: -(16 + uid), every: 4 }; // regulars who stopped 17-36 days ago
  if (uid <= 24) return { from: -50, to: -30, every: 10 };        // light, stopped
  if (uid <= 28) return { from: -(uid - 24), to: 0, every: 2 };   // new: first class in the last week
  if (uid === 29) return { from: -2, to: 0, every: 1, lifetime: 80 }; // came back after a long break
  if (uid === 30) return { from: -40, to: -20, every: 5, rebooked: true }; // stopped, but booked again
  return null;                                                   // 31-40: not in the window at all
};
const reservations = [];
let rid = 1;
for (let uid = 1; uid <= 40; uid++) {
  const p = plan(uid); if (!p) continue;
  for (let k = p.from; k <= p.to; k += p.every) {
    const s = sessions.find(x => x.date === add(TODAY, k) && x.name !== 'Private Lesson - Coach D' && (Number(x.id) + uid) % 5 === 0)
      || sessions.find(x => x.date === add(TODAY, k) && !/Private/.test(x.name));
    reservations.push({ id: String(rid++), uid, sid: s.id, status: 'check in' });
  }
  if (p.rebooked) {
    const s = sessions.find(x => x.date === add(TODAY, 3) && x.name === 'Kickboxing');
    reservations.push({ id: String(rid++), uid, sid: s.id, status: 'active' });
  }
  if (uid === 15) reservations.push({ id: String(rid++), uid, sid: sessions.find(x => x.date === add(TODAY, -2)).id, status: 'no show' });
}
const lifetimeExtra = { 29: 80, 1: 120 };

/* ----------------------------------------------- fake UrlFetchApp */
let calls = 0;
function page(list, q) {
  const size = Number(q.page_size || 100), n = Number(q.page || 1);
  return { data: list.slice((n - 1) * size, n * size),
    meta: { pagination: { page: n, pages: Math.max(1, Math.ceil(list.length / size)), count: list.length } } };
}
function respond(url) {
  calls++;
  const u = new URL(url), q = Object.fromEntries(u.searchParams), p = u.pathname.replace(/^\/api/, '');
  if (p === '/class_sessions') {
    const list = sessions.filter(s => s.date >= q.min_date && s.date <= q.max_date).map(s => ({
      type: 'class_sessions', id: s.id, attributes: { start_datetime: s.start, class_type_display: s.name, is_cancelled: false } }));
    return page(list, q);
  }
  if (p === '/reservations') {
    const pick = reservations.filter(r => q.class_session ? r.sid === q.class_session : String(r.uid) === q.user);
    const body = page(pick.map(r => ({ type: 'reservations', id: r.id, attributes: { status: r.status },
      relationships: { user: { data: { type: 'users', id: String(r.uid) } },
                       class_session: { data: { type: 'class_sessions', id: r.sid } } } })), q);
    if (q.user && lifetimeExtra[q.user]) {   // long history = more pages of checked-in rows
      const extra = Array.from({ length: lifetimeExtra[q.user] }, (_, i) => ({ type: 'reservations', id: 'h' + i,
        attributes: { status: 'check in' }, relationships: { user: { data: { type: 'users', id: q.user } } } }));
      return page(pick.map(r => ({ type: 'reservations', id: r.id, attributes: { status: r.status },
        relationships: { user: { data: { type: 'users', id: String(r.uid) } } } })).concat(extra), q);
    }
    if (q.include === 'user') body.included = [...new Set(pick.map(r => r.uid))].map(id => ({ type: 'users', id: String(id), attributes: users[id] }));
    return body;
  }
  return { status: 404 };
}
const res = body => ({ getResponseCode: () => body.status || 200, getContentText: () => JSON.stringify(body) });
const UrlFetchApp = {
  fetchAll: reqs => reqs.map(r => res(respond(r.url))),
};

/* ----------------------------------------------- fake spreadsheet */
class Sheet {
  constructor(name) { this.name = name; this.cells = []; this.hidden = false; }
  getLastRow() { return this.cells.length; }
  clear() { this.cells = []; return this; }
  getRange(r, c, nr = 1, nc = 1) {
    const sh = this;
    const rng = {
      setValues(v) { v.forEach((row, i) => { sh.cells[r - 1 + i] = sh.cells[r - 1 + i] || [];
        row.forEach((x, j) => { sh.cells[r - 1 + i][c - 1 + j] = x; }); }); return rng; },
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => ((sh.cells[r - 1 + i] || [])[c - 1 + j]) ?? '')); },
      setFontWeight() { return rng; },
    };
    return rng;
  }
  appendRow(row) { this.cells.push(row); }
  setFrozenRows() {} hideSheet() { this.hidden = true; }
}
const book = { sheets: {}, getSheetByName(n) { return this.sheets[n] || null; },
  insertSheet(n) { return (this.sheets[n] = new Sheet(n)); }, getUrl: () => 'https://docs.google.com/spreadsheets/d/FAKE', getId: () => 'FAKE' };
const props = { MT_API_KEY: 'test', MT_SUBDOMAIN: 'gauntletfitness', MT_LOCATION: '48717', SHEET_ID: 'FAKE',
  REPORT_TO: 'paul@example.com' };
const mail = [];
const ctx = {
  console, Intl, Date, JSON, Math, String, Number, Object, Array, RegExp, Error, encodeURIComponent,
  UrlFetchApp,
  Utilities: { sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
  SpreadsheetApp: { openById: () => book, getActiveSpreadsheet: () => book },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Session: { getActiveUser: () => ({ getEmail: () => 'david@example.com' }) },
  MailApp: { sendEmail: m => mail.push(m) },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/FAKE/exec' }) },
};
vm.createContext(ctx);
for (const f of ['Retention.gs', 'MarianaTek.gs', 'Report.gs']) vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
ctx.rtToday_ = () => TODAY;   // freeze the clock

/* ----------------------------------------------- run + check */
const out = ctx.runRetention();
const report = ctx.panelData();
const ids = l => l.map(x => Number(x.uid)).sort((a, b) => a - b);

assert.deepStrictEqual(ids(report.fresh), [25, 26, 27, 28], 'new = first class this week, returning member excluded');
assert.ok(!ids(report.fresh).includes(29), 'member back after a long break is not "new"');
const dropped = ids(report.dropped);
for (let u = 13; u <= 24; u++) assert.ok(dropped.includes(u), `member ${u} stopped coming and should be dropped off`);
assert.ok(dropped.includes(30), 'stopped member who rebooked still listed');
assert.ok(report.dropped.find(x => x.uid === '30').nextBooking, '...but flagged as booked');
for (let u = 1; u <= 12; u++) assert.ok(!dropped.includes(u), `active member ${u} is not dropped off`);
assert.ok(report.dropped.every(x => x.daysSince >= 15), 'everyone dropped has 15+ days since last class');
assert.ok(report.dropped[0].visitsInLookback >= report.dropped[report.dropped.length - 1].visitsInLookback, 'regulars first');
assert.ok(!JSON.stringify(report).includes('Private Lesson'), 'privates left out');
assert.strictEqual(report.dropped.find(x => x.uid === '18').phone, '', 'missing phone stays empty');
assert.strictEqual(mail.length, 1, 'summary emailed once');
assert.ok(mail[0].htmlBody.includes('Dropped off'), 'email has the dropped-off table');

// Contact log survives a rerun.
ctx.panelSetStatus('14', 'X', 'Left voicemail', 'try again Thursday');
ctx.runRetention();
const again = ctx.panelData();
assert.strictEqual(again.dropped.find(x => x.uid === '14').status, 'Left voicemail');
assert.strictEqual(again.dropped.find(x => x.uid === '14').note, 'try again Thursday');
assert.throws(() => ctx.panelSetStatus('14', 'X', 'Hacked', ''), /Unknown status/);

console.log(`ok: ${report.fresh.length} new, ${report.dropped.length} dropped off, ${calls} API calls, ` +
  `${book.sheets['Runs'].cells.length - 1} runs logged`);

const j = process.argv.indexOf('--json');
if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(again, null, 1));
