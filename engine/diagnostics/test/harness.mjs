/**
 * Runs the Worker in Node against a local SQLite database shaped like D1.
 * No network, no real client data.
 *
 *   node engine/diagnostics/test/harness.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as L from '../worker/src/logic.js';
import { handle } from '../worker/src/app.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = path.join(ROOT, 'worker');
const read = p => fs.readFileSync(path.join(W, p), 'utf8');
const pages = Object.fromEntries(['form', 'admin', 'login', 'home', 'styles', 'shim', 'logo'].map(n => [n, read(`src/pages/${n}.html`)]));

/* ------------------------------------------------------------ D1 on SQLite */
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
    _exec: () => db.prepare(sql).run(...args)
  });
  return {
    prepare: sql => stmt(sql),
    batch: async list => { db.exec('BEGIN'); try { list.forEach(s => s._exec()); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } return []; },
    raw: db
  };
}

const mail = [];
globalThis.fetch = async (url, init) => { mail.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
const env = { DB: fakeD1(), ADMIN_KEY: 'test-admin-key-123', OWNER_NAME: 'David Clark' };
const envMail = { ...env, RESEND_API_KEY: 're_test', MAIL_FROM: 'David <intake@example.com>', OWNER_EMAIL: 'david@example.com' };
const BASE = 'https://intake.example.workers.dev';

let cookie = '';
async function req(method, p, { body, form, e = env, auth = true } = {}) {
  const headers = {};
  if (auth && cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  if (form) { payload = new URLSearchParams(form); }
  return handle(new Request(BASE + p, { method, headers, body: payload }), e, pages);
}
const call = async (fn, args, opts = {}) => (await req('POST', '/api/' + fn, { body: { args }, ...opts })).json();
const ok = async (fn, args, opts) => { const j = await call(fn, args, opts); if (j.error) throw new Error(fn + ': ' + j.error); return j.result; };

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('ok  ' + name); };

/* ------------------------------------------------------------ checklist files */
const clientsDir = path.join(ROOT, 'clients');
for (const f of fs.readdirSync(clientsDir).filter(f => f.endsWith('.json'))) {
  await check('checklist valid: ' + f, () => {
    const c = JSON.parse(fs.readFileSync(path.join(clientsDir, f), 'utf8'));
    const errs = L.validateChecklist(c);
    assert.strictEqual(errs.length, 0, errs.join('\n'));
    assert.strictEqual(c.client.slug + '.json', f);
    const pub = JSON.stringify(L.publicView(c));
    assert(!pub.includes('internal') && !pub.includes('Wells Fargo'), 'internal notes must not reach the client');
  });
}
const fuad = fs.readFileSync(path.join(clientsDir, 'fuad-shunnarah.json'), 'utf8');

await check('validation catches bad checklists', () => {
  const errs = L.validateChecklist({ client: { slug: 'Bad Slug', name: '' }, stages: [
    { id: 'a', title: 'A', unlock: 'auto', sections: [{ questions: [{ id: 'q', type: 'choice', label: 'L' }] }] },
    { id: 'a', title: 'B', unlock: 'start', sections: [{ questions: [{ id: 'q', type: 'weird', label: '' }] }] }
  ] });
  ['slug', 'name', 'first stage', 'Duplicate stage', 'only the first', 'needs options', 'Duplicate question', 'unknown type', 'needs a label']
    .forEach(s => assert(errs.some(e => e.includes(s)), 'expected error about ' + s));
});

/* ------------------------------------------------------------ admin login */
await check('dashboard requires login; wrong key rejected; right key sets a secure cookie', async () => {
  const page = await (await req('GET', '/admin')).text();
  assert(page.includes('Admin key'));
  assert.strictEqual((await call('adminList', [''])).error, 'Please log in again.');
  const bad = await req('POST', '/admin/login', { form: { key: 'nope' } });
  assert.strictEqual(bad.status, 401);
  assert((await bad.text()).includes('That key isn&#39;t right.'));
  const good = await req('POST', '/admin/login', { form: { key: env.ADMIN_KEY } });
  assert.strictEqual(good.status, 303);
  const set = good.headers.get('set-cookie');
  assert(/HttpOnly/.test(set) && /Secure/.test(set) && /SameSite=Strict/.test(set));
  cookie = set.split(';')[0];
  assert((await (await req('GET', '/admin')).text()).includes('adminList'));
  const forged = await call('adminList', [''], { auth: false });
  assert(forged.error);
});

await check('changing ADMIN_KEY logs sessions out', async () => {
  const j = await call('adminList', [''], { e: { ...env, ADMIN_KEY: 'rotated-key-456' } });
  assert.strictEqual(j.error, 'Please log in again.');
});

/* ------------------------------------------------------------ create + client flow */
await check('create client rejects bad JSON and duplicates', async () => {
  assert.strictEqual((await ok('adminCreate', ['', '{nope'])).ok, false);
  assert.strictEqual((await ok('adminCreate', ['', fuad])).ok, true);
  const dup = await ok('adminCreate', ['', fuad]);
  assert(!dup.ok && dup.errors.some(e => e.includes('already exists')));
});

const prof = await ok('adminProfile', ['', 'fuad-shunnarah']);
const token = prof.link.split('/c/')[1];

await check('client link is a clean /c/<token> URL and the page has no internal notes', async () => {
  assert(prof.link.startsWith(BASE + '/c/') && /^[a-f0-9]{48}$/.test(token));
  const res = await req('GET', '/c/' + token, { auth: false });
  const page = await res.text();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('referrer-policy'), 'no-referrer');
  assert(page.includes(`var TOKEN = "${token}";`));
  assert(!page.includes('Wells Fargo'));
  const s = await ok('clientLoad', [token], { auth: false });
  assert.strictEqual(s.stageId, 'pre');
  assert(!JSON.stringify(s).includes('Wells Fargo'));
  assert((await call('clientLoad', ['bogus'], { auth: false })).error.includes('isn\'t valid'));
});

