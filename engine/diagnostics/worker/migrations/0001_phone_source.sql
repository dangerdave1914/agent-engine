-- 2026-12-19: contact phone + where the client came from (public sign-up vs added by David)
ALTER TABLE clients ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN source TEXT NOT NULL DEFAULT 'admin';
CREATE INDEX IF NOT EXISTS idx_log_event ON log (event, at);
