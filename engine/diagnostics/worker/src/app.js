/**
 * Client intake portal on Cloudflare Workers + D1.
 *
 *   /c/<token>   the client's questionnaire (public, token = the client's private link)
 *   /admin       David's dashboard (login with ADMIN_KEY)
 *   /api/<fn>    JSON calls from those pages
 *
 * Env: DB (D1 binding), ADMIN_KEY (secret), OWNER_NAME (optional),
 *      OWNER_EMAIL + RESEND_API_KEY + MAIL_FROM (optional: email notifications)
 */
import {
  validateChecklist, initialStatus, currentStage, missingRequired, afterSubmit, release,
  cleanAnswers, publicView, overallStatus, toMarkdown, buildAIPrompt, parseAIAnswers, buildStandingPrompt
} from './logic.js';
import { TEMPLATES, checklistFromTemplate, slugify } from './templates.js';

const COOKIE = 'intake_admin';
const URGENCY = ['Whenever', 'Soon', 'Urgent'];

export async function handle(request, env, pages) {
  try {
    return await route(request, env, pages);
  } catch (err) {
    if (err instanceof UserError) return json({ error: err.message }, 400);
    console.error(err);
    return json({ error: 'Something went wrong on our side. Please try again.' }, 500);
  }
}

async function route(request, env, pages) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'GET') {
    const m = path.match(/^\/c\/([A-Za-z0-9]{20,64})$/);
    if (m || url.searchParams.get('c')) {
      const token = m ? m[1] : url.searchParams.get('c');
      return html(fill(pages.form, { TOKEN: token, OWNER: ownerName(env) }, pages));
    }
    if (path === '/admin') {
      if (!(await isAdmin(request, env))) return html(fill(pages.login, { ERROR: '' }, pages));
      return html(fill(pages.admin, {}, pages));
    }
    if (path === '/admin/logout') return redirect('/admin', clearCookie());
    if (path === '/' || path === '/start') return html(signupPage(env, pages, {}, ''));
    return html('<p style="font-family:sans-serif">Not found.</p>', 404);
  }

  if (request.method === 'POST' && path === '/start') return signup(request, env, pages);

  if (request.method === 'POST' && path === '/admin/login') {
    const form = await request.formData();
    const key = String(form.get('key') || '');
    if (!env.ADMIN_KEY || !(await safeEqual(key, env.ADMIN_KEY)))
      return html(fill(pages.login, { ERROR: 'That key isn\'t right.' }, pages), 401);
    return redirect('/admin', setCookie(await sessionValue(env)));
  }

  const api = path.match(/^\/api\/([a-zA-Z]+)$/);
  if (request.method === 'POST' && api) {
    const len = Number(request.headers.get('content-length') || 0);
    if (len > 200000) throw new UserError('That\'s too much text in one go. Try a shorter answer.');
    const body = await request.json().catch(() => ({}));
    const args = Array.isArray(body.args) ? body.args : [];
    const fn = api[1];
    if (CLIENT_API[fn]) return json({ result: await CLIENT_API[fn](env, request, ...args) });
    if (ADMIN_API[fn]) {
      if (!(await isAdmin(request, env))) return json({ error: 'Please log in again.' }, 401);
      return json({ result: await ADMIN_API[fn](env, request, ...args.slice(1)) }); // first arg is a legacy key slot
    }
    return json({ error: 'Unknown call.' }, 404);
  }
  return html('<p style="font-family:sans-serif">Not found.</p>', 404);
}

/* ------------------------------------------------------------ client API */