await check('save keeps a draft; submit enforces required', async () => {
  assert((await ok('clientSave', [token, 'pre', { invoicing_tool: 'QuickBooks', junk: 'x' }, false], { auth: false })).saved);
  const s = await ok('clientLoad', [token], { auth: false });
  assert.strictEqual(s.answers.invoicing_tool, 'QuickBooks');
  assert(!s.answers.junk);
  const r = await ok('clientSave', [token, 'pre', { invoicing_tool: 'QuickBooks' }, true], { auth: false });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(JSON.stringify([...r.missing].sort()), JSON.stringify(['inventory_tool', 'top_problem']));
});

await check('submit stage 1 with email on: owner notified, manual stage 2 stays locked', async () => {
  mail.length = 0;
  const r = await ok('clientSave', [token, 'pre', {
    invoicing_tool: 'QuickBooks', inventory_tool: 'Spreadsheet', lead_sources: ['Website estimate form', 'Referrals'],
    top_problem: 'Quotes take forever and I forget to follow up.'
  }, true], { auth: false, e: envMail });
  assert(r.submitted && !r.nextOpen);
  assert.strictEqual(mail.length, 1);
  assert.strictEqual(mail[0].body.to[0], 'david@example.com');
  assert(mail[0].body.subject.startsWith('Polysapio:') && mail[0].body.subject.includes('Before we meet'));
  assert.strictEqual((await ok('clientLoad', [token], { auth: false })).stageId, null);
  assert((await call('clientSave', [token, 'pre', {}, false], { auth: false })).error.includes('already submitted'));
  assert.match((await ok('adminList', ['']))[0].status, /Waiting on you/);
});

await check('alerts with only an API key: sent from Resend test address with a full transcript', async () => {
  const c = JSON.parse(fuad); c.client.slug = 'mail-test';
  await ok('adminCreate', ['', JSON.stringify(c)]);
  const t = (await ok('adminProfile', ['', 'mail-test'])).link.split('/c/')[1];
  const envKeyOnly = { ...env, RESEND_API_KEY: 're_test', OWNER_EMAIL: 'david@example.com' };
  mail.length = 0;
  await ok('clientSave', [t, 'pre', { invoicing_tool: 'Paper', inventory_tool: 'In my head', top_problem: 'Quotes <take> forever' }, true], { auth: false, e: envKeyOnly });
  assert.strictEqual(mail.length, 1);
  const m = mail[0].body;
  assert.strictEqual(m.from, 'Polysapio Intake <onboarding@resend.dev>');
  assert.deepStrictEqual([...m.to], ['david@example.com']);
  assert(m.text.includes('Q: What do you use to make invoices?\nA: Paper'));
  assert(m.text.includes('A: (no answer)'));
  assert(m.text.includes('/admin#mail-test'));
  assert(m.html.includes('Quotes &lt;take&gt; forever') && !m.html.includes('<take>'), 'answers are escaped in HTML');
  assert.strictEqual((await ok('adminProfile', ['', 'mail-test'], { e: envKeyOnly })).canEmail, false, 'client email needs a verified MAIL_FROM');
  await ok('adminDelete', ['', 'mail-test']);
});

