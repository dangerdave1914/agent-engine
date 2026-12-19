/**
 * Runs the diagnostic portal's Apps Script files in Node against a fake
 * spreadsheet, fake mail and fake properties. No network, no real data.
 *
 *   node engine/diagnostics/test/harness.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'apps-script');

/* ------------------------------------------------------------ fakes */
function fakeSheet() {
  const data = [];
  const sh = {
    data,
    getDataRange: () => ({ getValues: () => data.map(r => r.slice()) }),
    appendRow: row => data.push(row.slice()),
    deleteRow: n => data.splice(n - 1, 1),
    getRange: (r, c, nr, nc) => ({
      setValue: v => { while (data.length < r) data.push([]); data[r - 1][c - 1] = v; },
      setValues: vals => { vals.forEach((row, i) => { data[r - 1 + i] = row.slice(); }); return { setFontWeight: () => {} }; }
    }),
    setFrozenRows: () => {}
  };
  return sh;
}
const sheets = {};
const mail = [];
const props = {};
let uuid = 0;
const ctx = {
  console,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet())
  }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  Utilities: { getUuid: () => `0000${++uuid}-aaaa-bbbb-cccc-${String(uuid).padStart(12, '0')}` },
  LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
  MailApp: { sendEmail: (a, b, c) => mail.push(typeof a === 'object' ? a : { to: a, subject: b, body: c }) },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'david@example.com' }) },
  Logger: { log: () => {} },
  HtmlService: {}
};
vm.createContext(ctx);
['Logic.gs', 'Code.gs'].forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f }));

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('ok  ' + name); };

/* ------------------------------------------------------------ checklist files */
const clientsDir = path.join(ROOT, 'clients');
const files = fs.readdirSync(clientsDir).filter(f => f.endsWith('.json'));
files.forEach(f => check('checklist valid: ' + f, () => {
  const c = JSON.parse(fs.readFileSync(path.join(clientsDir, f), 'utf8'));
  const errs = ctx.validateChecklist(c);
  assert.strictEqual(errs.length, 0, errs.join('\n'));
  assert.strictEqual(c.client.slug + '.json', f, 'file name must match slug');
  const pub = JSON.stringify(ctx.publicView(c));
  assert(!pub.includes('internal') && !pub.includes('(205) 453-1679'), 'internal notes must not reach the client');
}));

/* ------------------------------------------------------------ validation */
check('validation catches bad checklists', () => {
  const errs = ctx.validateChecklist({ client: { slug: 'Bad Slug', name: '' }, stages: [
    { id: 'a', title: 'A', unlock: 'auto', sections: [{ questions: [{ id: 'q', type: 'choice', label: 'L' }] }] },
    { id: 'a', title: 'B', unlock: 'start', sections: [{ questions: [{ id: 'q', type: 'weird', label: '' }] }] }
  ] });
  ['slug', 'name', 'first stage', 'Duplicate stage', 'only the first', 'needs options', 'Duplicate question', 'unknown type', 'needs a label']
    .forEach(s => assert(errs.some(e => e.includes(s)), 'expected error about ' + s + '\n' + errs.join('\n')));
});

/* ------------------------------------------------------------ full flow */
const fuad = fs.readFileSync(path.join(clientsDir, 'fuad-shunnarah.json'), 'utf8');
ctx.setup();
const KEY = props.ADMIN_KEY;

check('setup creates tabs and admin key', () => {
  assert(KEY && KEY.length >= 20);
  assert.deepStrictEqual(sheets.clients.data[0], ctx.TABS.clients);
  assert.strictEqual(props.OWNER_EMAIL, 'david@example.com');
});

check('admin calls need the key', () => {
  assert.throws(() => ctx.adminList('wrong'), /Not authorized/);
  assert.throws(() => ctx.adminCreate('', fuad), /Not authorized/);
});

check('create client rejects bad JSON and duplicates', () => {
  assert.strictEqual(ctx.adminCreate(KEY, '{nope').ok, false);
  assert.strictEqual(ctx.adminCreate(KEY, fuad).ok, true);
  const dup = ctx.adminCreate(KEY, fuad);
  assert(!dup.ok && dup.errors.some(e => e.includes('already exists')));
});

const prof = ctx.adminProfile(KEY, 'fuad-shunnarah');
const token = prof.link.split('?c=')[1];

