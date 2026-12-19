/**
 * Pure logic for the diagnostic portal. No Google services, no network,
 * so it can be tested in Node (see ../test/harness.js).
 */

var QUESTION_TYPES = ['text', 'long', 'number', 'yesno', 'choice', 'multi'];
var UNLOCK_RULES = ['start', 'auto', 'manual'];

/** Returns a list of problems with a checklist object. Empty list = valid. */
function validateChecklist(c) {
  var errs = [];
  if (!c || typeof c !== 'object') return ['Checklist is not a JSON object.'];
  var cl = c.client || {};
  if (!cl.slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(cl.slug)) errs.push('client.slug must be lowercase-with-dashes.');
  if (!cl.name) errs.push('client.name is required.');
  if (!Array.isArray(c.stages) || !c.stages.length) { errs.push('At least one stage is required.'); return errs; }

  var stageIds = {}, qIds = {};
  c.stages.forEach(function (s, i) {
    var where = 'Stage ' + (i + 1);
    if (!s.id) errs.push(where + ' needs an id.');
    else if (stageIds[s.id]) errs.push('Duplicate stage id "' + s.id + '".');
    stageIds[s.id] = true;
    if (!s.title) errs.push(where + ' needs a title.');
    if (UNLOCK_RULES.indexOf(s.unlock) < 0) errs.push(where + ' unlock must be start, auto or manual.');
    if (i === 0 && s.unlock !== 'start') errs.push('The first stage must use unlock "start".');
    if (i > 0 && s.unlock === 'start') errs.push(where + ': only the first stage can use "start".');
    (s.sections || []).forEach(function (sec) {
      (sec.questions || []).forEach(function (q) {
        if (!q.id) errs.push(where + ': a question has no id.');
        else if (qIds[q.id]) errs.push('Duplicate question id "' + q.id + '".');
        qIds[q.id] = true;
        if (QUESTION_TYPES.indexOf(q.type) < 0) errs.push('Question "' + q.id + '" has unknown type "' + q.type + '".');
        if ((q.type === 'choice' || q.type === 'multi') && !(q.options && q.options.length))
          errs.push('Question "' + q.id + '" needs options.');
        if (!q.label) errs.push('Question "' + q.id + '" needs a label.');
      });
    });
    if (!countQuestions(s)) errs.push(where + ' has no questions.');
  });
  return errs;
}

function countQuestions(stage) {
  return (stage.sections || []).reduce(function (n, sec) { return n + (sec.questions || []).length; }, 0);
}

/** Status map for a new client: first stage open, the rest locked. */
function initialStatus(c) {
  var st = {};
  c.stages.forEach(function (s, i) { st[s.id] = i === 0 ? 'open' : 'locked'; });
  return st;
}

/** The stage the client should see now: the first one that is open. */
function currentStage(c, status) {
  for (var i = 0; i < c.stages.length; i++) if (status[c.stages[i].id] === 'open') return c.stages[i];
  return null;
}

/** Ids of required questions in a stage that have no answer. */
function missingRequired(stage, answers) {
  var out = [];
  (stage.sections || []).forEach(function (sec) {
    (sec.questions || []).forEach(function (q) {
      if (q.required && !String(answers[q.id] == null ? '' : answers[q.id]).trim()) out.push(q.id);
    });
  });
  return out;
}

/** Status after a stage is submitted: it becomes submitted; the next opens if "auto". */
function afterSubmit(c, status, stageId) {
  var st = JSON.parse(JSON.stringify(status));
  st[stageId] = 'submitted';
  var idx = indexOfStage(c, stageId);
  var next = c.stages[idx + 1];
  if (next && next.unlock === 'auto' && st[next.id] === 'locked') st[next.id] = 'open';
  return st;
}

/** Status after David releases a stage. Only a locked stage can be released. */
function release(c, status, stageId) {
  var st = JSON.parse(JSON.stringify(status));
  if (st[stageId] !== 'locked') throw new Error('Stage "' + stageId + '" is not locked.');
  st[stageId] = 'open';
  return st;
}

function indexOfStage(c, stageId) {
  for (var i = 0; i < c.stages.length; i++) if (c.stages[i].id === stageId) return i;
  throw new Error('Unknown stage "' + stageId + '".');
}