await check('without email configured, nothing is sent and the email button is hidden', async () => {
  mail.length = 0;
  await ok('clientRequest', [token, 'test without mail', 'Soon'], { auth: false });
  assert.strictEqual(mail.length, 0);
  assert.strictEqual((await ok('adminProfile', ['', 'fuad-shunnarah'])).canEmail, false);
  assert((await call('adminEmailLink', ['', 'fuad-shunnarah'])).error.includes('verified domain'));
});

await check('release stage 2, client sees it, submit completes', async () => {
  assert((await call('adminRelease', ['', 'fuad-shunnarah', 'pre'])).error.includes('not locked'));
  await ok('adminRelease', ['', 'fuad-shunnarah', 'deep']);
  assert.strictEqual((await ok('clientLoad', [token], { auth: false })).stageId, 'deep');
  const r = await ok('clientSave', [token, 'deep', { quote_steps: 'Measure, then price in a spreadsheet.', stock_vs_order: 'Mostly special order.', success: 'Quotes out same day.' }, true], { auth: false });
  assert(r.submitted);
  assert.strictEqual((await ok('adminList', ['']))[0].status, 'Complete');
});

await check('stage 1 answers survive stage 2 submit', async () => {
  const p = await ok('adminProfile', ['', 'fuad-shunnarah']);
  assert.strictEqual(p.answers.invoicing_tool.value, 'QuickBooks');
  assert.strictEqual(p.answers.lead_sources.value, 'Website estimate form; Referrals');
  assert.strictEqual(p.answers.quote_steps.value, 'Measure, then price in a spreadsheet.');
});

/* ------------------------------------------------------------ AI + requests */
await check('AI prompt and reply parsing', async () => {
  const st = JSON.parse(fuad).stages[0];
  const pr = L.buildAIPrompt(st, 'Fuad', 'David Clark');
  st.sections.forEach(sec => sec.questions.forEach(q => assert(pr.includes('- ' + q.id + ':'))));
  const reply = 'Here you go!\n```json\n' + JSON.stringify({ invoicing_tool: 'quickbooks online', inventory_tool: 'a spreadsheet', texting: 'yes, all the time',
    lead_sources: ['Website estimate form', 'referrals', 'Facebook'], team_size: '', not_a_question: 'x' }) + '\n```';
  const r = L.parseAIAnswers(st, reply);
  assert.strictEqual(r.answers.invoicing_tool, 'QuickBooks');
  assert.strictEqual(r.answers.inventory_tool, 'Spreadsheet');
  assert.strictEqual(r.answers.texting, 'Yes');
  assert.strictEqual(r.answers.lead_sources, 'Website estimate form; Referrals; Facebook');
  assert.strictEqual(r.unknown.join(), 'not_a_question');
  assert(L.parseAIAnswers(st, 'sorry, I forgot').error);
});

await check('clientParseAI only touches the open stage and saves nothing', async () => {
  const c = JSON.parse(fuad); c.client.slug = 'ai-test';
  await ok('adminCreate', ['', JSON.stringify(c)]);
  const t = (await ok('adminProfile', ['', 'ai-test'])).link.split('/c/')[1];
  const s = await ok('clientLoad', [t], { auth: false });
  assert(s.aiPrompt.includes('invoicing_tool') && s.standingPrompt.includes('/c/' + t));
  assert.strictEqual((await ok('clientParseAI', [t, '{"top_problem":"Follow-up"}'], { auth: false })).answers.top_problem, 'Follow-up');
  assert(!(await ok('clientLoad', [t], { auth: false })).answers.top_problem);
});

