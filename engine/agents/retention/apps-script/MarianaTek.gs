/**
 * Mariana Tek connector (read-only) for the retention agent.
 *
 * Script Properties (Project Settings -> Script Properties):
 *   MT_API_KEY     Admin API key. Ask Mariana Tek for a READ-ONLY key for this.
 *   MT_SUBDOMAIN   e.g. "gauntletfitness" (gauntletfitness.marianatek.com)
 *   MT_LOCATION    location id, e.g. 48717
 *
 * Mariana Tek's Admin API speaks JSON:API. Field names are read defensively
 * (several spellings tried) because they were learned from the Gauntlet Coach
 * app's probe, not from a published schema. Nothing here writes.
 */

var MT_MAX_PAGES = 20;
var MT_BATCH = 15;        // parallel requests per UrlFetchApp.fetchAll batch

function mtConfig_() {
  var p = PropertiesService.getScriptProperties();
  var key = p.getProperty('MT_API_KEY');
  if (!key) throw new Error('MT_API_KEY is not set in Script Properties.');
  var sub = (p.getProperty('MT_SUBDOMAIN') || '').trim();
  if (!sub) throw new Error('MT_SUBDOMAIN is not set in Script Properties.');
  return { key: key, base: 'https://' + sub + '.marianatek.com/api',
           location: String(p.getProperty('MT_LOCATION') || '').trim() };
}

function mtUrl_(cfg, path, params) {
  var q = [];
  Object.keys(params || {}).forEach(function (k) {
    var v = params[k];
    if (v !== null && v !== undefined && v !== '') q.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  });
  return cfg.base + path + (q.length ? '?' + q.join('&') : '');
}

function mtRequest_(cfg, url) {
  return { url: url, method: 'get', muteHttpExceptions: true,
           headers: { Authorization: 'Bearer ' + cfg.key, Accept: 'application/vnd.api+json' } };
}

function mtParse_(res, url) {
  var code = res.getResponseCode();
  if (code >= 300) {
    var hint = code === 401 ? ' (key rejected: check MT_API_KEY)'
      : code === 403 ? ' (key lacks permission for this endpoint)'
      : code === 429 ? ' (rate limited)' : '';
    throw new Error('Mariana Tek ' + code + ' on ' + url.replace(/^https:\/\/[^/]+/, '').split('?')[0] + hint);
  }
  return JSON.parse(res.getContentText());
}

/** Many GETs at once, a batch at a time, retrying 429s with backoff. */
function mtFetchMany_(cfg, urls) {
  var out = new Array(urls.length);
  for (var i = 0; i < urls.length; i += MT_BATCH) {
    var idx = [];
    for (var j = i; j < Math.min(i + MT_BATCH, urls.length); j++) idx.push(j);
    for (var attempt = 0; idx.length && attempt < 4; attempt++) {
      if (attempt) Utilities.sleep(1500 * attempt);
      var res = UrlFetchApp.fetchAll(idx.map(function (k) { return mtRequest_(cfg, urls[k]); }));
      var retry = [];
      res.forEach(function (r, n) {
        if (r.getResponseCode() === 429) retry.push(idx[n]);
        else out[idx[n]] = mtParse_(r, urls[idx[n]]);
      });
      idx = retry;
    }
    if (idx.length) throw new Error('Mariana Tek kept rate-limiting; try again in a few minutes.');
  }
  return out;
}

/** One list endpoint, following page numbers until done. */
function mtGetAll_(cfg, path, params) {
  var data = [], included = [];
  var page = 1;
  for (; page <= MT_MAX_PAGES; page++) {
    var p = {}; Object.keys(params || {}).forEach(function (k) { p[k] = params[k]; });
    if (page > 1) p.page = page;
    var body = mtFetchMany_(cfg, [mtUrl_(cfg, path, p)])[0];
    data = data.concat(body.data || []);
    included = included.concat(body.included || []);
    var pg = body.meta && body.meta.pagination;
    if (!pg || !pg.pages || pg.page >= pg.pages || !(body.data || []).length) break;
  }
  return { data: data, included: included };
}

