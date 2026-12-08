CREATE TABLE IF NOT EXISTS agent_activity (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  event_id TEXT NOT NULL,
  at TEXT NOT NULL,
  summary_json TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_activity_scope ON agent_activity(scope, at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS agent_activity_event ON agent_activity(scope, event_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS agent_activity_detail (
  id TEXT PRIMARY KEY,
  detail_json TEXT NOT NULL
);