const CLIENT_API = {
  async clientLoad(env, request, token) {
    const row = await clientByToken(env, token);
    const c = JSON.parse(row.checklist), status = JSON.parse(row.status);
    const stage = currentStage(c, status);
    const owner = ownerName(env);
    return {
      view: publicView(c), status,
      stageId: stage ? stage.id : null,
      answers: stage ? await answersFor(env, row.slug, stage.id) : {},
      owner,
      aiPrompt: stage ? buildAIPrompt(stage, c.client.name, owner) : '',
      standingPrompt: buildStandingPrompt(c.client.name, c.client.business, owner, clientLink(request, row.token))
    };
  },

  async clientSave(env, request, token, stageId, raw, submit) {
    const row = await clientByToken(env, token);
    const c = JSON.parse(row.checklist), status = JSON.parse(row.status);
    if (status[stageId] !== 'open') throw new UserError('This part is already submitted or not open yet.');
    const stage = c.stages.find(s => s.id === stageId);
    const answers = cleanAnswers(stage, raw || {});
    if (submit) {
      const missing = missingRequired(stage, answers);
      if (missing.length) return { ok: false, missing };
    }
    const now = iso();
    const stmts = [env.DB.prepare('DELETE FROM responses WHERE slug = ? AND stage = ?').bind(row.slug, stage.id)];
    for (const sec of stage.sections) for (const q of sec.questions) {
      if (answers[q.id] == null) continue;
      stmts.push(env.DB.prepare('INSERT INTO responses (slug, stage, question_id, question, answer, saved_at, submitted) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(row.slug, stage.id, q.id, q.label, answers[q.id], now, submit ? 1 : 0));
    }
    let next = status;
    if (submit) {
      next = afterSubmit(c, status, stageId);
      stmts.push(env.DB.prepare('UPDATE clients SET status = ?, updated = ? WHERE slug = ?').bind(JSON.stringify(next), now, row.slug));
    }
    stmts.push(logStmt(env, row.slug, submit ? 'submitted' : 'saved', stage.title));
    await env.DB.batch(stmts);
    if (!submit) return { ok: true, saved: true };
    const open = currentStage(c, next);
    const who = `${row.name}${row.business ? ' (' + row.business + ')' : ''}`;
    const nextLine = open ? `"${open.title}" is now open for them.` : 'Nothing else is open. Release the next part from your dashboard when you\'re ready.';
    const profile = new URL(request.url).origin + '/admin#' + row.slug;
    await notify(env, `Polysapio: ${row.name} submitted ${stage.title}`,
      `POLYSAPIO\n\n${who} finished "${stage.title}". ${nextLine}\n\n${transcriptText(stage, answers)}\n\nProfile: ${profile}`,
      emailHtml(`${who} finished “${stage.title}”`, nextLine, transcriptHtml(stage, answers), profile));
    return { ok: true, submitted: true, nextOpen: !!open };
  },

  async clientParseAI(env, request, token, text) {
    const row = await clientByToken(env, token);
    const stage = currentStage(JSON.parse(row.checklist), JSON.parse(row.status));
    if (!stage) throw new UserError('Nothing is open to fill in right now.');
    return parseAIAnswers(stage, String(text || '').slice(0, 60000));
  },

  async clientRequest(env, request, token, text, urgency) {
    const row = await clientByToken(env, token);
    text = String(text || '').trim().slice(0, 10000);
    if (!text) return { ok: false };
    urgency = URGENCY.includes(urgency) ? urgency : 'Whenever';
    await env.DB.batch([
      env.DB.prepare('INSERT INTO requests (slug, at, request, urgency, status) VALUES (?, ?, ?, ?, ?)').bind(row.slug, iso(), text, urgency, 'new'),
      logStmt(env, row.slug, 'request', urgency)
    ]);
    const profile = new URL(request.url).origin + '/admin#' + row.slug;
    await notify(env, `Polysapio: new request from ${row.name} (${urgency})`,
      `POLYSAPIO\n\n${row.name}${row.business ? ' (' + row.business + ')' : ''} sent a new request (${urgency}):\n\n${text}\n\nProfile: ${profile}`,
      emailHtml(`New request from ${row.name}`, `How soon: ${urgency}`, `<p style="white-space:pre-wrap;margin:0">${esc(text)}</p>`, profile));
    return { ok: true };
  }
};

/* ------------------------------------------------------------ admin API */

const ADMIN_API = {
  async adminList(env) {
    const { results } = await env.DB.prepare(
      `SELECT c.slug, c.name, c.business, c.checklist, c.status, c.updated, c.source,
              (SELECT COUNT(*) FROM requests r WHERE r.slug = c.slug AND r.status = 'new') AS new_requests
       FROM clients c ORDER BY c.updated DESC`).all();
    return results.map(r => ({
      slug: r.slug, name: r.name, business: r.business, updated: r.updated, newRequests: r.new_requests, source: r.source,
      status: overallStatus(JSON.parse(r.checklist), JSON.parse(r.status))
    }));
  },

  async adminCreate(env, request, text) {
    let c;
    try { c = JSON.parse(text); } catch (e) { return { ok: false, errors: ['That isn\'t valid JSON: ' + e.message] }; }
    const errors = validateChecklist(c);
    if (!errors.length && await env.DB.prepare('SELECT 1 FROM clients WHERE slug = ?').bind(c.client.slug).first())
      errors.push(`A client with slug "${c.client.slug}" already exists.`);
    if (errors.length) return { ok: false, errors };
    await insertClient(env, c, { phone: '', source: 'admin' });
    return { ok: true, slug: c.client.slug };
  },

  /** The plain form: no JSON. Starts the client on a template. */
  async adminCreateSimple(env, request, f) {
    f = cleanContact(f || {});
    const errors = contactErrors(f, false);
    if (errors.length) return { ok: false, errors };
    const slug = await uniqueSlug(env, slugify(f.name, f.business));
    const notes = f.notes ? ['Added by David: ' + f.notes] : [];
    const c = checklistFromTemplate(TEMPLATES[f.template] ? f.template : 'general', { slug, name: f.name, business: f.business, email: f.email }, notes);
    await insertClient(env, c, { phone: f.phone, source: 'admin', notes: f.notes });
    return { ok: true, slug };
  },

  /** Swap in new (e.g. tailored) questions. Answers and stage progress are kept where stage ids match. */
  async adminReplaceChecklist(env, request, slug, text) {
    const r = await clientBySlug(env, slug);
    let c;
    try { c = JSON.parse(text); } catch (e) { return { ok: false, errors: ['That isn\'t valid JSON: ' + e.message] }; }
    if (c && c.client) c.client.slug = slug;
    const errors = validateChecklist(c);
    if (errors.length) return { ok: false, errors };
    const old = JSON.parse(r.status);
    const status = {};
    c.stages.forEach((st, i) => { status[st.id] = old[st.id] || (i === 0 ? 'open' : 'locked'); });
    await env.DB.batch([
      env.DB.prepare('UPDATE clients SET checklist = ?, status = ?, name = ?, business = ?, email = ?, updated = ? WHERE slug = ?')
        .bind(JSON.stringify(c), JSON.stringify(status), c.client.name, c.client.business || '', c.client.email || r.email, iso(), slug),
      logStmt(env, slug, 'questions replaced', '')
    ]);
    return { ok: true };
  },

  async adminTemplates() {
    return Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label }));
  },

  async adminProfile(env, request, slug) {
    const r = await clientBySlug(env, slug);
    const c = JSON.parse(r.checklist), status = JSON.parse(r.status);
    const reqs = await env.DB.prepare('SELECT id, at, request, urgency, status FROM requests WHERE slug = ? ORDER BY id DESC').bind(slug).all();
    const log = await env.DB.prepare('SELECT at, event, detail FROM log WHERE slug = ? ORDER BY id DESC LIMIT 15').bind(slug).all();
    return {
      client: c.client, checklist: c, status, overall: overallStatus(c, status),
      answers: await allAnswers(env, slug), notes: r.notes, email: r.email, phone: r.phone || '', source: r.source || 'admin',
      canEmail: clientMailReady(env) && !!r.email,
      link: clientLink(request, r.token), requests: reqs.results, log: log.results
    };
  },

  async adminRelease(env, request, slug, stageId) {
    const r = await clientBySlug(env, slug);
    const c = JSON.parse(r.checklist);
    let next;
    try { next = release(c, JSON.parse(r.status), stageId); } catch (e) { throw new UserError(e.message); }
    await env.DB.batch([
      env.DB.prepare('UPDATE clients SET status = ?, updated = ? WHERE slug = ?').bind(JSON.stringify(next), iso(), slug),
      logStmt(env, slug, 'released', c.stages.find(s => s.id === stageId).title)
    ]);
    return true;
  },

  async adminSaveNotes(env, request, slug, notes) {
    await clientBySlug(env, slug);
    await env.DB.prepare('UPDATE clients SET notes = ?, updated = ? WHERE slug = ?').bind(String(notes || '').slice(0, 40000), iso(), slug).run();
    return true;
  },

  async adminEmailLink(env, request, slug) {
    const r = await clientBySlug(env, slug);
    if (!clientMailReady(env)) throw new UserError('Emailing clients needs a verified domain in Resend. Copy the link and text it instead.');
    if (!r.email) throw new UserError('No email on file for this client.');
    const stage = currentStage(JSON.parse(r.checklist), JSON.parse(r.status));
    if (!stage) throw new UserError('No stage is open right now.');
    const owner = ownerName(env);
    const sent = await sendMail(env, r.email, `Quick questions before we meet: ${stage.title}`,
      `Hi ${r.name},\n\nHere are a few questions so I can make the most of our time together. ` +
      `You can type or speak your answers, and save and come back anytime.\n\n${clientLink(request, r.token)}\n\nThanks,\n${owner}`);
    if (!sent) throw new UserError('The email didn\'t send. Copy the link and text it instead.');
    await env.DB.batch([logStmt(env, slug, 'emailed', stage.title)]);
    return true;
  },

  async adminExport(env, request, slug) {
    const r = await clientBySlug(env, slug);
    let md = toMarkdown(JSON.parse(r.checklist), JSON.parse(r.status), await allAnswers(env, slug), r.notes);
    const { results } = await env.DB.prepare('SELECT at, request, urgency, status FROM requests WHERE slug = ? ORDER BY id').bind(slug).all();
    if (results.length) md += '\n## Requests from the client\n\n' +
      results.map(q => `- ${q.at.slice(0, 10)} (${q.urgency}, ${q.status}): ${q.request.replace(/\n/g, ' ')}`).join('\n') + '\n';
    return md;
  },

  async adminMarkRequest(env, request, slug, id, status) {
    status = status === 'done' ? 'done' : 'new';
    const res = await env.DB.prepare('UPDATE requests SET status = ? WHERE slug = ? AND id = ?').bind(status, slug, Number(id)).run();
    if (!res.meta || !res.meta.changes) throw new UserError('Request not found.');
    return true;
  },

  async adminDelete(env, request, slug) {
    await clientBySlug(env, slug);
    await env.DB.batch(['responses', 'requests', 'log', 'clients'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE slug = ?`).bind(slug)));
    return true;
  }
};

/* ------------------------------------------------------------ sign-up */

const SIGNUPS_PER_HOUR = 5;

function signupPage(env, pages, v, error) {
  return fill(pages.home, {
    OWNER: ownerName(env), ERROR: error || '',
    NAME: v.name || '', BUSINESS: v.business || '', EMAIL: v.email || '', PHONE: v.phone || '', NEED: v.need || ''
  }, pages);
}

async function signup(request, env, pages) {
  const form = await request.formData();
  const v = cleanContact({
    name: form.get('name'), business: form.get('business'), email: form.get('email'),
    phone: form.get('phone'), need: form.get('need')
  });
  // Honeypot: real people never see or fill this field.
  if (String(form.get('website') || '').trim()) return html('<p style="font-family:sans-serif">Thanks!</p>');
  const errors = contactErrors(v, true);
  if (errors.length) return html(signupPage(env, pages, v, errors.join(' ')), 400);

  const who = await ipHash(request);
  const since = new Date(Date.now() - 3600e3).toISOString();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM log WHERE event = 'signup' AND detail = ? AND at > ?").bind(who, since).first();
  if (recent && recent.n >= SIGNUPS_PER_HOUR) return html(signupPage(env, pages, v, 'Too many sign-ups from this connection. Please try again in an hour.'), 429);

  const slug = await uniqueSlug(env, slugify(v.name, v.business));
  const notes = ['Signed up through the public page.', v.need ? 'What they want help with: ' + v.need : ''].filter(Boolean);
  const c = checklistFromTemplate('general', { slug, name: v.name, business: v.business, email: v.email }, notes);
  const token = await insertClient(env, c, { phone: v.phone, source: 'self', notes: v.need ? 'They wrote: ' + v.need : '' });
  const extra = [env.DB.prepare("INSERT INTO log (slug, at, event, detail) VALUES (?, ?, 'signup', ?)").bind(slug, iso(), who)];
  if (v.need) extra.push(env.DB.prepare('INSERT INTO requests (slug, at, request, urgency, status) VALUES (?, ?, ?, ?, ?)').bind(slug, iso(), v.need, 'Whenever', 'new'));
  await env.DB.batch(extra);

  const origin = new URL(request.url).origin;
  await notify(env, `Polysapio: new sign-up, ${v.name}${v.business ? ' (' + v.business + ')' : ''}`,
    `POLYSAPIO\n\nNew client sign-up\n\nName: ${v.name}\nBusiness: ${v.business || '-'}\nEmail: ${v.email || '-'}\nPhone: ${v.phone || '-'}\n\nWhat they want help with:\n${v.need || '-'}\n\nThey were taken straight to "Before we meet".\n\nProfile: ${origin}/admin#${slug}`,
    emailHtml(`New sign-up: ${v.name}`, v.business || 'New client', 
      `<p style="font:15px/1.6 Arial,sans-serif;color:#1F1229;margin:0 0 12px">${esc(v.email || '')}${v.email && v.phone ? '<br>' : ''}${esc(v.phone || '')}</p>` +
      (v.need ? `<div style="font:600 15px/1.4 Arial,sans-serif;color:#1F1229">What they want help with</div><p style="font:15px/1.5 Arial,sans-serif;white-space:pre-wrap;margin:4px 0 0">${esc(v.need)}</p>` : ''),
      `${origin}/admin#${slug}`));
  return redirect('/c/' + token);
}

function cleanContact(f) {
  const t = (x, n) => String(x == null ? '' : x).trim().slice(0, n);
  return { name: t(f.name, 80), business: t(f.business, 120), email: t(f.email, 160).toLowerCase(), phone: t(f.phone, 40),
           need: t(f.need, 4000), notes: t(f.notes, 4000), template: t(f.template, 40) };
}

function contactErrors(v, needContact) {
  const e = [];
  if (!v.name) e.push('Please add your name.');
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) e.push('That email doesn\'t look right.');
  if (needContact && !v.email && !v.phone) e.push('Please add an email or phone number so I can reach you.');
  return needContact ? e : e.map(x => x.replace('your name', 'a name'));
}

