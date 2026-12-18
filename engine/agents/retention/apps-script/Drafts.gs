/**
 * Member email drafts. The weekly run writes one draft per person on the lists;
 * staff edit it in the coach app and approve it, and only then does it send,
 * signed with the approver's name.
 *
 * Nothing is sent unless ALL of these hold:
 *   - Script Property MEMBER_EMAIL = on           (Paul's switch)
 *   - the draft's template is ticked Approved       (Templates tab)
 *   - GYM_ADDRESS is set                            (required in every email)
 *   - the member has an email, isn't marked Not interested / Do not contact,
 *     hasn't unsubscribed, and has opted in        (REQUIRE_OPT_IN, default on;
 *     "unknown" counts as not opted in)
 *   - a signed-in staff member approved it in the coach app
 *
 * Other properties: REPLY_TO (where member replies land; default: this account).
 */

var DRAFT_HEAD = ['Draft ID', 'Member ID', 'Kind', 'Name', 'To', 'Subject', 'Body', 'Status',
                  'Created', 'Edited by', 'Edited at', 'Approved by', 'Sent at', 'Error'];
var D = { id: 0, uid: 1, kind: 2, name: 3, to: 4, subject: 5, body: 6, status: 7, created: 8,
          editedBy: 9, editedAt: 10, approvedBy: 11, sentAt: 12, error: 13 };
var REDRAFT_DAYS = 30;   // don't draft the same person for the same reason twice in a month

var SEED_TEMPLATES = [
  ['new', 'Good to have you at Gauntlet, {first}',
   'Hey {first},\n\nThanks for coming in. The first class is the hardest one to walk into, and you already did it.\n\n' +
   'Most people feel the second class click a lot more than the first. If you want, reply with a day that works and we\'ll save you a spot in {class}.\n\nSee you on the mats,'],
  ['dropped', 'Saving you a spot, {first}',
   'Hey {first},\n\nWe haven\'t seen you in a bit and wanted to check in. No pressure, life gets busy.\n\n' +
   'If something about the schedule or the classes isn\'t working, reply and tell us. A coach reads every answer. And if you\'re ready to jump back in, {class} is running this week.'],
];

function seedTemplates_(ss) {
  var sh = tab_(ss, TABS.templates, ['Kind', 'Subject', 'Body', 'Approved', 'Approved by']);
  if (sh.getLastRow() > 1) return;
  sh.getRange(2, 1, SEED_TEMPLATES.length, 4).setValues(SEED_TEMPLATES.map(function (t) { return t.concat([false]); }));
  sh.getRange(2, 4, SEED_TEMPLATES.length, 1).insertCheckboxes();
}

function templates_(ss) {
  var sh = ss.getSheetByName(TABS.templates);
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (v) {
    if (v[0]) out[String(v[0]).trim().toLowerCase()] = { subject: String(v[1]), body: String(v[2]), approved: v[3] === true };
  });
  return out;
}

function fill_(text, x) {
  return String(text).replace(/\{first\}/g, x.first || 'there').replace(/\{class\}/g, x.lastClass || 'class');
}

function draftRows_(ss) {
  var sh = tab_(ss, TABS.drafts, DRAFT_HEAD);
  var rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, DRAFT_HEAD.length).getValues() : [];
  return { sh: sh, rows: rows };
}

function draftOut_(v) {
  var iso = function (d) { return d instanceof Date ? d.toISOString() : String(d || ''); };
  return { id: String(v[D.id]), uid: String(v[D.uid]), kind: v[D.kind], name: v[D.name], to: v[D.to],
           subject: v[D.subject], body: v[D.body], status: v[D.status], created: iso(v[D.created]),
           editedBy: v[D.editedBy], editedAt: iso(v[D.editedAt]), approvedBy: v[D.approvedBy],
           sentAt: iso(v[D.sentAt]), error: v[D.error] };
}

