CREATE TABLE IF NOT EXISTS agent_test_booking (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  session_id TEXT NOT NULL,
  pending_key TEXT NOT NULL,
  lead_id TEXT NOT NULL DEFAULT '',
  ghl_id TEXT NOT NULL DEFAULT '',
  contact_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  service TEXT NOT NULL,
  purpose TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  last_http INTEGER NOT NULL DEFAULT 0,
  last_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_test_booking_owner ON agent_test_booking(owner, updated_at);