async function uniqueSlug(env, base) {
  for (let i = 1; i < 100; i++) {
    const s = i === 1 ? base : `${base}-${i}`;
    if (!(await env.DB.prepare('SELECT 1 FROM clients WHERE slug = ?').bind(s).first())) return s;
  }
  return base + '-' + newToken().slice(0, 6);
}

async function insertClient(env, c, { phone = '', source = 'admin', notes = '' } = {}) {
  const now = iso(), token = newToken();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO clients (slug, token, name, business, email, phone, source, repo, checklist, status, notes, created, updated)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(c.client.slug, token, c.client.name, c.client.business || '', c.client.email || '', phone, source, c.client.repo || '',
        JSON.stringify(c), JSON.stringify(initialStatus(c)), notes, now, now),
    logStmt(env, c.client.slug, 'created', source === 'self' ? 'signed up' : '')
  ]);
  return token;
}

async function ipHash(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('intake:' + ip));
  return Array.from(new Uint8Array(d).slice(0, 12), x => x.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------ helpers */

class UserError extends Error {}

async function clientByToken(env, token) {
  if (!token || !/^[A-Za-z0-9]{20,64}$/.test(String(token))) throw new UserError('This link isn\'t valid.');
  const row = await env.DB.prepare('SELECT * FROM clients WHERE token = ?').bind(String(token)).first();
  if (!row) throw new UserError('This link isn\'t valid.');
  return row;
}

async function clientBySlug(env, slug) {
  const row = await env.DB.prepare('SELECT * FROM clients WHERE slug = ?').bind(String(slug || '')).first();
  if (!row) throw new UserError(`No client "${slug}".`);
  return row;
}

async function answersFor(env, slug, stageId) {
  const { results } = await env.DB.prepare('SELECT question_id, answer FROM responses WHERE slug = ? AND stage = ?').bind(slug, stageId).all();
  return Object.fromEntries(results.map(r => [r.question_id, r.answer]));
}

async function allAnswers(env, slug) {
  const { results } = await env.DB.prepare('SELECT question_id, answer, saved_at FROM responses WHERE slug = ?').bind(slug).all();
  return Object.fromEntries(results.map(r => [r.question_id, { value: r.answer, at: r.saved_at }]));
}

function logStmt(env, slug, event, detail) {
  return env.DB.prepare('INSERT INTO log (slug, at, event, detail) VALUES (?, ?, ?, ?)').bind(slug, iso(), event, detail || '');
}

function clientLink(request, token) { return new URL(request.url).origin + '/c/' + token; }
function ownerName(env) { return env.OWNER_NAME || 'David Clark'; }
function iso() { return new Date().toISOString(); }

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

/* ---- admin session: cookie holds an HMAC of a fixed label, keyed by ADMIN_KEY.
   Changing ADMIN_KEY logs every session out. */
async function sessionValue(env) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.ADMIN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('intake-admin-session-v1'));
  return Array.from(new Uint8Array(sig), x => x.toString(16).padStart(2, '0')).join('');
}

