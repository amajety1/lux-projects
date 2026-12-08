// Session rows live outside cache, attention_queue, and the inbox feed.
// Keep this statement identical to drizzle/0006_agent_test_session.sql.
export const AGENT_TEST_TABLE = `CREATE TABLE IF NOT EXISTS agent_test_session (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires TEXT NOT NULL,
  state_json TEXT NOT NULL
)`;

export async function ensureAgentTestTable(db) {
 await db.prepare(AGENT_TEST_TABLE).run();
 await db.prepare('CREATE INDEX IF NOT EXISTS agent_test_session_owner ON agent_test_session(owner, expires)').run();
}