await check('requests: saved, listed, exported, marked done; work after completion', async () => {
  assert.strictEqual((await ok('clientRequest', [token, '   ', 'Soon'], { auth: false })).ok, false);
  await ok('clientRequest', [token, 'Can installers see their schedule on their phones?', 'made-up'], { auth: false });
  const p = await ok('adminProfile', ['', 'fuad-shunnarah']);
  assert.strictEqual(p.requests.length, 2);
  assert.strictEqual(p.requests[0].urgency, 'Whenever');
  assert.strictEqual((await ok('adminList', [''])).find(c => c.slug === 'fuad-shunnarah').newRequests, 2);
  await ok('adminMarkRequest', ['', 'fuad-shunnarah', p.requests[0].id, 'done']);
  assert.strictEqual((await ok('adminProfile', ['', 'fuad-shunnarah'])).requests[0].status, 'done');
  assert((await call('adminMarkRequest', ['', 'ai-test', p.requests[0].id, 'done'])).error, 'cannot touch another client\'s request');
});

await check('notes and markdown export', async () => {
  await ok('adminSaveNotes', ['', 'fuad-shunnarah', 'Wants the quote app first.']);
  const md = await ok('adminExport', ['', 'fuad-shunnarah']);
  assert(md.startsWith('# Diagnostic: Fuad (Shunnarah Flooring)'));
  assert(md.includes('Status: Complete') && md.includes('QuickBooks') && md.includes('Wants the quote app first.'));
  assert(md.includes('## Requests from the client') && md.includes('installers see their schedule'));
});

await check('auto unlock opens the next stage', async () => {
  const c = JSON.parse(fuad); c.client.slug = 'auto-test'; c.stages[1].unlock = 'auto';
  await ok('adminCreate', ['', JSON.stringify(c)]);
  const t = (await ok('adminProfile', ['', 'auto-test'])).link.split('/c/')[1];
  const r = await ok('clientSave', [t, 'pre', { invoicing_tool: 'Paper', inventory_tool: 'Paper', top_problem: 'x' }, true], { auth: false });
  assert(r.nextOpen);
  assert.strictEqual((await ok('clientLoad', [t], { auth: false })).stageId, 'deep');
});

await check('delete removes a client and everything tied to it', async () => {
  await ok('adminDelete', ['', 'auto-test']);
  assert(!(await ok('adminList', [''])).some(c => c.slug === 'auto-test'));
  assert.strictEqual(env.DB.raw.prepare("SELECT COUNT(*) n FROM responses WHERE slug='auto-test'").get().n, 0);
});

await check('client calls cannot reach admin data; unknown calls rejected; HTML is escaped', async () => {
  assert((await call('adminExport', ['', 'fuad-shunnarah'], { auth: false })).error);
  assert.strictEqual((await req('POST', '/api/evil', { body: { args: [] } })).status, 404);
  const page = await (await req('GET', '/c/' + 'a'.repeat(40) + '</script>', { auth: false })).text();
  assert(!page.includes('</script>"'), 'token must not break out of the script');
});

/* ------------------------------------------------------------ public sign-up + quick add */
const signupReq = (fields, ip = '1.2.3.4', e = env) => handle(new Request(BASE + '/start', {
  method: 'POST', headers: { 'cf-connecting-ip': ip }, body: new URLSearchParams(fields) }), e, pages);

await check('home page is the public sign-up form', async () => {
  const page = await (await req('GET', '/', { auth: false })).text();
  assert(page.includes('action="/start"') && page.includes('name="website"') && page.includes('POLYS'));
});

await check('sign-up validates, then creates a client on the general questionnaire and sends them to it', async () => {
  const bad = await signupReq({ name: '', email: 'nope' });
  assert.strictEqual(bad.status, 400);
  const t = await bad.text();
  assert(t.includes('Please add your name.') && t.includes('look right'));
  const noContact = await (await signupReq({ name: 'Ana' })).text();
  assert(noContact.includes('email or phone'));

  mail.length = 0;
  const res = await signupReq({ name: 'Ana Ruiz', business: 'Ruiz Bakery', email: 'Ana@Example.com', phone: '205-555-0100', need: 'Orders get lost <b>' }, '9.9.9.9', envMail);
  assert.strictEqual(res.status, 303);
  const loc = res.headers.get('location');
  assert(/^\/c\/[a-f0-9]{48}$/.test(loc));
  const s = await ok('clientLoad', [loc.slice(3)], { auth: false });
  assert.strictEqual(s.stageId, 'pre');
  assert(s.view.stages[0].sections.some(sec => sec.questions.some(q => q.id === 'top_problem')));
  const p = await ok('adminProfile', ['', 'ana-ruiz-ruiz-bakery']);
  assert.strictEqual(p.source, 'self');
  assert.strictEqual(p.email, 'ana@example.com');
  assert.strictEqual(p.phone, '205-555-0100');
  assert.strictEqual(p.requests[0].request, 'Orders get lost <b>');
  assert(p.checklist.internal.notes.some(n => n.includes('Orders get lost')));
  assert.strictEqual(mail.length, 1);
  assert(mail[0].body.subject.startsWith('Polysapio: new sign-up, Ana Ruiz'));
  assert(mail[0].body.html.includes('Orders get lost &lt;b&gt;'));
  assert((await ok('adminList', [''])).find(c => c.slug === 'ana-ruiz-ruiz-bakery').source === 'self');
});

