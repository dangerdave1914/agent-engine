/**
 * Retention agent: the weekly run, the sheet it writes and the staff summary.
 * Staff work the lists in the Gauntlet Coach app (Members -> Outreach), which
 * talks to this project through Bridge.gs.
 *
 * Script Properties (all optional except MT_* and BRIDGE_SECRET):
 *   LAPSE_DAYS       15   no class in this many days = dropped off
 *   NEW_WINDOW_DAYS  7    first class in this many days = new
 *   LOOKBACK_DAYS    60   how far back "was coming in" reaches
 *   UPCOMING_DAYS    7    look ahead for bookings (a dropped-off member who's booked)
 *   REPORT_TO        comma-separated emails for the weekly staff summary
 *   PRIVATE_MATCH    regex for private-lesson session names (default: private)
 *   COACH_APP_URL    link to the coach app, used in the staff summary
 *   (member email settings: see Drafts.gs)
 */

var TABS = {
  fresh: 'New this week',
  dropped: 'Dropped off',
  log: 'Contact log',
  drafts: 'Drafts',
  templates: 'Templates',
  runs: 'Runs',
  data: '_data',
};
var LOG_HEAD = ['Member ID', 'Name', 'Status', 'Note', 'Updated by', 'Updated at'];
var STATUSES = ['Not contacted', 'Texted', 'Called - reached', 'Left voicemail', 'Emailed',
                'Coming back', 'Not interested', 'Do not contact'];
var NO_CONTACT = ['Not interested', 'Do not contact'];
var TIME_BUDGET_MS = 5 * 60 * 1000;   // Apps Script stops a run at 6 minutes

function settings_() {
  var p = PropertiesService.getScriptProperties();
  var num = function (k, d) { var n = Number(p.getProperty(k)); return n > 0 ? n : d; };
  return {
    lapseDays: num('LAPSE_DAYS', 15),
    newWindowDays: num('NEW_WINDOW_DAYS', 7),
    lookbackDays: num('LOOKBACK_DAYS', 60),
    upcomingDays: num('UPCOMING_DAYS', 7),
    reportTo: (p.getProperty('REPORT_TO') || '').split(',').map(function (s) { return s.trim(); }).filter(String),
    privateMatch: p.getProperty('PRIVATE_MATCH') || 'private',
    coachAppUrl: p.getProperty('COACH_APP_URL') || '',
  };
}

function book_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('Run setup() once from the script editor first.');
  return SpreadsheetApp.openById(id);
}