check('client sees stage 1 only, without internal notes', () => {
  const s = ctx.clientLoad(token);
  assert.strictEqual(s.stageId, 'pre');
  assert.strictEqual(s.status.deep, 'locked');
  assert(!JSON.stringify(s).includes('Wells Fargo'), 'internal notes leaked');
  assert.throws(() => ctx.clientLoad('bogus'), /isn't valid/);
});

check('save keeps a draft; submit enforces required', () => {
  const r1 = ctx.clientSave(token, 'pre', { invoicing_tool: 'QuickBooks', extra_field: 'x' }, false);
  assert(r1.saved);
  assert.strictEqual(ctx.clientLoad(token).answers.invoicing_tool, 'QuickBooks');
  assert(!ctx.clientLoad(token).answers.extra_field, 'unknown fields are dropped');
  const r2 = ctx.clientSave(token, 'pre', { invoicing_tool: 'QuickBooks' }, true);
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(JSON.stringify(r2.missing.slice().sort()), JSON.stringify(['inventory_tool', 'top_problem']));
});

check('submit stage 1: manual stage 2 stays locked, David is emailed', () => {
  mail.length = 0;
  const r = ctx.clientSave(token, 'pre', {
    invoicing_tool: 'QuickBooks', inventory_tool: 'Spreadsheet', lead_sources: ['Website estimate form', 'Referrals'],
    top_problem: 'Quotes take forever and I forget to follow up.'
  }, true);
  assert(r.submitted && !r.nextOpen);
  assert.strictEqual(ctx.clientLoad(token).stageId, null);
  assert.strictEqual(mail.length, 1);
  assert(mail[0].subject.includes('Before we meet'));
  assert.throws(() => ctx.clientSave(token, 'pre', {}, false), /already submitted/);
  assert.match(ctx.adminList(KEY)[0].status, /Waiting on you/);
});

check('release stage 2, client sees it, submit completes', () => {
  assert.throws(() => ctx.adminRelease(KEY, 'fuad-shunnarah', 'pre'), /not locked/);
  ctx.adminRelease(KEY, 'fuad-shunnarah', 'deep');
  assert.strictEqual(ctx.clientLoad(token).stageId, 'deep');
  const r = ctx.clientSave(token, 'deep', {
    quote_steps: 'Measure, then price in a spreadsheet.', stock_vs_order: 'Mostly special order.', success: 'Quotes out same day.'
  }, true);
  assert(r.submitted);
  assert.strictEqual(ctx.adminList(KEY)[0].status, 'Complete');
});

check('stage 1 answers survive stage 2 submit', () => {
  const p = ctx.adminProfile(KEY, 'fuad-shunnarah');
  assert.strictEqual(p.answers.invoicing_tool.value, 'QuickBooks');
  assert.strictEqual(p.answers.lead_sources.value, 'Website estimate form; Referrals');
  assert.strictEqual(p.answers.quote_steps.value, 'Measure, then price in a spreadsheet.');
});

check('notes and markdown export', () => {
  ctx.adminSaveNotes(KEY, 'fuad-shunnarah', 'Wants the quote app first.');
  const md = ctx.adminExport(KEY, 'fuad-shunnarah');
  assert(md.startsWith('# Diagnostic: Fuad (Shunnarah Flooring)'));
  assert(md.includes('Status: Complete'));
  assert(md.includes('QuickBooks') && md.includes('Wants the quote app first.') && md.includes('## Internal (David only)'));
});

check('email link requires an address', () => {
  assert.throws(() => ctx.adminEmailLink(KEY, 'fuad-shunnarah'), /No email on file/);
});

check('auto unlock opens the next stage', () => {
  const c = JSON.parse(fuad);
  c.client.slug = 'auto-test'; c.stages[1].unlock = 'auto';
  assert(ctx.adminCreate(KEY, JSON.stringify(c)).ok);
  const t = ctx.adminProfile(KEY, 'auto-test').link.split('?c=')[1];
  const r = ctx.clientSave(t, 'pre', { invoicing_tool: 'Paper', inventory_tool: 'Paper', top_problem: 'x' }, true);
  assert(r.nextOpen);
  assert.strictEqual(ctx.clientLoad(t).stageId, 'deep');
});

/* ------------------------------------------------------------ answer with your own AI */
check('AI prompt lists every question id with option hints', () => {
  const c = JSON.parse(fuad);
  const pr = ctx.buildAIPrompt(c.stages[0], 'Fuad', 'David Clark');
  c.stages[0].sections.forEach(sec => sec.questions.forEach(q => assert(pr.includes('- ' + q.id + ':'), q.id)));
  assert(pr.includes('pick one: QuickBooks | Square'));
  assert(pr.includes('```json'));
  assert(!pr.includes('Wells Fargo'), 'internal notes must not reach the prompt');
});

check('AI reply parses: fenced JSON, fuzzy options, yes/no, unknown keys', () => {
  const c = JSON.parse(fuad);
  const reply = 'Great, here you go!\n```json\n' + JSON.stringify({
    invoicing_tool: 'quickbooks online', inventory_tool: 'a spreadsheet', texting: 'yes, all the time',
    lead_sources: ['Website estimate form', 'referrals', 'Facebook'], top_problem: 'Quotes take too long.',
    team_size: '', not_a_question: 'x'
  }) + '\n```\nLet me know if you want changes.';
  const r = ctx.parseAIAnswers(c.stages[0], reply);
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.answers.invoicing_tool, 'QuickBooks');
  assert.strictEqual(r.answers.inventory_tool, 'Spreadsheet');
  assert.strictEqual(r.answers.texting, 'Yes');
  assert.strictEqual(r.answers.lead_sources, 'Website estimate form; Referrals; Facebook');
  assert(!('team_size' in r.answers));
  assert.strictEqual(r.unknown.join(), 'not_a_question');
  assert.strictEqual(r.filled, 5);
});

