/**
 * Diagnostic portal: staged client questionnaires + David's client profiles.
 * Runs in David's Google account. Answers are stored in the bound Sheet.
 *
 * Web app links:
 *   <exec URL>?c=<client token>     client questionnaire
 *   <exec URL>?admin=<ADMIN_KEY>     David's dashboard (bookmark it, never share it)
 */

var TABS = {
  clients: ['slug', 'token', 'name', 'business', 'email', 'repo', 'created', 'checklist', 'status', 'notes', 'updated'],
  responses: ['slug', 'stage', 'question_id', 'question', 'answer', 'saved_at', 'submitted'],
  log: ['at', 'slug', 'event', 'detail'],
  requests: ['at', 'slug', 'request', 'urgency', 'status']
};

/* ---------------------------------------------------------------- setup */

/** Run once from the editor: creates tabs and the admin key. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_KEY')) props.setProperty('ADMIN_KEY', Utilities.getUuid().replace(/-/g, ''));
  if (!props.getProperty('OWNER_EMAIL')) props.setProperty('OWNER_EMAIL', Session.getEffectiveUser().getEmail());
  Logger.log('ADMIN_KEY: ' + props.getProperty('ADMIN_KEY'));
  Logger.log('After deploying, your dashboard is: <exec URL>?admin=' + props.getProperty('ADMIN_KEY'));
}

/* ---------------------------------------------------------------- routing */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var page;
  if (p.c) {
    page = HtmlService.createTemplateFromFile('Form');
    page.token = p.c;
  } else if (p.admin && p.admin === prop_('ADMIN_KEY')) {
    page = HtmlService.createTemplateFromFile('Admin');
    page.key = p.admin;
  } else {
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">This link isn\'t valid.</p>');
  }
  return page.evaluate()
    .setTitle('Diagnostic')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ---------------------------------------------------------------- client API */

function clientLoad(token) {
  var row = findClient_('token', token);
  if (!row) throw new Error('This link isn\'t valid.');
  var c = JSON.parse(row.checklist), status = JSON.parse(row.status);
  var stage = currentStage(c, status);
  var owner = prop_('OWNER_NAME') || 'David Clark';
  var link = ScriptApp.getService().getUrl() + '?c=' + token;
  return {
    view: publicView(c),
    status: status,
    stageId: stage ? stage.id : null,
    answers: stage ? answersFor_(row.slug, stage.id) : {},
    owner: owner,
    aiPrompt: stage ? buildAIPrompt(stage, c.client.name, owner) : '',
    standingPrompt: buildStandingPrompt(c.client.name, c.client.business, owner, link)
  };
}

/** Turns what the client's own AI returned into answers for the open stage. Nothing is saved here. */
function clientParseAI(token, text) {
  var row = findClient_('token', token);
  if (!row) throw new Error('This link isn\'t valid.');
  var c = JSON.parse(row.checklist), stage = currentStage(c, JSON.parse(row.status));
  if (!stage) throw new Error('Nothing is open to fill in right now.');
  return parseAIAnswers(stage, String(text || '').slice(0, 60000));
}

/** A new idea or pain point, any time, even after the diagnostic is done. */
function clientRequest(token, text, urgency) {
  var row = findClient_('token', token);
  if (!row) throw new Error('This link isn\'t valid.');
  text = String(text || '').trim().slice(0, 10000);
  if (!text) return { ok: false };
  urgency = ['Whenever', 'Soon', 'Urgent'].indexOf(urgency) >= 0 ? urgency : 'Whenever';
  append_('requests', { at: new Date().toISOString(), slug: row.slug, request: text, urgency: urgency, status: 'new' });
  log_(row.slug, 'request', urgency);
  var to = prop_('OWNER_EMAIL');
  if (to) MailApp.sendEmail(to, 'New request from ' + row.name + ' (' + urgency + ')',
    row.name + (row.business ? ' (' + row.business + ')' : '') + ' sent a new request:\n\n' + text);
  return { ok: true };
}

