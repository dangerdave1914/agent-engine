-- Client intake database (Cloudflare D1). Safe to re-run.
CREATE TABLE IF NOT EXISTS clients (
  slug      TEXT PRIMARY KEY,
  token     TEXT NOT NULL UNIQUE,
  name      TEXT NOT NULL,
  business  TEXT NOT NULL DEFAULT '',
  email     TEXT NOT NULL DEFAULT '',
  phone     TEXT NOT NULL DEFAULT '',
  source    TEXT NOT NULL DEFAULT 'admin',  -- admin | self (signed up on the public page)
  repo      TEXT NOT NULL DEFAULT '',
  checklist TEXT NOT NULL,           -- the checklist JSON
  status    TEXT NOT NULL,           -- JSON map: stage id -> locked | open | submitted
  notes     TEXT NOT NULL DEFAULT '',
  created   TEXT NOT NULL,
  updated   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS responses (
  slug        TEXT NOT NULL,
  stage       TEXT NOT NULL,
  question_id TEXT NOT NULL,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  saved_at    TEXT NOT NULL,
  submitted   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (slug, question_id)
);

CREATE TABLE IF NOT EXISTS requests (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  slug    TEXT NOT NULL,
  at      TEXT NOT NULL,
  request TEXT NOT NULL,
  urgency TEXT NOT NULL,
  status  TEXT NOT NULL DEFAULT 'new'
);

CREATE TABLE IF NOT EXISTS log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  slug   TEXT NOT NULL,
  at     TEXT NOT NULL,
  event  TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_requests_slug ON requests (slug);
CREATE INDEX IF NOT EXISTS idx_log_slug ON log (slug);
CREATE INDEX IF NOT EXISTS idx_log_event ON log (event, at);
