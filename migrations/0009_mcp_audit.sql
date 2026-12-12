-- Who changed what through /mcp, with the state a save or delete replaced so it can be restored by hand.
-- The Worker deletes rows older than 30 days whenever it adds one.
CREATE TABLE mcp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  caller TEXT NOT NULL,
  tool TEXT NOT NULL,
  post_id TEXT,
  previous_json TEXT CHECK(previous_json IS NULL OR json_valid(previous_json))
);
CREATE INDEX mcp_audit_at ON mcp_audit(at);
CREATE INDEX mcp_audit_post ON mcp_audit(post_id, at);
