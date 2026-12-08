CREATE TABLE IF NOT EXISTS agent_test_session (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires TEXT NOT NULL,
  state_json TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_test_session_owner ON agent_test_session(owner, expires);
