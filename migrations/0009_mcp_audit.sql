-- Who changed what through /mcp, with the state a save, publish or delete replaced so it can be restored by hand.
-- A row is written before the tool runs (outcome 'started') and updated with its result. A write the caller was not
-- allowed to make (verified callers only) is a 'denied' row without a snapshot. The Worker prunes before each insert:
-- rows older than 30 days, the oldest snapshots over the size cap, and snapshot-less rows over their own count cap
-- (rows that keep a snapshot are never evicted by the count cap; see docs/deployment.md). version is the post version an
-- 'ok' write produced; pinned marks a snapshot of content this caller did not write itself through an audited write. previous_bytes comes before
-- the large previous_json so reading it does not walk the snapshot's overflow pages.
CREATE TABLE mcp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL, -- shared by all recovery fragments of one call
  at TEXT NOT NULL,
  caller TEXT NOT NULL,
  origin TEXT CHECK(origin IS NULL OR origin IN ('login','mcp','dev')),
  scope TEXT NOT NULL,
  tool TEXT NOT NULL,
  post_id TEXT,
  outcome TEXT NOT NULL CHECK(outcome IN ('started','ok','failed','denied')),
  note TEXT,
  version TEXT,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  previous_bytes INTEGER NOT NULL DEFAULT 0,
  previous_json TEXT CHECK(previous_json IS NULL OR json_valid(previous_json))
);
CREATE INDEX mcp_audit_operation ON mcp_audit(operation_id);
CREATE INDEX mcp_audit_at ON mcp_audit(at);
CREATE INDEX mcp_audit_post ON mcp_audit(post_id, at);
CREATE INDEX mcp_audit_outcome ON mcp_audit(outcome, id);
CREATE INDEX mcp_audit_snapshot ON mcp_audit(caller, pinned) WHERE previous_json IS NOT NULL;
CREATE INDEX mcp_audit_version ON mcp_audit(post_id, caller, version);