/** Keeps only answers to questions in this stage, trimmed and capped. */
function cleanAnswers(stage, raw) {
  var out = {};
  (stage.sections || []).forEach(function (sec) {
    (sec.questions || []).forEach(function (q) {
      var v = raw && raw[q.id];
      if (Array.isArray(v)) v = v.join('; ');
      if (v == null) return;
      v = String(v).trim().slice(0, 5000);
      if (v) out[q.id] = v;
    });
  });
  return out;
}

/** The checklist as the client may see it: no internal section. */
function publicView(c) {
  return { client: { name: c.client.name, business: c.client.business || '' }, stages: c.stages };
}

/** One overall label for the client list. */
function overallStatus(c, status) {
  var vals = c.stages.map(function (s) { return status[s.id]; });
  if (vals.every(function (v) { return v === 'submitted'; })) return 'Complete';
  var open = currentStage(c, status);
  if (open) return 'Waiting on client: ' + open.title;
  return 'Waiting on you: release the next stage';
}

/**
 * Full client profile as Markdown, for the repo or for Claude.
 * answers = { questionId: { value, at } }
 */
function toMarkdown(c, status, answers, notes) {
  var L = [];
  var cl = c.client;
  L.push('# Diagnostic: ' + cl.name + (cl.business ? ' (' + cl.business + ')' : ''));
  L.push('');
  L.push('Status: ' + overallStatus(c, status));
  if (cl.repo) L.push('Repo: ' + cl.repo);
  L.push('');
  c.stages.forEach(function (s) {
    L.push('## ' + s.title + ' (' + status[s.id] + ')');
    L.push('');
    (s.sections || []).forEach(function (sec) {
      if (sec.title) { L.push('### ' + sec.title); L.push(''); }
      (sec.questions || []).forEach(function (q) {
        var a = answers[q.id];
        L.push('- **' + q.label + '**');
        L.push('  ' + (a && a.value ? a.value.replace(/\n/g, '\n  ') : '_no answer_'));
      });
      L.push('');
    });
  });
  var inn = c.internal || {};
  L.push('## Internal (David only)');
  L.push('');
  if (inn.goal) { L.push('Goal: ' + inn.goal); L.push(''); }
  ['prep', 'notes', 'wrapup'].forEach(function (k) {
    if (inn[k] && inn[k].length) {
      L.push('### ' + k.charAt(0).toUpperCase() + k.slice(1));
      inn[k].forEach(function (x) { L.push('- ' + x); });
      L.push('');
    }
  });
  if (inn.agent_fits) {
    L.push('### Agent fits');
    Object.keys(inn.agent_fits).forEach(function (k) { L.push('- **' + k + ':** ' + inn.agent_fits[k]); });
    L.push('');
  }
  if (notes && notes.trim()) { L.push('### Session notes'); L.push(notes.trim()); L.push(''); }
  return L.join('\n');
}

/* ------------------------------------------------ answer with your own AI */

/**
 * Prompt the client pastes into their own AI (ChatGPT, Claude, Gemini...).
 * The AI interviews them, by voice or text, then returns one JSON block keyed by question id.
 */
function buildAIPrompt(stage, clientName, ownerName) {
  var L = [];
  L.push('You are helping ' + (clientName || 'me') + ' answer a short business questionnaire from ' + (ownerName || 'David Clark') + ', who is designing tools for my business.');
  L.push('Interview me one question at a time, in a relaxed conversational way. I may answer by voice, so clean up my answers into clear, plain sentences, but keep my meaning, my numbers and my words for things. Don\'t invent anything. If I skip a question, leave it blank.');
  L.push('When we have gone through every question, reply with ONLY a JSON code block in exactly this shape, using the ids below as keys:');
  L.push('');
  var shape = {};
  (stage.sections || []).forEach(function (sec) { (sec.questions || []).forEach(function (q) { shape[q.id] = ''; }); });
  L.push('```json');
  L.push(JSON.stringify(shape, null, 2));
  L.push('```');
  L.push('');
  L.push('Questions:');
  (stage.sections || []).forEach(function (sec) {
    if (sec.title) L.push('', sec.title + ':');
    (sec.questions || []).forEach(function (q) {
      var line = '- ' + q.id + ': ' + q.label;
      if (q.type === 'yesno') line += ' (answer "Yes" or "No")';
      if (q.type === 'number') line += ' (a number)';
      if (q.type === 'choice') line += ' (pick one: ' + q.options.join(' | ') + ')';
      if (q.type === 'multi') line += ' (pick any that apply, as a list: ' + q.options.join(' | ') + ')';
      L.push(line);
    });
  });
  L.push('');
  L.push('Start now with the first question.');
  return L.join('\n');
}