/** Saves answers. submit=true also checks required fields and moves the stage on. */
function clientSave(token, stageId, raw, submit) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var row = findClient_('token', token);
    if (!row) throw new Error('This link isn\'t valid.');
    var c = JSON.parse(row.checklist), status = JSON.parse(row.status);
    if (status[stageId] !== 'open') throw new Error('This part is already submitted or not open yet.');
    var stage = c.stages[indexOfStageSafe_(c, stageId)];
    var answers = cleanAnswers(stage, raw);
    if (submit) {
      var missing = missingRequired(stage, answers);
      if (missing.length) return { ok: false, missing: missing };
    }
    writeAnswers_(row.slug, stage, answers, submit);
    if (submit) {
      var next = afterSubmit(c, status, stageId);
      updateClient_(row.slug, { status: JSON.stringify(next) });
      log_(row.slug, 'submitted', stage.title);
      notifyOwner_(row, stage, next, c);
      return { ok: true, submitted: true, nextOpen: !!currentStage(c, next) };
    }
    log_(row.slug, 'saved', stage.title);
    return { ok: true, saved: true };
  } finally { lock.releaseLock(); }
}

/* ---------------------------------------------------------------- admin API */

function adminList(key) {
  auth_(key);
  return rows_('clients').map(function (r) {
    var c = JSON.parse(r.checklist), st = JSON.parse(r.status);
    return { slug: r.slug, name: r.name, business: r.business, status: overallStatus(c, st), updated: r.updated };
  });
}

function adminCreate(key, json) {
  auth_(key);
  var c;
  try { c = JSON.parse(json); } catch (err) { return { ok: false, errors: ['That isn\'t valid JSON: ' + err.message] }; }
  var errs = validateChecklist(c);
  if (findClient_('slug', c.client && c.client.slug)) errs.push('A client with slug "' + c.client.slug + '" already exists.');
  if (errs.length) return { ok: false, errors: errs };
  var now = new Date().toISOString();
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  append_('clients', {
    slug: c.client.slug, token: token, name: c.client.name, business: c.client.business || '',
    email: c.client.email || '', repo: c.client.repo || '', created: now,
    checklist: JSON.stringify(c), status: JSON.stringify(initialStatus(c)), notes: '', updated: now
  });
  log_(c.client.slug, 'created', '');
  return { ok: true, slug: c.client.slug };
}

function adminProfile(key, slug) {
  auth_(key);
  var r = findClient_('slug', slug);
  if (!r) throw new Error('No client "' + slug + '".');
  var c = JSON.parse(r.checklist), st = JSON.parse(r.status);
  return {
    client: c.client, checklist: c, status: st, overall: overallStatus(c, st),
    answers: allAnswers_(slug), notes: r.notes, email: r.email,
    link: ScriptApp.getService().getUrl() + '?c=' + r.token,
    requests: rows_('requests').filter(function (q) { return q.slug === slug; }).reverse(),
    log: rows_('log').filter(function (l) { return l.slug === slug; }).slice(-15).reverse()
  };
}

function adminRelease(key, slug, stageId) {
  auth_(key);
  var r = findClient_('slug', slug);
  var c = JSON.parse(r.checklist);
  var next = release(c, JSON.parse(r.status), stageId);
  updateClient_(slug, { status: JSON.stringify(next) });
  log_(slug, 'released', c.stages[indexOfStageSafe_(c, stageId)].title);
  return true;
}

function adminSaveNotes(key, slug, notes) {
  auth_(key);
  updateClient_(slug, { notes: String(notes || '').slice(0, 40000) });
  return true;
}

/** Emails the client their link. Called only when David taps the button. */
function adminEmailLink(key, slug) {
  auth_(key);
  var r = findClient_('slug', slug);
  if (!r.email) throw new Error('No email on file. Add client.email to the checklist.');
  var c = JSON.parse(r.checklist), st = JSON.parse(r.status);
  var stage = currentStage(c, st);
  if (!stage) throw new Error('No stage is open right now.');
  var link = ScriptApp.getService().getUrl() + '?c=' + r.token;
  MailApp.sendEmail({
    to: r.email,
    subject: 'Quick questions before we meet: ' + stage.title,
    body: 'Hi ' + r.name + ',\n\nHere are a few questions so I can make the most of our time together. ' +
      'You can type or speak your answers, and save and come back anytime.\n\n' + link +
      '\n\nThanks,\n' + (prop_('OWNER_NAME') || 'David Clark'),
    name: prop_('OWNER_NAME') || 'David Clark',
    replyTo: prop_('OWNER_EMAIL')
  });
  log_(slug, 'emailed', stage.title);
  return true;
}

