/**
 * The coach app's door into this project.
 *
 * Deploy as a web app: Execute as ME (the sheet's owner), access ANYONE.
 * Every API call must carry BRIDGE_SECRET, which only the coach app's server
 * holds (RETENTION_SECRET there). The coach app signs staff in with Google
 * and only then calls here, passing who they are.
 *
 * The one thing open without the secret is the unsubscribe page, and that
 * only works with the per-member token printed in their email.
 */

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.u && p.t) {
    return page_('Unsubscribe from Gauntlet Fitness emails?',
      '<form method="post" target="_top" action="' + esc_(ScriptApp.getService().getUrl()) + '"><input type="hidden" name="u" value="' + esc_(p.u) + '">' +
      '<input type="hidden" name="t" value="' + esc_(p.t) + '">' +
      '<button type="submit" style="font:600 16px Arial;padding:14px 22px;border:0;border-radius:10px;background:#1d4ed8;color:#fff">Unsubscribe</button></form>');
  }
  return ContentService.createTextOutput('gauntlet retention ok');
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  // The unsubscribe form posts plain form fields, not JSON.
  if (p.u && p.t && !(e.postData && /json|text\/plain/.test(e.postData.type || ''))) {
    return unsubscribe_(p.u, p.t)
      ? page_('You\'re unsubscribed.', '<p>You won\'t get these emails from Gauntlet Fitness anymore.</p>')
      : page_('That link didn\'t work.', '<p>Reply to any of our emails and we\'ll take you off the list by hand.</p>');
  }
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET');
    if (!secret || !same_(String(req.secret || ''), secret)) throw new Error('unauthorized');
    out = route_(req);
  } catch (err) {
    out = { error: err.message || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  var staff = req.staff || {};
  if (req.action !== 'ping' && !/^[^@\s]+@[^@\s]+$/.test(String(staff.email || ''))) throw new Error('No staff member on the request.');
  switch (req.action) {
    case 'ping': return { ok: true };
    case 'report': return report_();
    case 'status': return setStatus_(req.uid, req.name, req.status, req.note, staff.email);
    case 'run': return runRetention(staff.email);
    case 'draftNew': return { draft: draftNew_(req.uid, req.kind, staff) };
    case 'draftSave': return draftSave_(req.id, req.subject, req.body, staff);
    case 'draftDiscard': return draftDiscard_(req.id, staff);
    case 'draftSend': return draftSend_(req.id, req.subject, req.body, staff);
    case 'preview': return compose_(req.subject, req.body, staff, req.uid || 'preview');
    default: return { error: 'unknown_action' };
  }
}

/** The latest lists with the contact log laid over them, plus the drafts. */
function report_() {
  var ss = book_(), r = readReport_(ss);
  var view = draftsView_(ss);
  if (!r) return { empty: true, statuses: STATUSES, drafts: view.drafts, recentSent: view.recentSent, sending: view.sending };
  var log = readLog_(ss);
  [r.fresh, r.dropped].forEach(function (list) {
    list.forEach(function (x) {
      var l = log[x.uid];
      if (l) { x.status = l.status; x.note = l.note; x.updatedBy = l.by; x.updatedAt = l.at; }
    });
  });
  r.statuses = STATUSES;
  r.drafts = view.drafts;
  r.recentSent = view.recentSent;
  r.sending = view.sending;
  return r;
}

function same_(a, b) {
  if (a.length !== b.length) return false;
  var x = 0;
  for (var i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

function esc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

function page_(title, html) {
  return HtmlService.createHtmlOutput(
    '<div style="font:16px Arial;max-width:420px;margin:60px auto;padding:0 20px;color:#0f172a">' +
    '<h2 style="color:#1e3a8a">' + esc_(title) + '</h2>' + html + '</div>')
    .setTitle('Gauntlet Fitness')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