/** Called by the weekly run. Returns how many drafts it wrote. */
function makeDrafts_(ss, report) {
  var t = templates_(ss);
  var d = draftRows_(ss), cutoff = Date.now() - REDRAFT_DAYS * 86400000;
  var recent = {};
  d.rows.forEach(function (v) {
    var at = v[D.created] instanceof Date ? v[D.created].getTime() : 0;
    if (v[D.status] === 'draft' || at > cutoff) recent[v[D.uid] + ':' + v[D.kind]] = true;
  });
  var add = [];
  [['new', report.fresh], ['dropped', report.dropped]].forEach(function (pair) {
    var tpl = t[pair[0]];
    if (!tpl) return;
    pair[1].forEach(function (x) {
      if (!x.email || NO_CONTACT.indexOf(x.status) >= 0 || recent[x.uid + ':' + pair[0]]) return;
      if (pair[0] === 'dropped' && x.nextBooking) return;   // already coming back
      add.push([Utilities.getUuid().slice(0, 8), x.uid, pair[0], x.name, x.email, fill_(tpl.subject, x),
                fill_(tpl.body, x), 'draft', new Date(), '', '', '', '', '']);
    });
  });
  if (add.length) d.sh.getRange(d.sh.getLastRow() + 1, 1, add.length, DRAFT_HEAD.length).setValues(add);
  return add.length;
}

/** Open drafts plus what the coach app needs to know about sending. */
function draftsView_(ss) {
  var t = templates_(ss), p = PropertiesService.getScriptProperties();
  var rows = draftRows_(ss).rows;
  var open = rows.filter(function (v) { return v[D.status] === 'draft'; }).map(draftOut_);
  var sent = rows.filter(function (v) { return v[D.status] === 'sent'; }).map(draftOut_)
    .sort(function (a, b) { return a.sentAt < b.sentAt ? 1 : -1; }).slice(0, 20);
  return {
    drafts: open, recentSent: sent,
    sending: {
      on: (p.getProperty('MEMBER_EMAIL') || 'off').toLowerCase() === 'on',
      address: !!p.getProperty('GYM_ADDRESS'),
      approved: { new: !!(t.new && t.new.approved), dropped: !!(t.dropped && t.dropped.approved) },
      requireOptIn: (p.getProperty('REQUIRE_OPT_IN') || 'on').toLowerCase() !== 'off',
    },
  };
}

function findDraft_(d, id) {
  for (var i = 0; i < d.rows.length; i++) if (String(d.rows[i][D.id]) === String(id)) return i;
  throw new Error('That draft is gone. Refresh.');
}

/** A draft on demand, for someone the run didn't draft (or after a discard). */
function draftNew_(uid, kind, staff) {
  if (kind !== 'new' && kind !== 'dropped') throw new Error('Unknown kind.');
  var ss = book_(), r = readReport_(ss);
  var x = r && (kind === 'new' ? r.fresh : r.dropped).filter(function (m) { return m.uid === String(uid); })[0];
  if (!x) throw new Error('That member isn\'t on this week\'s list.');
  if (!x.email) throw new Error('No email on file for ' + x.name + '.');
  var log = readLog_(ss)[x.uid];
  if (log && NO_CONTACT.indexOf(log.status) >= 0) throw new Error(x.name + ' is marked ' + log.status + '.');
  var d = draftRows_(ss);
  var open = d.rows.filter(function (v) { return String(v[D.uid]) === x.uid && v[D.status] === 'draft'; })[0];
  if (open) return draftOut_(open);
  var tpl = templates_(ss)[kind] || { subject: '', body: '' };
  var row = [Utilities.getUuid().slice(0, 8), x.uid, kind, x.name, x.email, fill_(tpl.subject, x), fill_(tpl.body, x),
             'draft', new Date(), staff.email, new Date(), '', '', ''];
  d.sh.appendRow(row);
  return draftOut_(row);
}

function draftSave_(id, subject, body, staff) {
  var ss = book_(), d = draftRows_(ss), i = findDraft_(d, id);
  if (d.rows[i][D.status] !== 'draft') throw new Error('Already ' + d.rows[i][D.status] + '.');
  d.sh.getRange(i + 2, D.subject + 1, 1, 2).setValues([[String(subject).slice(0, 200), String(body).slice(0, 5000)]]);
  d.sh.getRange(i + 2, D.editedBy + 1, 1, 2).setValues([[staff.email, new Date()]]);
  return { ok: true, editedBy: staff.email };
}