/** All of several list endpoints' first pages in parallel, then any extra pages. */
function mtGetAllMany_(cfg, path, paramsList) {
  var first = mtFetchMany_(cfg, paramsList.map(function (p) { return mtUrl_(cfg, path, p); }));
  return first.map(function (body, i) {
    var data = body.data || [], included = body.included || [];
    var pg = body.meta && body.meta.pagination;
    if (pg && pg.pages && pg.page < pg.pages) {
      var more = [];
      for (var n = pg.page + 1; n <= Math.min(pg.pages, MT_MAX_PAGES); n++) {
        var p = {}; Object.keys(paramsList[i]).forEach(function (k) { p[k] = paramsList[i][k]; });
        p.page = n; more.push(mtUrl_(cfg, path, p));
      }
      mtFetchMany_(cfg, more).forEach(function (b) {
        data = data.concat(b.data || []); included = included.concat(b.included || []);
      });
    }
    return { data: data, included: included };
  });
}

/**
 * Class sessions between two gym-local dates (inclusive), privates left out.
 * -> [{ id, date: 'YYYY-MM-DD', name, cancelled }]
 */
function mtSessions_(cfg, minDate, maxDate, privateRe) {
  var all = mtGetAll_(cfg, '/class_sessions', {
    location: cfg.location, min_date: minDate, max_date: maxDate, page_size: 100 });
  return all.data.map(function (s) {
    var a = s.attributes || {};
    var start = rtFirst_(a, 'start_datetime', 'start');
    var name = rtText_(rtFirst_(a, 'class_type_display', 'class_name', 'name')) || 'Class';
    return { id: String(s.id), date: start ? rtGymDate_(start) : rtFirst_(a, 'start_date'),
             time: start ? rtGymTime_(start) : '', name: name, cancelled: a.is_cancelled === true };
  }).filter(function (s) {
    return s.date && s.date >= minDate && s.date <= maxDate && !s.cancelled && !privateRe.test(s.name);
  });
}

/**
 * Reservations for many sessions, with the member record included.
 * -> { reservations: [{ uid, sessionId, status, firstVisit }], users: { uid: attrs } }
 */
function mtReservationsFor_(cfg, sessions) {
  var lists = mtGetAllMany_(cfg, '/reservations', sessions.map(function (s) {
    return { class_session: s.id, include: 'user', page_size: 100 };
  }));
  var users = {}, out = [];
  lists.forEach(function (l, i) {
    var sid = sessions[i].id;
    l.included.forEach(function (r) { if (r.type === 'users') users[String(r.id)] = r.attributes || {}; });
    l.data.forEach(function (r) {
      var cs = rtRelId_(r, 'class_session');
      if (cs && String(cs) !== sid) return;       // filter didn't hold: skip strays
      var uid = rtRelId_(r, 'user');
      if (!uid) return;                            // guest bookings have no member record
      var a = r.attributes || {};
      out.push({ uid: String(uid), sessionId: sid, status: rtStatus_(r),
                 firstVisit: a.is_first_visit === true || a.is_first_class === true || a.is_first_reservation === true });
    });
  });
  return { reservations: out, users: users };
}

/** Lifetime checked-in class count for a few members (used to confirm "new"). */
function mtLifetimeCounts_(cfg, uids) {
  var lists = mtGetAllMany_(cfg, '/reservations', uids.map(function (u) { return { user: u, page_size: 100 }; }));
  var out = {};
  lists.forEach(function (l, i) {
    out[uids[i]] = l.data.filter(function (r) {
      var u = rtRelId_(r, 'user'); return (!u || String(u) === uids[i]) && rtStatus_(r) === 'in';
    }).length;
  });
  return out;
}
