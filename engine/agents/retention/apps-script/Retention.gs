/**
 * Retention agent: the decisions. No network, no sheets — plain functions so
 * they can be tested outside Apps Script (see ../test).
 *
 *   NEW          first-ever checked-in class in the last NEW_WINDOW_DAYS days
 *   DROPPED OFF  was coming in (checked in at least once in the lookback),
 *                but no checked-in class in the last LAPSE_DAYS days
 *
 * A "visit" is a CHECKED-IN reservation. A booking someone never showed up
 * for doesn't count as attending.
 */

var RT_TZ = 'America/Chicago';

/* ---------------------------------------------------------------- helpers */

function rtFirst_(obj) {
  for (var i = 1; i < arguments.length; i++) {
    var v = obj ? obj[arguments[i]] : null;
    if (v !== null && v !== undefined && v !== '') return v;
  }
  return null;
}
function rtText_(v) { return v == null ? '' : typeof v === 'object' ? String(v.name || v.display || '') : String(v); }
function rtRelId_(rec, name) {
  var r = rec && rec.relationships && rec.relationships[name];
  return r && r.data ? r.data.id : null;
}
function rtGymDate_(iso) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: RT_TZ }).format(new Date(iso));
}
function rtGymTime_(iso) {
  return new Intl.DateTimeFormat('en-US', { timeZone: RT_TZ, hour: 'numeric', minute: '2-digit' })
    .format(new Date(iso)).replace(/[  ]/g, ' ');
}
function rtToday_() { return rtGymDate_(new Date().toISOString()); }
function rtAddDays_(iso, n) {
  var d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function rtDaysBetween_(a, b) {
  return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);
}

/** Collapses Mariana Tek's reservation states into in / booked / noshow / cancelled / waitlist. */
function rtStatus_(res) {
  var a = res.attributes || {};
  var s = String(rtFirst_(a, 'status', 'reservation_status') || '').toLowerCase();
  var type = String(rtFirst_(a, 'reservation_type') || '').toLowerCase();
  if (/cancel/.test(s)) return 'cancelled';
  if (/no.?show/.test(s)) return 'noshow';
  if (/check/.test(s) || a.is_checked_in === true || a.check_in_datetime || a.check_in_date) return 'in';
  if (/waitlist|standby/.test(type) || /waitlist|standby/.test(s)) return 'waitlist';
  return 'booked';
}

/** Name and the ways to reach someone, from a Mariana Tek user record. */
function rtContact_(u) {
  u = u || {};
  var first = String(rtFirst_(u, 'first_name', 'firstName') || '').trim();
  var last = String(rtFirst_(u, 'last_name', 'lastName') || '').trim();
  var phone = String(rtFirst_(u, 'phone_number', 'phone', 'mobile_phone', 'cell_phone', 'mobile') || '').trim();
  var optIn = rtFirst_(u, 'marketing_opt_in', 'is_marketing_allowed', 'email_opt_in', 'accepts_marketing');
  return {
    name: (first + ' ' + last).trim() || 'Member',
    first: first,
    phone: phone,
    email: String(rtFirst_(u, 'email') || '').trim(),
    // null = Mariana Tek didn't say. Auto email treats unknown as NO.
    emailOptIn: optIn === true ? true : optIn === false ? false : null,
  };
}

/* ------------------------------------------------------------- the logic */

/**
 * Per member: the dates they checked in, and any upcoming bookings.
 * sessions: [{ id, date, time, name }], reservations: [{ uid, sessionId, status, firstVisit }]
 */
function rtAttendance_(sessions, reservations, today) {
  var byId = {};
  sessions.forEach(function (s) { byId[s.id] = s; });
  var people = {};
  reservations.forEach(function (r) {
    var s = byId[r.sessionId];
    if (!s) return;
    var p = people[r.uid] || (people[r.uid] = { uid: r.uid, visits: [], upcoming: [], firstVisitFlag: false });
    if (s.date <= today && r.status === 'in') {
      p.visits.push({ date: s.date, klass: s.name });
      if (r.firstVisit) p.firstVisitFlag = true;
    } else if (s.date >= today && (r.status === 'booked' || r.status === 'waitlist')) {
      p.upcoming.push({ date: s.date, time: s.time, klass: s.name });
    }
  });
  Object.keys(people).forEach(function (k) {
    var p = people[k];
    p.visits.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    p.upcoming.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    p.firstSeen = p.visits.length ? p.visits[0].date : null;
    p.lastSeen = p.visits.length ? p.visits[p.visits.length - 1].date : null;
  });
  return people;
}