await check('same name twice gets a unique slug', async () => {
  const res = await signupReq({ name: 'Ana Ruiz', business: 'Ruiz Bakery', phone: '205' }, '9.9.9.8');
  assert.strictEqual(res.status, 303);
  await ok('adminProfile', ['', 'ana-ruiz-ruiz-bakery-2']);
});

await check('honeypot and rate limit stop bots', async () => {
  const before = (await ok('adminList', [''])).length;
  const hp = await signupReq({ name: 'Bot', email: 'b@b.co', website: 'http://spam' }, '7.7.7.7');
  assert.strictEqual(hp.status, 200);
  assert.strictEqual((await ok('adminList', [''])).length, before, 'honeypot creates nothing');
  for (let i = 0; i < 5; i++) assert.strictEqual((await signupReq({ name: 'Flood ' + i, email: `f${i}@x.co` }, '6.6.6.6')).status, 303);
  const blocked = await signupReq({ name: 'Flood 6', email: 'f6@x.co' }, '6.6.6.6');
  assert.strictEqual(blocked.status, 429);
  assert.strictEqual((await signupReq({ name: 'Other person', email: 'o@x.co' }, '5.5.5.5')).status, 303, 'other connections unaffected');
});

await check('dashboard quick add: no JSON, needs a name, starts on the general questionnaire', async () => {
  assert.strictEqual((await ok('adminCreateSimple', ['', { name: '  ' }])).ok, false);
  const r = await ok('adminCreateSimple', ['', { name: 'Paul', business: 'Gauntlet Fitness', phone: '205-555-0199', notes: 'Wants retention help' }]);
  assert(r.ok && r.slug === 'paul-gauntlet-fitness');
  const p = await ok('adminProfile', ['', r.slug]);
  assert.strictEqual(p.source, 'admin');
  assert.strictEqual(p.status.pre, 'open');
  assert(p.checklist.internal.notes[0].includes('Wants retention help'));
  assert.strictEqual(p.notes, 'Wants retention help');
});

await check('replace questions keeps answers and progress for matching stages', async () => {
  const t = (await ok('adminProfile', ['', 'paul-gauntlet-fitness'])).link.split('/c/')[1];
  await ok('clientSave', [t, 'pre', { what_you_do: 'Martial arts gym', top_problem: 'Retention' }, true], { auth: false });
  const tailored = JSON.parse(fuad);
  tailored.client = { slug: 'ignored-slug', name: 'Paul', business: 'Gauntlet Fitness' };
  assert.strictEqual((await ok('adminReplaceChecklist', ['', 'paul-gauntlet-fitness', '{bad'])).ok, false);
  assert((await ok('adminReplaceChecklist', ['', 'paul-gauntlet-fitness', JSON.stringify(tailored)])).ok);
  const p = await ok('adminProfile', ['', 'paul-gauntlet-fitness']);
  assert.strictEqual(p.client.slug, 'paul-gauntlet-fitness', 'slug cannot be changed by the paste');
  assert.strictEqual(p.status.pre, 'submitted');
  assert.strictEqual(p.status.deep, 'locked');
  assert.strictEqual(p.answers.top_problem.value, 'Retention');
  assert(p.checklist.stages[1].sections.some(sec => sec.id === 'estimates'));
});

await check('dashboard never passes a key slot itself (call() adds it)', () => {
  const bad = pages.admin.match(/call\('admin\w+',\s*\[''/g);
  assert(!bad, 'doubled key argument: ' + bad);
});

/* ------------------------------------------------------------ page scripts parse */
for (const n of ['form', 'admin', 'shim']) await check(`script in ${n}.html parses`, () => {
  const blocks = [...pages[n].matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert(blocks.length);
  blocks.forEach(js => new vm.Script(js.replace(/\{\{JS:\w+\}\}/g, '"x"'), { filename: n }));
});

console.log(`\n${passed} checks passed`);