function tab_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (headers && sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/* ---------------------------------------------------------------- the run */

/** The weekly job, and what "Run now" in the coach app calls. */
function runRetention(by) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('A run is already going. Give it a minute.');
  var started = Date.now(), ss = book_(), st = settings_(), today = rtToday_();
  by = typeof by === 'string' && by ? by : 'weekly run';
  try {
    var cfg = mtConfig_();
    var privateRe = new RegExp(st.privateMatch, 'i');
    var sessions = mtSessions_(cfg, rtAddDays_(today, -st.lookbackDays), rtAddDays_(today, st.upcomingDays), privateRe);
    var att = mtReservationsFor_(cfg, sessions);
    if (Date.now() - started > TIME_BUDGET_MS) throw new Error('Ran out of time reading Mariana Tek. Lower LOOKBACK_DAYS.');

    // Lifetime counts only for new-member candidates: a handful of calls, not the gym.
    var people = rtAttendance_(sessions, att.reservations, today);
    var cands = rtNewCandidates_(people, today, st.newWindowDays).map(function (p) { return p.uid; });
    var lifetime = cands.length ? mtLifetimeCounts_(cfg, cands) : {};

    var report = rtBuildReport_({ today: today, settings: st, sessions: sessions,
      reservations: att.reservations, users: att.users, lifetime: lifetime, log: readLog_(ss) });
    report.ranAt = new Date().toISOString();
    report.sessionsRead = sessions.length;

    writeReport_(ss, report);
    report.draftsMade = makeDrafts_(ss, report);
    logRun_(ss, report, (Date.now() - started) / 1000, by, '');
    if (st.reportTo.length) sendSummary_(report, ss, st);
    return { ok: true, counts: report.counts, draftsMade: report.draftsMade, ranAt: report.ranAt };
  } catch (e) {
    logRun_(ss, { today: today, counts: {} }, (Date.now() - started) / 1000, by, e.message);
    throw e;
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------- the sheet */

function writeReport_(ss, r) {
  var booked = function (b) { return b ? b.date + ' ' + b.time + ' ' + b.klass : ''; };

  var fresh = tab_(ss, TABS.fresh);
  fresh.clear();
  var fh = ['Name', 'Phone', 'Email', 'First class', 'Classes so far', 'Booked next', 'Status', 'Note', 'Member ID'];
  fresh.getRange(1, 1, 1, fh.length).setValues([fh]).setFontWeight('bold');
  if (r.fresh.length) fresh.getRange(2, 1, r.fresh.length, fh.length).setValues(r.fresh.map(function (x) {
    return [x.name, x.phone, x.email, x.firstVisit, x.lifetime == null ? x.visitsInLookback : x.lifetime,
            booked(x.nextBooking), x.status, x.note, x.uid];
  }));
  fresh.setFrozenRows(1);

  var drop = tab_(ss, TABS.dropped);
  drop.clear();
  var dh = ['Name', 'Phone', 'Email', 'Last class', 'Days since', 'Classes (last ' + r.settings.lookbackDays + 'd)',
            'Last class type', 'Booked next', 'Status', 'Note', 'Member ID'];
  drop.getRange(1, 1, 1, dh.length).setValues([dh]).setFontWeight('bold');
  if (r.dropped.length) drop.getRange(2, 1, r.dropped.length, dh.length).setValues(r.dropped.map(function (x) {
    return [x.name, x.phone, x.email, x.lastVisit, x.daysSince, x.visitsInLookback, x.lastClass,
            booked(x.nextBooking), x.status, x.note, x.uid];
  }));
  drop.setFrozenRows(1);

  // The coach app's copy of the report, in chunks (a cell holds 50,000 characters).
  var data = tab_(ss, TABS.data);
  data.clear();
  var json = JSON.stringify(r), chunks = [];
  for (var i = 0; i < json.length; i += 40000) chunks.push([json.slice(i, i + 40000)]);
  data.getRange(1, 1, chunks.length, 1).setValues(chunks);
  data.hideSheet();
}

function readReport_(ss) {
  var data = ss.getSheetByName(TABS.data);
  if (!data || data.getLastRow() < 1) return null;
  return JSON.parse(data.getRange(1, 1, data.getLastRow(), 1).getValues().map(function (v) { return v[0]; }).join(''));
}

function logRun_(ss, r, secs, by, err) {
  var sh = tab_(ss, TABS.runs, ['Run at', 'For date', 'New', 'Dropped off', 'Drafts made', 'Seconds', 'Run by', 'Error']);
  sh.appendRow([new Date(), r.today, r.counts.new == null ? '' : r.counts.new,
                r.counts.dropped == null ? '' : r.counts.dropped, r.draftsMade == null ? '' : r.draftsMade,
                Math.round(secs), by, err]);
}

/** { uid: { status, note, by, at } }: survives every weekly rewrite. */
function readLog_(ss) {
  var sh = tab_(ss, TABS.log, LOG_HEAD);
  var out = {};
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().forEach(function (v) {
    if (v[0] !== '') out[String(v[0])] = { status: v[2], note: v[3], by: v[4],
      at: v[5] instanceof Date ? v[5].toISOString() : String(v[5]) };
  });
  return out;
}

function setStatus_(uid, name, status, note, by) {
  if (STATUSES.indexOf(status) < 0) throw new Error('Unknown status.');
  uid = String(uid); note = String(note || '').slice(0, 500);
  var ss = book_(), sh = tab_(ss, TABS.log, LOG_HEAD), at = new Date();
  var ids = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues() : [];
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === uid) {
      sh.getRange(i + 2, 2, 1, 5).setValues([[name, status, note, by, at]]);
      return { ok: true, by: by, at: at.toISOString() };
    }
  }
  sh.appendRow([uid, name, status, note, by, at]);
  return { ok: true, by: by, at: at.toISOString() };
}

