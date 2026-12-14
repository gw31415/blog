import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { sqliteAdapter } from "../../tests/helpers/database";
import { EMPTY_DOCUMENT } from "../content/document";
import { ToolError } from "../webmcp/catalog";
import {
  AUDIT_CALLER_PINNED_BYTES,
  AUDIT_MAX_SNAPSHOT_BYTES,
  AUDIT_MAX_ROWS,
  finishSuccessfulAudit,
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
  // 同じコメント除去・改行変換を通した実際のDDLで検証する。
  sql.exec(
    readFileSync("migrations/0009_mcp_audit.sql", "utf8")
      .replace(/^--.*$/gm, "")
      .replace(/\n/g, " "),
  );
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
    (operation_id,at,caller,origin,scope,tool,outcome,pinned,previous_bytes,previous_json)
    VALUES(?,?,?,?,'admin','save_draft','ok',1,?,'{}')`);
  seed.run("owner", now.toISOString(), owner.caller, owner.origin, cost);
  seed.run(
    "writer",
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

const recovery = {
  postId: draft.id,
  snapshots: [{ base: { title: "公開版" } }, { editable: { title: "改訂版" } }].map((part) => {
    const json = JSON.stringify(part);
    return { json, bytes: new TextEncoder().encode(json).length, note: null };
  }),
};
it("keeps or prunes the complete deletion history in newest operation order", async () => {
  const db = auditDatabase();
  const first = await beginAudit(db, owner, "delete_post", recovery, now);
  await finishAudit(db, first, { outcome: "ok" });
  const second = await beginAudit(db, owner, "delete_post", recovery, now);
  const result = { deleted: draft.id };
  expect(await finishSuccessfulAudit(db, second, result, true)).toBe(result);
  const history = sql.prepare("SELECT operation_id,previous_json FROM mcp_audit ORDER BY id");
  expect(sql.prepare("SELECT COUNT(*) AS n FROM mcp_audit WHERE outcome='ok'").get()?.n).toBe(4);
  const rows = history.all();
  expect(rows[0].operation_id).toBe(rows[1].operation_id);
  expect(rows[2].operation_id).toBe(rows[3].operation_id);
  expect(rows[0].operation_id).not.toBe(rows[2].operation_id);
  // 既存の履歴の容量を集計値で表し、古い操作の片方だけが入る残量にする。
  sql
    .prepare("UPDATE mcp_audit SET previous_bytes=? WHERE id=?")
    .run(AUDIT_MAX_SNAPSHOT_BYTES - 4 * AUDIT_ROW_COST_BYTES, second[0]);
  await beginAudit(db, owner, "cleanup_unused_images", { postId: null, snapshots: [] }, now);
  expect(
    history
      .all()
      .slice(0, 4)
      .map((row) => row.previous_json),
  ).toEqual([null, null, ...recovery.snapshots.map((part) => part.json)]);
});
it("reports a completed write when only part of the audit is available", async () => {
  const db = auditDatabase();
  const ids = await beginAudit(db, owner, "delete_post", recovery, now);
  sql.prepare("DELETE FROM mcp_audit WHERE id=?").run(ids[1]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = await finishSuccessfulAudit(
      db,
      ids,
      { deleted: draft.id, warning: "画像整理は保留" },
      true,
    );
    expect(result).toMatchObject({
      deleted: draft.id,
      auditRecorded: false,
      warning: expect.stringMatching(/画像整理は保留.*成功.*未完了.*再実行しない/),
    });
    expect(sql.prepare("SELECT outcome,previous_json FROM mcp_audit").get()).toEqual({
      outcome: "started",
      previous_json: recovery.snapshots[0].json,
    });
  } finally {
    log.mockRestore();
  }
});

it("preserves both started records when the final update is unavailable", async () => {
  const db = auditDatabase();
  const ids = await beginAudit(db, owner, "delete_post", recovery, now);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(db, "prepare").mockImplementationOnce(() => {
    throw new Error("update unavailable");
  });
  try {
    expect(await finishSuccessfulAudit(db, ids, { deleted: draft.id }, true)).toMatchObject({
      deleted: draft.id,
      auditRecorded: false,
      warning: expect.stringContaining("成功"),
    });
    expect(sql.prepare("SELECT outcome,previous_json FROM mcp_audit ORDER BY id").all()).toEqual(
      recovery.snapshots.map((part) => ({ outcome: "started", previous_json: part.json })),
    );
  } finally {
    log.mockRestore();
  }
});

const groupCost = recovery.snapshots.reduce(
  (total, part) => total + part.bytes + AUDIT_ROW_COST_BYTES,
  0,
);
it("reserves every started fragment through the retention boundary and expires them together", async () => {
  const db = auditDatabase();
  const start = (at: Date) => beginAudit(db, owner, "delete_post", recovery, at, groupCost);
  await start(now);
  await expect(start(new Date("2026-10-10T00:00:00Z"))).rejects.toMatchObject({
    code: "AUDIT_UNAVAILABLE",
  });
  expect(sql.prepare("SELECT outcome,previous_json FROM mcp_audit ORDER BY id").all()).toEqual(
    recovery.snapshots.map((part) => ({ outcome: "started", previous_json: part.json })),
  );
  const next = await start(new Date("2026-10-10T00:00:00.001Z"));
  expect(sql.prepare("SELECT id FROM mcp_audit ORDER BY id").all()).toEqual(
    next.map((id) => ({ id })),
  );
});

it("admits whole operations when two writers finish pruning before either batch runs", async () => {
  const db = auditDatabase();
  // D1 serializes write transactions. Hold both at admission, then run each SQLite batch in turn.
  const batch = db.batch.bind(db);
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  db.batch = async <T>(statements: D1PreparedStatement[]) => {
    if (first) {
      first = false;
      await ready;
      return batch<T>(statements);
    }
    try {
      return await batch<T>(statements);
    } finally {
      release();
    }
  };
  const calls = await Promise.allSettled(
    [owner, { ...owner, caller: "second" }].map((who) =>
      beginAudit(db, who, "delete_post", recovery, now, groupCost * 2 - 1),
    ),
  );
  expect(calls.filter((call) => call.status === "fulfilled")).toHaveLength(1);
  expect(calls.find((call) => call.status === "rejected")).toMatchObject({
    reason: { code: "AUDIT_UNAVAILABLE" },
  });
  expect(sql.prepare("SELECT previous_json FROM mcp_audit ORDER BY id").all()).toEqual(
    recovery.snapshots.map((part) => ({ previous_json: part.json })),
  );
});

it("counts completed owner history and protects a started draft even during higher priority admission", async () => {
  const db = auditDatabase();
  vi.mocked(findPost).mockResolvedValueOnce(draft);
  const previous = await previousState(db, "save_draft", { ...input, title: "新版" });
  const cost = previous.snapshots[0].bytes + AUDIT_ROW_COST_BYTES;
  const budget = groupCost + cost - 1;
  const ids = await beginAudit(db, owner, "save_draft", previous, now, budget);
  await expect(beginAudit(db, owner, "delete_post", recovery, now, budget)).rejects.toMatchObject({
    code: "AUDIT_UNAVAILABLE",
  });
  const result = { id: draft.id, version: "v2" };
  expect(await finishSuccessfulAudit(db, ids, result, true)).toBe(result);
  await expect(beginAudit(db, writer, "save_draft", previous, now, cost)).rejects.toMatchObject({
    code: "AUDIT_UNAVAILABLE",
  });
  expect(sql.prepare("SELECT previous_json FROM mcp_audit").get()?.previous_json).toBe(
    previous.snapshots[0].json,
  );
  expect(await beginAudit(db, owner, "delete_post", recovery, now, budget)).toHaveLength(2);
  expect(
    sql.prepare("SELECT previous_json FROM mcp_audit ORDER BY id").get()?.previous_json,
  ).toBeNull();
});

it("reports incomplete history if the rows remain without the expected recovery data", async () => {
  const db = auditDatabase();
  const ids = await beginAudit(db, owner, "delete_post", recovery, now);
  sql.prepare("UPDATE mcp_audit SET previous_json=NULL,previous_bytes=0 WHERE id=?").run(ids[0]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await finishSuccessfulAudit(db, ids, { deleted: draft.id }, true)).toMatchObject({
      deleted: draft.id,
      auditRecorded: false,
      warning: expect.stringContaining("再実行しない"),
    });
    expect(sql.prepare("SELECT DISTINCT outcome FROM mcp_audit").all()).toEqual([
      { outcome: "started" },
    ]);
  } finally {
    log.mockRestore();
  }
});

const variantBody = (...ids: string[]) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: ids.map((id) => ({ type: "image", attrs: { src: "/images/variants/" + id } })),
    },
  ],
});

it("records only known ready variant associations for each stored revision", async () => {
  const db = auditDatabase();
  sql.exec(`CREATE TABLE media_variants(id,original_id,state);
    INSERT INTO media_variants VALUES ('a','one','ready'),('b','two','ready'),('c','three','ready')`);
  vi.mocked(findPost)
    .mockResolvedValueOnce({ ...draft, body: variantBody("b", "a", "b") })
    .mockResolvedValueOnce({ ...draft, body: variantBody("c", "legacy") });
  const previous = await previousState(db, "delete_post", input);
  const [part] = previous.snapshots;
  const revision = JSON.parse(part.json!);
  expect(revision.editable.variantOriginals).toEqual({ a: "one", b: "two" });
  expect(revision.base.variantOriginals).toEqual({ c: "three" });
  expect(part.bytes).toBe(new TextEncoder().encode(part.json!).byteLength);
  vi.mocked(findPost).mockResolvedValueOnce({ ...draft, body: variantBody("legacy") });
  const legacy = await previousState(db, "save_draft", { ...input, title: "改訂" });
  expect(JSON.parse(legacy.snapshots[0].json!).editable.variantOriginals).toEqual({});
});

it("keeps an active bare row and removes both rows of a completed group at the count boundary", async () => {
  const db = auditDatabase();
  const bare = { postId: null, snapshots: [] };
  const active = await beginAudit(db, owner, "cleanup_unused_images", bare, now);
  const split = await beginAudit(db, owner, "delete_post", recovery, now);
  await finishAudit(db, split, { outcome: "failed", dropSnapshot: true });
  const insert = sql.prepare(`INSERT INTO mcp_audit(operation_id,at,caller,scope,tool,outcome)
    VALUES (?,?,'editor','admin','cleanup_unused_images','ok')`);
  for (let i = 0; i < AUDIT_MAX_ROWS - 3; i++) insert.run(String(i), now.toISOString());
  await beginAudit(db, owner, "cleanup_unused_images", bare, now);
  expect(sql.prepare("SELECT id,outcome FROM mcp_audit ORDER BY id LIMIT 1").get()).toEqual({
    id: active[0],
    outcome: "started",
  });
  expect(sql.prepare("SELECT COUNT(*) AS n FROM mcp_audit WHERE tool='delete_post'").get()?.n).toBe(
    0,
  );
});

it("keeps the draft row budget when a delete makes a draft snapshot bare", async () => {
  const db = auditDatabase();
  const seed = sql.prepare(
    "INSERT INTO mcp_audit(operation_id,at,caller,scope,tool,outcome,previous_bytes,previous_json) VALUES (?,?,'editor','admin','save_draft','ok',?,?)",
  );
  seed.run(
    "old-snapshot",
    now.toISOString(),
    AUDIT_MAX_SNAPSHOT_BYTES - AUDIT_ROW_COST_BYTES,
    "{}",
  );
  for (let i = 0; i < AUDIT_MAX_ROWS; i++) seed.run("draft-" + i, now.toISOString(), 0, null);
  await beginAudit(db, owner, "delete_post", recovery, now);
  expect(
    sql
      .prepare(
        "SELECT COUNT(*) AS n FROM mcp_audit WHERE tool='save_draft' AND previous_json IS NULL",
      )
      .get()?.n,
  ).toBe(AUDIT_MAX_ROWS);
  expect(
    sql.prepare("SELECT operation_id FROM mcp_audit WHERE operation_id='old-snapshot'").get(),
  ).toBeUndefined();
});
