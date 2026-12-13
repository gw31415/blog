import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { sqliteAdapter } from "../../tests/helpers/database";
import { EMPTY_DOCUMENT } from "../content/document";
import { ToolError } from "../webmcp/catalog";
import {
  AUDIT_CALLER_PINNED_BYTES,
  AUDIT_ROW_COST_BYTES,
  beginAudit,
  failedAudit,
  finishAudit,
  previousState,
  type AuditCaller,
} from "./mcp-audit";
import { findPost, type Post } from "./posts";

vi.mock("./posts", () => ({ findPost: vi.fn() }));

const now = new Date("2026-09-10T00:00:00Z");
const writer: AuditCaller = { caller: "editor", origin: "mcp", scope: "draft-write" };
const owner: AuditCaller = { caller: "editor", origin: "login", scope: "admin" };
const draft: Post = {
  id: "01ARZ3NDEKTSV4RRFFQ69G5001",
  has_draft: true,
  status: "published",
  canonical_alias: null,
  format_version: 1,
  body_format: "tiptap-json",
  content_schema_version: 1,
  title: "改訂版",
  subtitle: null,
  description: null,
  tags: [],
  created_at: "2026-09-01",
  updated_at: "2026-09-02",
  published_at: "2026-09-01",
  body: EMPTY_DOCUMENT,
  editing_state: null,
};
const input = { identifier: draft.id, expectedVersion: draft.updated_at };

let sql: DatabaseSync;
function auditDatabase() {
  sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE mcp_audit (
    id INTEGER PRIMARY KEY, at, caller, origin, scope, tool, post_id, outcome, note,
    version, pinned, previous_bytes, previous_json
  )`);
  return sqliteAdapter(sql);
}
afterEach(() => {
  sql.close();
  vi.mocked(findPost).mockReset();
});

it("pins owner revisions and treats only the same origin, scope and caller as the writer", async () => {
  const db = auditDatabase();
  let current = draft;
  async function save(who: AuditCaller, next: string) {
    vi.mocked(findPost).mockResolvedValueOnce(current);
    const previous = await previousState(db, "save_draft", {
      identifier: draft.id,
      expectedVersion: current.updated_at,
      title: next,
    });
    const ids = await beginAudit(db, who, "save_draft", previous, now);
    await finishAudit(db, ids, { outcome: "ok", version: next });
    current = { ...current, title: next, updated_at: next };
  }
  await save(owner, "2026-09-03");
  await save(owner, "2026-09-04");
  await save({ ...writer, scope: "admin" }, "2026-09-05");
  await save(writer, "2026-09-06");
  await save(writer, "2026-09-07");
  await save({ ...writer, caller: "reviewer" }, "2026-09-08");
  expect(
    sql
      .prepare("SELECT pinned FROM mcp_audit ORDER BY id")
      .all()
      .map((row) => row.pinned),
  ).toEqual([1, 1, 1, 1, 0, 1]);
});

it("counts pinned bytes across MCP scopes separately from the owner's history", async () => {
  const db = auditDatabase();
  vi.mocked(findPost).mockResolvedValueOnce(draft);
  const previous = await previousState(db, "save_draft", { ...input, title: "新版" });
  const cost = previous.snapshots[0].bytes + AUDIT_ROW_COST_BYTES;
  // 過去の固定分は出所ごとに合計値だけを置く。
  const seed = sql.prepare(`INSERT INTO mcp_audit
    (at,caller,origin,scope,tool,outcome,pinned,previous_bytes,previous_json)
    VALUES(?,?,?,'admin','save_draft','ok',1,?,'{}')`);
  seed.run(now.toISOString(), owner.caller, owner.origin, cost);
  seed.run(
    now.toISOString(),
    writer.caller,
    writer.origin,
    AUDIT_CALLER_PINNED_BYTES - cost - AUDIT_ROW_COST_BYTES,
  );
  const ids = await beginAudit(db, writer, "save_draft", previous, now);
  await finishAudit(db, ids, { outcome: "ok", version: "2026-09-03" });
  const other = { ...draft, id: "01ARZ3NDEKTSV4RRFFQ69G5002" };
  vi.mocked(findPost).mockResolvedValueOnce(other);
  const next = await previousState(db, "save_draft", {
    ...input,
    identifier: other.id,
    title: "新版",
  });
  await expect(beginAudit(db, writer, "save_draft", next, now)).rejects.toMatchObject({
    code: "AUDIT_UNAVAILABLE",
  });
  expect(sql.prepare("SELECT COUNT(*) AS n FROM mcp_audit").get()?.n).toBe(3);
});

it("retains a pinned snapshot through 30 days and expires it on the next write after that", async () => {
  const db = auditDatabase();
  vi.mocked(findPost).mockResolvedValueOnce(draft);
  const previous = await previousState(db, "save_draft", { ...input, title: "新版" });
  const ids = await beginAudit(db, owner, "save_draft", previous, now);
  await finishAudit(db, ids, { outcome: "ok", version: "2026-09-10" });
  const pinned = sql.prepare("SELECT previous_json FROM mcp_audit WHERE pinned=1");
  const created = await previousState(db, "create_draft", {});
  await beginAudit(db, writer, "create_draft", created, new Date("2026-10-10T00:00:00.000Z"));
  expect(pinned.get()?.previous_json).toBe(previous.snapshots[0].json);
  await beginAudit(db, writer, "create_draft", created, new Date("2026-10-10T00:00:00.001Z"));
  expect(pinned.get()).toBeUndefined();
});

it.each(["publish_saved_post", "delete_post"])(
  "requires the base beneath a draft for %s",
  async (tool) => {
    const db = auditDatabase();
    vi.mocked(findPost).mockResolvedValueOnce(draft).mockResolvedValueOnce(null);
    await expect(previousState(db, tool, input)).rejects.toMatchObject({ code: "NOT_FOUND" });
  },
);

it("keeps a read failure distinct from a missing post or an audit write failure", async () => {
  const db = auditDatabase();
  const readError = new Error("read failed");
  vi.mocked(findPost).mockResolvedValueOnce(draft).mockRejectedValueOnce(readError);
  await expect(previousState(db, "publish_saved_post", input)).rejects.toBe(readError);
});

it("releases a snapshot only for a known pre-write failure", async () => {
  const db = auditDatabase();
  vi.mocked(findPost).mockResolvedValueOnce(draft);
  const previous = await previousState(db, "save_draft", { ...input, title: "新版" });
  for (const error of [
    new ToolError("CONFLICT", "版違い"),
    new Error("write failed"),
    new ToolError("FAILED", "失敗"),
  ]) {
    const ids = await beginAudit(db, writer, "save_draft", previous, now);
    await finishAudit(db, ids, failedAudit(error));
  }
  expect(sql.prepare("SELECT note,previous_bytes FROM mcp_audit ORDER BY id").all()).toEqual([
    { note: "CONFLICT", previous_bytes: 0 },
    { note: "FAILED", previous_bytes: previous.snapshots[0].bytes },
    { note: "FAILED", previous_bytes: previous.snapshots[0].bytes },
  ]);
});