function adminExport(key, slug) {
  auth_(key);
  var r = findClient_('slug', slug);
  var md = toMarkdown(JSON.parse(r.checklist), JSON.parse(r.status), allAnswers_(slug), r.notes);
  var reqs = rows_('requests').filter(function (q) { return q.slug === slug; });
  if (reqs.length) md += '\n## Requests from the client\n\n' + reqs.map(function (q) {
    return '- ' + q.at.slice(0, 10) + ' (' + q.urgency + ', ' + q.status + '): ' + q.request.replace(/\n/g, ' ');
  }).join('\n') + '\n';
  return md;
}

function adminMarkRequest(key, slug, at, status) {
  auth_(key);
  var all = rows_('requests');
  for (var i = 0; i < all.length; i++) if (all[i].slug === slug && all[i].at === at) {
    sheet_('requests').getRange(all[i]._row, TABS.requests.indexOf('status') + 1).setValue(status);
    return true;
  }
  throw new Error('Request not found.');
}

/* ---------------------------------------------------------------- helpers */

function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

function auth_(key) { if (!key || key !== prop_('ADMIN_KEY')) throw new Error('Not authorized.'); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function sheet_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function rows_(name) {
  var vals = sheet_(name).getDataRange().getValues();
  var head = vals.shift();
  return vals.map(function (v, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = v[j] instanceof Date ? v[j].toISOString() : String(v[j]); });
    return o;
  });
}

function append_(name, obj) {
  sheet_(name).appendRow(TABS[name].map(function (h) { return obj[h] == null ? '' : obj[h]; }));
}

function findClient_(field, value) {
  if (!value) return null;
  var all = rows_('clients');
  for (var i = 0; i < all.length; i++) if (all[i][field] === String(value)) return all[i];
  return null;
}

function updateClient_(slug, fields) {
  var r = findClient_('slug', slug);
  fields.updated = new Date().toISOString();
  var sh = sheet_('clients');
  Object.keys(fields).forEach(function (k) {
    sh.getRange(r._row, TABS.clients.indexOf(k) + 1).setValue(fields[k]);
  });
}

/** Replaces this stage's saved answers with the new set. */
function writeAnswers_(slug, stage, answers, submitted) {
  var sh = sheet_('responses');
  var all = rows_('responses');
  for (var i = all.length - 1; i >= 0; i--)
    if (all[i].slug === slug && all[i].stage === stage.id) sh.deleteRow(all[i]._row);
  var now = new Date().toISOString();
  stage.sections.forEach(function (sec) {
    sec.questions.forEach(function (q) {
      if (answers[q.id] == null) return;
      append_('responses', { slug: slug, stage: stage.id, question_id: q.id, question: q.label,
        answer: answers[q.id], saved_at: now, submitted: submitted ? 'yes' : 'no' });
    });
  });
}

function answersFor_(slug, stageId) {
  var out = {};
  rows_('responses').forEach(function (r) { if (r.slug === slug && r.stage === stageId) out[r.question_id] = r.answer; });
  return out;
}

function allAnswers_(slug) {
  var out = {};
  rows_('responses').forEach(function (r) { if (r.slug === slug) out[r.question_id] = { value: r.answer, at: r.saved_at }; });
  return out;
}

function indexOfStageSafe_(c, id) {
  for (var i = 0; i < c.stages.length; i++) if (c.stages[i].id === id) return i;
  throw new Error('Unknown stage.');
}

function log_(slug, event, detail) {
  append_('log', { at: new Date().toISOString(), slug: slug, event: event, detail: detail });
}

function notifyOwner_(row, stage, status, c) {
  var to = prop_('OWNER_EMAIL');
  if (!to) return;
  var next = currentStage(c, status);
  MailApp.sendEmail(to, row.name + ' submitted: ' + stage.title,
    row.name + (row.business ? ' (' + row.business + ')' : '') + ' finished "' + stage.title + '".\n\n' +
    (next ? 'Next stage "' + next.title + '" is now open for them.' : 'Nothing else is open. Release the next stage from the dashboard when you\'re ready.'));
}