/* ------------------------------------------------------ the staff summary */

function sendSummary_(r, ss, st) {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var td = 'style="padding:6px 10px;border-bottom:1px solid #e5e7eb"';
  var table = function (rows, cols) {
    return '<table style="border-collapse:collapse;font:14px Arial">' + rows.map(function (x) {
      return '<tr>' + cols.map(function (c) { return '<td ' + td + '>' + esc(c(x)) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</table>';
  };
  var top = r.dropped.slice(0, 25);
  var html =
    '<div style="font:15px Arial;color:#111">' +
    '<h2 style="color:#1d4ed8;margin:0 0 4px">Gauntlet retention report, ' + esc(r.today) + '</h2>' +
    '<p style="margin:0 0 16px;color:#555">' + r.counts.new + ' new · ' + r.counts.dropped +
    ' dropped off (no class in ' + r.settings.lapseDays + '+ days)' +
    (r.draftsMade ? ' · <b>' + r.draftsMade + ' email drafts waiting for approval</b>' : '') + '</p>' +
    '<h3>New this week</h3>' + (r.fresh.length ? table(r.fresh, [
      function (x) { return x.name; }, function (x) { return x.phone || 'no phone'; },
      function (x) { return 'first class ' + x.firstVisit; }]) : '<p>Nobody new this week.</p>') +
    '<h3>Dropped off' + (r.dropped.length > 25 ? ' (top 25 of ' + r.dropped.length + ')' : '') + '</h3>' +
    (top.length ? table(top, [
      function (x) { return x.name; }, function (x) { return x.phone || 'no phone'; },
      function (x) { return x.daysSince + ' days'; },
      function (x) { return x.visitsInLookback + ' classes before'; },
      function (x) { return x.nextBooking ? 'booked ' + x.nextBooking.date : ''; }]) : '<p>Nobody dropped off.</p>') +
    '<p style="margin-top:20px">' + (st.coachAppUrl ? '<a href="' + esc(st.coachAppUrl) +
    '">Open the coach app</a> (Members → Outreach) · ' : '') + '<a href="' + ss.getUrl() + '">Open the sheet</a></p></div>';
  MailApp.sendEmail({ to: st.reportTo.join(','), subject: 'Gauntlet retention: ' + r.counts.new + ' new, ' +
    r.counts.dropped + ' dropped off', htmlBody: html });
}

/* ------------------------------------------------------------- one-time */

/**
 * Run once from the script editor, signed in as the account that owns the
 * sheet (Gauntlet's): remembers the sheet, lays out the tabs, seeds the
 * email templates (unapproved) and schedules the run for Mondays 7-8am.
 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  if (!props.getProperty('BRIDGE_SECRET')) props.setProperty('BRIDGE_SECRET', Utilities.getUuid() + Utilities.getUuid());
  tab_(ss, TABS.log, LOG_HEAD);
  tab_(ss, TABS.runs, ['Run at', 'For date', 'New', 'Dropped off', 'Drafts made', 'Seconds', 'Run by', 'Error']);
  tab_(ss, TABS.drafts, DRAFT_HEAD);
  seedTemplates_(ss);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runRetention') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runRetention').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  return 'Scheduled for Mondays 7-8am. BRIDGE_SECRET is in Script Properties: copy it into the coach app as RETENTION_SECRET.';
}