/**
 * Members whose first visit in the lookback falls inside the new window.
 * They're CANDIDATES until their lifetime count confirms it (someone back
 * after three months also has no visit earlier in the lookback).
 */
function rtNewCandidates_(people, today, newWindowDays) {
  var from = rtAddDays_(today, -(newWindowDays - 1));
  return Object.keys(people).map(function (k) { return people[k]; })
    .filter(function (p) { return p.firstSeen && p.firstSeen >= from && p.firstSeen <= today; });
}

/**
 * Confirms candidates. lifetime: { uid: checked-in count } (may be missing).
 * New = lifetime visits are all inside the window (or Mariana Tek flagged
 * the first visit). Returning after a long break is labelled, not dropped.
 */
function rtConfirmNew_(candidates, lifetime) {
  return candidates.map(function (p) {
    var n = lifetime && lifetime[p.uid];
    var inWindow = p.visits.length;
    var isNew = p.firstVisitFlag || (typeof n === 'number' && n <= inWindow);
    return { p: p, kind: isNew ? 'new' : typeof n === 'number' ? 'returning' : 'unconfirmed', lifetime: n == null ? null : n };
  }).filter(function (x) { return x.kind !== 'returning'; });
}

/** Members whose last visit was LAPSE_DAYS or more ago. */
function rtDroppedOff_(people, today, lapseDays) {
  var cutoff = rtAddDays_(today, -lapseDays);
  return Object.keys(people).map(function (k) { return people[k]; })
    .filter(function (p) { return p.lastSeen && p.lastSeen <= cutoff; });
}

/**
 * The whole report from already-fetched data.
 * input: { today, settings, sessions, reservations, users, lifetime, log }
 *   log: { uid: { status, note, by, at } } from the Contact log tab
 */
function rtBuildReport_(input) {
  var st = input.settings, today = input.today;
  var people = rtAttendance_(input.sessions, input.reservations, today);
  var log = input.log || {};

  function row(p, extra) {
    var c = rtContact_(input.users[p.uid]);
    var l = log[p.uid] || {};
    var r = {
      uid: p.uid, name: c.name, first: c.first, phone: c.phone, email: c.email, emailOptIn: c.emailOptIn,
      firstVisit: p.firstSeen, lastVisit: p.lastSeen,
      daysSince: p.lastSeen ? rtDaysBetween_(p.lastSeen, today) : null,
      visitsInLookback: p.visits.length,
      lastClass: p.visits.length ? p.visits[p.visits.length - 1].klass : '',
      nextBooking: p.upcoming[0] || null,
      status: l.status || 'Not contacted', note: l.note || '', updatedBy: l.by || '', updatedAt: l.at || '',
    };
    Object.keys(extra || {}).forEach(function (k) { r[k] = extra[k]; });
    return r;
  }

  var fresh = rtConfirmNew_(rtNewCandidates_(people, today, st.newWindowDays), input.lifetime)
    .map(function (x) { return row(x.p, { confirmed: x.kind === 'new', lifetime: x.lifetime }); })
    .sort(function (a, b) { return a.firstVisit < b.firstVisit ? 1 : -1; });

  var dropped = rtDroppedOff_(people, today, st.lapseDays)
    .map(function (p) { return row(p); })
    // Regulars first: someone who came 12 times and vanished matters more
    // than a one-time drop-in. Then the most recently lapsed.
    .sort(function (a, b) { return b.visitsInLookback - a.visitsInLookback || a.daysSince - b.daysSince; });

  return {
    today: today,
    newSince: rtAddDays_(today, -(st.newWindowDays - 1)),
    lapseCutoff: rtAddDays_(today, -st.lapseDays),
    lookbackFrom: rtAddDays_(today, -st.lookbackDays),
    settings: st,
    counts: { new: fresh.length, dropped: dropped.length,
              droppedBooked: dropped.filter(function (r) { return r.nextBooking; }).length },
    fresh: fresh,
    dropped: dropped,
  };
}

if (typeof module !== 'undefined') {
  module.exports = { rtStatus_: rtStatus_, rtContact_: rtContact_, rtAttendance_: rtAttendance_,
    rtNewCandidates_: rtNewCandidates_, rtConfirmNew_: rtConfirmNew_, rtDroppedOff_: rtDroppedOff_,
    rtBuildReport_: rtBuildReport_, rtAddDays_: rtAddDays_, rtFirst_: rtFirst_, rtText_: rtText_,
    rtRelId_: rtRelId_, rtGymDate_: rtGymDate_, rtGymTime_: rtGymTime_, rtDaysBetween_: rtDaysBetween_ };
}
