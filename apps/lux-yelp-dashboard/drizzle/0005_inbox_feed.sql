CREATE TABLE IF NOT EXISTS cache_lead (
  lead_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  PRIMARY KEY (lead_id, cache_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cache_lead_key ON cache_lead(cache_key);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_clock (
  lead_id TEXT PRIMARY KEY,
  tick INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_dirty (
  lead_id TEXT PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_guard (
  lead_id TEXT PRIMARY KEY,
  tick INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_summary (
  lead_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  source TEXT NOT NULL,
  revision INTEGER NOT NULL,
  activity_at TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  message_hash TEXT NOT NULL,
  source_tick INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inbox_summary_activity ON inbox_summary(source, activity_at DESC, lead_id DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_message (
  lead_id TEXT NOT NULL,
  message_key TEXT NOT NULL,
  ord INTEGER NOT NULL,
  at TEXT NOT NULL,
  body_json TEXT NOT NULL,
  PRIMARY KEY (lead_id, message_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inbox_message_ord ON inbox_message(lead_id, ord);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_change (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inbox_change_lead ON inbox_change(lead_id, seq);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS follow_up_open (
  cache_key TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  status TEXT NOT NULL,
  due_at TEXT,
  updated TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS follow_up_open_status ON follow_up_open(status, due_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS follow_up_open_lead ON follow_up_open(lead_id, status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS manual_reply_open (
  cache_key TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  status TEXT NOT NULL,
  updated TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS manual_reply_open_status ON manual_reply_open(status, updated);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS feedback_conversation ON feedback(conversation_id);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS cache_touch_insert AFTER INSERT ON cache
WHEN json_valid(NEW.value) AND json_type(NEW.value, '$.leadId') = 'text'
BEGIN
  INSERT INTO cache_lead(lead_id, cache_key) VALUES (json_extract(NEW.value, '$.leadId'), NEW.key)
    ON CONFLICT(lead_id, cache_key) DO NOTHING;
  INSERT INTO inbox_clock(lead_id, tick) VALUES (json_extract(NEW.value, '$.leadId'), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (json_extract(NEW.value, '$.leadId'))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS cache_touch_update AFTER UPDATE ON cache
WHEN json_valid(NEW.value) AND json_type(NEW.value, '$.leadId') = 'text'
BEGIN
  INSERT INTO cache_lead(lead_id, cache_key) VALUES (json_extract(NEW.value, '$.leadId'), NEW.key)
    ON CONFLICT(lead_id, cache_key) DO NOTHING;
  INSERT INTO inbox_clock(lead_id, tick) VALUES (json_extract(NEW.value, '$.leadId'), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (json_extract(NEW.value, '$.leadId'))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS cache_touch_delete AFTER DELETE ON cache
WHEN json_valid(OLD.value) AND json_type(OLD.value, '$.leadId') = 'text'
BEGIN
  DELETE FROM cache_lead WHERE lead_id = json_extract(OLD.value, '$.leadId') AND cache_key = OLD.key;
  INSERT INTO inbox_clock(lead_id, tick) VALUES (json_extract(OLD.value, '$.leadId'), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (json_extract(OLD.value, '$.leadId'))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS follow_up_touch_insert AFTER INSERT ON cache
WHEN NEW.key LIKE 'follow-up:%' AND json_valid(NEW.value)
BEGIN
  INSERT INTO follow_up_open(cache_key, lead_id, status, due_at, updated)
  SELECT NEW.key, json_extract(NEW.value, '$.leadId'), json_extract(NEW.value, '$.status'), json_extract(NEW.value, '$.dueAt'), json_extract(NEW.value, '$.updated')
  WHERE json_extract(NEW.value, '$.status') IN ('scheduled', 'queued', 'sending', 'uncertain')
  ON CONFLICT(cache_key) DO UPDATE SET lead_id = excluded.lead_id, status = excluded.status, due_at = excluded.due_at, updated = excluded.updated;
  DELETE FROM follow_up_open WHERE cache_key = NEW.key AND status NOT IN ('scheduled', 'queued', 'sending', 'uncertain');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS follow_up_touch_update AFTER UPDATE ON cache
WHEN NEW.key LIKE 'follow-up:%' AND json_valid(NEW.value)
BEGIN
  INSERT INTO follow_up_open(cache_key, lead_id, status, due_at, updated)
  SELECT NEW.key, json_extract(NEW.value, '$.leadId'), json_extract(NEW.value, '$.status'), json_extract(NEW.value, '$.dueAt'), json_extract(NEW.value, '$.updated')
  WHERE json_extract(NEW.value, '$.status') IN ('scheduled', 'queued', 'sending', 'uncertain')
  ON CONFLICT(cache_key) DO UPDATE SET lead_id = excluded.lead_id, status = excluded.status, due_at = excluded.due_at, updated = excluded.updated;
  DELETE FROM follow_up_open WHERE cache_key = NEW.key AND status NOT IN ('scheduled', 'queued', 'sending', 'uncertain');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS follow_up_touch_delete AFTER DELETE ON cache
WHEN OLD.key LIKE 'follow-up:%'
BEGIN
  DELETE FROM follow_up_open WHERE cache_key = OLD.key;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS manual_reply_touch_insert AFTER INSERT ON cache
WHEN NEW.key LIKE 'manual-reply:%' AND json_valid(NEW.value)
BEGIN
  INSERT INTO manual_reply_open(cache_key, lead_id, status, updated)
  SELECT NEW.key, json_extract(NEW.value, '$.leadId'), json_extract(NEW.value, '$.status'), json_extract(NEW.value, '$.updated')
  WHERE json_extract(NEW.value, '$.status') IS NOT NULL
  ON CONFLICT(cache_key) DO UPDATE SET lead_id = excluded.lead_id, status = excluded.status, updated = excluded.updated;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS manual_reply_touch_update AFTER UPDATE ON cache
WHEN NEW.key LIKE 'manual-reply:%' AND json_valid(NEW.value)
BEGIN
  INSERT INTO manual_reply_open(cache_key, lead_id, status, updated)
  SELECT NEW.key, json_extract(NEW.value, '$.leadId'), json_extract(NEW.value, '$.status'), json_extract(NEW.value, '$.updated')
  WHERE json_extract(NEW.value, '$.status') IS NOT NULL
  ON CONFLICT(cache_key) DO UPDATE SET lead_id = excluded.lead_id, status = excluded.status, updated = excluded.updated;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS manual_reply_touch_delete AFTER DELETE ON cache
WHEN OLD.key LIKE 'manual-reply:%'
BEGIN
  DELETE FROM manual_reply_open WHERE cache_key = OLD.key;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS attention_touch_insert AFTER INSERT ON attention_queue
WHEN NEW.id LIKE 'yelp:%'
BEGIN
  INSERT INTO inbox_clock(lead_id, tick) VALUES (substr(NEW.id, 6), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (substr(NEW.id, 6))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS attention_touch_update AFTER UPDATE ON attention_queue
WHEN NEW.id LIKE 'yelp:%'
BEGIN
  INSERT INTO inbox_clock(lead_id, tick) VALUES (substr(NEW.id, 6), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (substr(NEW.id, 6))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS feedback_touch_insert AFTER INSERT ON feedback
WHEN NEW.conversation_id LIKE 'yelp:%'
BEGIN
  INSERT INTO inbox_clock(lead_id, tick) VALUES (substr(NEW.conversation_id, 6), 1)
    ON CONFLICT(lead_id) DO UPDATE SET tick = tick + 1;
  INSERT INTO inbox_dirty(lead_id) VALUES (substr(NEW.conversation_id, 6))
    ON CONFLICT(lead_id) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS inbox_guard_check BEFORE INSERT ON inbox_guard
WHEN (SELECT tick FROM inbox_clock WHERE lead_id = NEW.lead_id) IS NOT NULL
  AND (SELECT tick FROM inbox_clock WHERE lead_id = NEW.lead_id) != NEW.tick
BEGIN
  SELECT RAISE(ROLLBACK, 'stale inbox projection');
END;