/**
 * Reads what the client's AI returned and maps it onto this stage's questions.
 * Accepts a ```json block or bare JSON anywhere in the text.
 * Returns { answers, filled, unknown, error }.
 */
function parseAIAnswers(stage, text) {
  var m = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/);
  var body = m ? m[1] : String(text || '');
  var start = body.indexOf('{'), end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { answers: {}, filled: 0, unknown: [], error: 'I couldn\'t find the answer block. Ask your AI to "give me the JSON block now" and paste its reply.' };
  var obj;
  try { obj = JSON.parse(body.slice(start, end + 1)); }
  catch (e) { return { answers: {}, filled: 0, unknown: [], error: 'The answer block didn\'t come through cleanly. Ask your AI to resend just the JSON block.' }; }

  var byId = {};
  (stage.sections || []).forEach(function (sec) { (sec.questions || []).forEach(function (q) { byId[q.id] = q; }); });
  var out = {}, unknown = [];
  Object.keys(obj).forEach(function (k) {
    var q = byId[k];
    if (!q) { unknown.push(k); return; }
    var v = obj[k];
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return;
    if (q.type === 'yesno') v = /^\s*(y|yes|true)\b/i.test(String(v)) ? 'Yes' : /^\s*(n|no|false)\b/i.test(String(v)) ? 'No' : '';
    else if (q.type === 'choice') v = matchOption_(q, Array.isArray(v) ? v[0] : v);
    else if (q.type === 'multi') v = (Array.isArray(v) ? v : String(v).split(/;|,(?![^(]*\))/)).map(function (x) { return matchOption_(q, x); })
      .filter(function (x, i, a) { return x && a.indexOf(x) === i; }).join('; ');
    else v = Array.isArray(v) ? v.join('; ') : String(v);
    v = String(v).trim().slice(0, 5000);
    if (v) out[k] = v;
  });
  return { answers: out, filled: Object.keys(out).length, unknown: unknown, error: null };
}

/** Exact or case-insensitive option match; anything else is kept as the client's own words. */
function matchOption_(q, v) {
  v = String(v == null ? '' : v).trim();
  if (!v) return '';
  for (var i = 0; i < q.options.length; i++) if (q.options[i].toLowerCase() === v.toLowerCase()) return q.options[i];
  for (var j = 0; j < q.options.length; j++) {
    var o = q.options[j].toLowerCase();
    if (o !== 'other' && (v.toLowerCase().indexOf(o) >= 0 || o.indexOf(v.toLowerCase()) >= 0)) return q.options[j];
  }
  return v; // shows up in the "Other" box when the question has one
}

/** Prompt a client saves in their AI so future pain points come back to David. */
function buildStandingPrompt(clientName, business, ownerName, link) {
  return [
    'Context to remember: ' + (ownerName || 'David Clark') + ' builds AI tools and automations for my business' + (business ? ', ' + business : '') + '.',
    'Whenever I describe a problem, a repetitive task, a bottleneck or an idea that a tool or automation might help with, offer to write it up for David.',
    'The write-up should be short and plain: what is happening now, how often, who is involved, what it costs me (time or money, a rough guess is fine), and what "fixed" would look like.',
    'Then remind me to paste it here: ' + link
  ].join('\n');
}

if (typeof module !== 'undefined') module.exports = {
  buildAIPrompt: buildAIPrompt, parseAIAnswers: parseAIAnswers, buildStandingPrompt: buildStandingPrompt,
  validateChecklist: validateChecklist, initialStatus: initialStatus, currentStage: currentStage,
  missingRequired: missingRequired, afterSubmit: afterSubmit, release: release, cleanAnswers: cleanAnswers,
  publicView: publicView, overallStatus: overallStatus, toMarkdown: toMarkdown, countQuestions: countQuestions
};