check('AI reply: bare JSON works, junk gives a friendly error', () => {
  const st = JSON.parse(fuad).stages[0];
  assert.strictEqual(ctx.parseAIAnswers(st, '{"top_problem":"x"}').answers.top_problem, 'x');
  assert(ctx.parseAIAnswers(st, 'sorry, I forgot').error);
  assert(ctx.parseAIAnswers(st, '```json\n{bad json}\n```').error);
});

check('clientParseAI works on the open stage only and saves nothing', () => {
  const c = JSON.parse(fuad); c.client.slug = 'ai-test';
  ctx.adminCreate(KEY, JSON.stringify(c));
  const t = ctx.adminProfile(KEY, 'ai-test').link.split('?c=')[1];
  const s = ctx.clientLoad(t);
  assert(s.aiPrompt.includes('invoicing_tool') && s.standingPrompt.includes('?c=' + t));
  const r = ctx.clientParseAI(t, '{"top_problem":"Follow-up"}');
  assert.strictEqual(r.answers.top_problem, 'Follow-up');
  assert(!ctx.clientLoad(t).answers.top_problem, 'parse must not save');
});

/* ------------------------------------------------------------ ongoing requests */
check('requests: saved, emailed, shown, exported, marked done', () => {
  mail.length = 0;
  assert.strictEqual(ctx.clientRequest(token, '   ', 'Soon').ok, false);
  assert(ctx.clientRequest(token, 'Can installers see their schedule on their phones?', 'Soon').ok);
  ctx.clientRequest(token, 'Second idea', 'made-up');
  assert.strictEqual(mail.length, 2);
  assert(mail[0].subject.includes('(Soon)'));
  const p = ctx.adminProfile(KEY, 'fuad-shunnarah');
  assert.strictEqual(p.requests.length, 2);
  assert.strictEqual(p.requests[0].urgency, 'Whenever', 'unknown urgency falls back');
  assert(ctx.adminExport(KEY, 'fuad-shunnarah').includes('installers see their schedule'));
  ctx.adminMarkRequest(KEY, 'fuad-shunnarah', p.requests[1].at, 'done');
  assert.strictEqual(ctx.adminProfile(KEY, 'fuad-shunnarah').requests[1].status, 'done');
  assert.strictEqual(ctx.clientLoad(token).stageId, null, 'requests work after the diagnostic is complete');
});

/* ------------------------------------------------------------ html scripts parse */
['Form.html', 'Admin.html'].forEach(f => check('script in ' + f + ' parses', () => {
  const html = fs.readFileSync(path.join(SRC, f), 'utf8');
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert(m, 'no script block');
  const js = m[1].replace(/<\?=\s*\w+\s*\?>/g, '"x"');
  new vm.Script(js, { filename: f });
  assert(!/innerHTML\s*=\s*[^'"]/.test(js.replace(/innerHTML = ''/g, '')), 'use textContent, not innerHTML, for data');
}));

console.log(`\n${passed} checks passed`);