function draftDiscard_(id, staff) {
  var ss = book_(), d = draftRows_(ss), i = findDraft_(d, id);
  if (d.rows[i][D.status] !== 'draft') throw new Error('Already ' + d.rows[i][D.status] + '.');
  d.sh.getRange(i + 2, D.status + 1).setValue('discarded');
  d.sh.getRange(i + 2, D.editedBy + 1, 1, 2).setValues([[staff.email, new Date()]]);
  return { ok: true };
}

function unsubToken_(uid) {
  var secret = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET') || '';
  return Utilities.computeHmacSha256Signature(String(uid), secret)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').slice(0, 24);
}

/** The approved email exactly as it goes out (also used for the preview). */
function compose_(subject, body, staff, uid) {
  var p = PropertiesService.getScriptProperties();
  var who = String(staff.name || '').trim() || 'The Gauntlet team';
  var link = ScriptApp.getService().getUrl() + '?u=' + encodeURIComponent(uid) + '&t=' + unsubToken_(uid);
  var text = String(body).replace(/\s+$/, '') + '\n\n' + who + '\nGauntlet Fitness\n\n--\n' +
    'Gauntlet Fitness · ' + (p.getProperty('GYM_ADDRESS') || '') + '\n' +
    'Don\'t want these emails? Unsubscribe: ' + link;
  return { subject: String(subject).trim(), text: text, fromName: who + ' at Gauntlet Fitness' };
}

function draftSend_(id, subject, body, staff) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Busy. Try again.');
  try {
    var ss = book_(), d = draftRows_(ss), i = findDraft_(d, id), v = d.rows[i];
    if (v[D.status] !== 'draft') throw new Error('Already ' + v[D.status] + (v[D.approvedBy] ? ' by ' + v[D.approvedBy] : '') + '.');
    var view = draftsView_(ss), s = view.sending;
    if (!s.on) throw new Error('Member email is switched off (MEMBER_EMAIL). Nothing was sent.');
    if (!s.address) throw new Error('GYM_ADDRESS isn\'t set. Every email needs the gym\'s address.');
    if (!s.approved[v[D.kind]]) throw new Error('The "' + v[D.kind] + '" template hasn\'t been approved in the Templates tab.');
    if (!String(subject).trim() || !String(body).trim()) throw new Error('Subject and message can\'t be empty.');
    var log = readLog_(ss)[String(v[D.uid])];
    if (log && NO_CONTACT.indexOf(log.status) >= 0) throw new Error(v[D.name] + ' is marked ' + log.status + '.');
    var r = readReport_(ss) || { fresh: [], dropped: [] };
    var x = r.fresh.concat(r.dropped).filter(function (m) { return m.uid === String(v[D.uid]); })[0];
    if (s.requireOptIn && !(x && x.emailOptIn === true))
      throw new Error(v[D.name] + ' hasn\'t opted in to email in Mariana Tek. Reach out by phone or text instead.');

    var mail = compose_(subject, body, staff, v[D.uid]);
    var p = PropertiesService.getScriptProperties();
    MailApp.sendEmail({ to: String(v[D.to]), subject: mail.subject, body: mail.text, name: mail.fromName,
                        replyTo: p.getProperty('REPLY_TO') || undefined });
    var now = new Date();
    d.sh.getRange(i + 2, D.subject + 1, 1, 3).setValues([[mail.subject, String(body), 'sent']]);
    d.sh.getRange(i + 2, D.approvedBy + 1, 1, 2).setValues([[staff.email, now]]);
    setStatus_(v[D.uid], v[D.name], 'Emailed', 'Email "' + mail.subject + '" sent by ' + (staff.name || staff.email), staff.email);
    return { ok: true, sentAt: now.toISOString() };
  } finally { lock.releaseLock(); }
}

/** Unsubscribe link: marks Do not contact and closes any open drafts. */
function unsubscribe_(uid, token) {
  if (!uid || token !== unsubToken_(uid)) return false;
  var ss = book_(), d = draftRows_(ss);
  d.rows.forEach(function (v, i) {
    if (String(v[D.uid]) === String(uid) && v[D.status] === 'draft') d.sh.getRange(i + 2, D.status + 1).setValue('discarded');
  });
  var named = d.rows.filter(function (v) { return String(v[D.uid]) === String(uid); })[0];
  setStatus_(uid, named ? named[D.name] : '', 'Do not contact', 'Unsubscribed from email', 'unsubscribe link');
  return true;
}