async function isAdmin(request, env) {
  if (!env.ADMIN_KEY) return false;
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
  return !!m && await safeEqual(m[1], await sessionValue(env));
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function setCookie(v) { return `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${60 * 60 * 24 * 90}`; }
function clearCookie() { return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`; }

/* ---- optional email through Resend (resend.com). Without RESEND_API_KEY it quietly does nothing. */
// Notifications to David work with just RESEND_API_KEY + OWNER_EMAIL, sent from Resend's test
// address (which can only deliver to the Resend account's own email). Emailing clients needs MAIL_FROM
// on a domain verified in Resend.
const TEST_FROM = 'Polysapio Intake <onboarding@resend.dev>';
function clientMailReady(env) { return !!(env.RESEND_API_KEY && env.MAIL_FROM); }

async function sendMail(env, to, subject, text, html) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || TEST_FROM, to: [to], subject, text, html: html || undefined, reply_to: env.OWNER_EMAIL || undefined })
    });
    return res.ok;
  } catch (e) { console.error('mail failed', e); return false; }
}

function notify(env, subject, text, html) { return sendMail(env, env.OWNER_EMAIL, subject, text, html); }

/* ---- answer transcripts for notification emails */
function esc(v) { return String(v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }

function transcriptText(stage, answers) {
  const L = [];
  for (const sec of stage.sections) {
    if (sec.title) L.push('', sec.title.toUpperCase());
    for (const q of sec.questions) L.push('', 'Q: ' + q.label, 'A: ' + (answers[q.id] || '(no answer)'));
  }
  return L.join('\n').trim();
}

function transcriptHtml(stage, answers) {
  return stage.sections.map(sec =>
    (sec.title ? `<h3 style="font:600 14px/1.4 Arial,sans-serif;color:#4B3D57;margin:22px 0 8px">${esc(sec.title)}</h3>` : '') +
    sec.questions.map(q => `<div style="margin:0 0 14px"><div style="font:600 15px/1.4 Arial,sans-serif;color:#1F1229">${esc(q.label)}</div>` +
      `<div style="font:15px/1.5 Arial,sans-serif;color:${answers[q.id] ? '#1F1229' : '#76687F'};white-space:pre-wrap;margin-top:3px">${answers[q.id] ? esc(answers[q.id]) : '<i>No answer</i>'}</div></div>`).join('')
  ).join('');
}

function emailHtml(title, sub, body, link) {
  return `<div style="background:#FBF8F4;padding:24px 12px"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:24px;border:1px solid #E7DFE8">` +
    `<div style="font:700 26px/1 Georgia,'Times New Roman',serif;letter-spacing:.04em;color:#1F1229;padding:4px 0 16px;border-bottom:1px solid #E7DFE8;margin-bottom:20px">POLYS` +
    `<span style="display:inline-block;color:#fff;padding:4px 6px 3px;margin:0 1px;border-radius:4px;background:#8B4CA3;` +
    `background-image:linear-gradient(180deg,#5E2E99 0%,#8B4CA3 30%,#C2579C 52%,#E38598 70%,#F6CB86 86%,#EC7B34 100%)">API</span>O</div>` +
    `<h2 style="font:700 20px/1.3 Arial,sans-serif;color:#1F1229;margin:0 0 6px">${esc(title)}</h2>` +
    `<p style="font:15px/1.5 Arial,sans-serif;color:#4B3D57;margin:0 0 18px">${esc(sub)}</p>${body}` +
    `<p style="margin:24px 0 0"><a href="${esc(link)}" style="display:inline-block;background:#2E1640;color:#fff;text-decoration:none;font:600 15px Arial,sans-serif;padding:12px 18px;border-radius:10px">Open profile</a></p>` +
    `</div></div>`;
}

/* ---- responses */
const SECURITY = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',          // client tokens live in the URL
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'microphone=(self)'
};

function html(body, status = 200) {
  return new Response(body, { status, headers: { ...SECURITY, 'content-type': 'text/html; charset=utf-8' } });
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...SECURITY, 'content-type': 'application/json' } });
}
function redirect(to, cookie) {
  const headers = { ...SECURITY, location: to };
  if (cookie) headers['set-cookie'] = cookie;
  return new Response(null, { status: 303, headers });
}

/** Fills {{NAME}} slots; {{STYLES}} and {{SHIM}} come from the shared page parts. Values are escaped for HTML or JS. */
function fill(tpl, vars, pages) {
  return tpl
    .replace('{{STYLES}}', pages.styles)
    .replace('{{SHIM}}', pages.shim)
    .replace('{{LOGO}}', pages.logo)
    .replace(/\{\{JS:(\w+)\}\}/g, (_, k) => JSON.stringify(String(vars[k] ?? '')).replace(/</g, '\\u003c'))
    .replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
}
