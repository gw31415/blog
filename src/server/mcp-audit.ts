import { isRecord } from "../content/record";
import type { Input } from "../webmcp/catalog";
import { findPost, type Post } from "./posts";

/** 監査の行を残す日数。行を足す前に、これより古い行を消す。 */
export const AUDIT_RETENTION_DAYS = 30;
/** 拒否以外の行の上限。超えた分は古い順に消す。 */
export const AUDIT_MAX_ROWS = 200;
/** 拒否の行（denied）の上限。拒否の行は拒否の行だけを押し出し、書き込みの記録を消さない。 */
export const AUDIT_MAX_DENIED_ROWS = 100;
/** 直近1分に足す拒否の行の上限。超えた拒否は記録しない（匿名の連打で D1 への書き込みを増やさない）。 */
export const AUDIT_DENIED_PER_MINUTE = 20;
/** previous_json の合計の上限（バイト）。超えた分は古い行の previous_json から消す（行は残す）。 */
export const AUDIT_MAX_SNAPSHOT_BYTES = 50_000_000;
/** 1行の previous_json の上限（バイト）。D1 の1行の上限（2MB）に収める。 */
export const PREVIOUS_MAX_BYTES = 1_800_000;

/** 記録する呼び出し元。origin は資格情報の出所、scope は許した段階。 */
export interface AuditCaller {
  caller: string;
  origin: "login" | "mcp" | "dev" | null;
  scope: string;
}
/** 1行に残す前の状態。json が null のときは note に理由を書く。 */
export interface Snapshot {
  json: string | null;
  bytes: number;
  note: string | null;
}
export interface PreviousState {
  postId: string | null;
  snapshots: Snapshot[];
}
/** 上書き・削除の前に残す状態。editing_state は編集画面の中間状態なので含めない。 */
function saved(post: Post) {
  const { editing_state: _editing, ...rest } = post;
  return rest;
}
const encoder = new TextEncoder();
function encode(value: unknown): Snapshot {
  const json = JSON.stringify(value);
  return { json, bytes: encoder.encode(json).byteLength, note: null };
}
const fits = (snapshot: Snapshot) => snapshot.bytes <= PREVIOUS_MAX_BYTES;
const omitted = (note: string | null): Snapshot => ({ json: null, bytes: 0, note });
/** 省いた項目は変えない。 */
const same = (given: unknown, current: unknown) =>
  given === undefined || JSON.stringify(given) === JSON.stringify(current);
/** save_draft が何も変えないか。比べ方が厳しすぎる分には、前の状態を残すだけで済む。 */
function unchanged(post: Post, input: Input) {
  return (
    same(input.title, post.title) &&
    same(input.subtitle, post.subtitle) &&
    same(input.description, post.description) &&
    same(input.tags, post.tags) &&
    same(input.alias, post.canonical_alias) &&
    same(input.body, post.body) &&
    (input.publishedAt === undefined || input.publishedAt === post.published_at?.slice(0, 10))
  );
}
/**
 * 削除の前の状態。作業下書きがあれば、その下の記事本体（公開中の記事）も base に残す。
 * 1行に収まらなければ2行に分け、それでも収まらないものは落とす。落とすときは公開中の記事（base）を優先して残す。
 */
function deleteSnapshots(editable: Post, base: Post | null): Snapshot[] {
  const draft = encode({ editable: saved(editable) });
  if (!base) return [fits(draft) ? draft : omitted("snapshot too large")];
  const both = encode({ editable: saved(editable), base: saved(base) });
  if (fits(both)) return [both];
  const published = encode({ base: saved(base) });
  if (fits(published) && fits(draft)) return [published, draft];
  if (fits(published)) return [{ ...published, note: "editable too large" }];
  if (fits(draft)) return [{ ...draft, note: "base too large" }];
  return [omitted("snapshot too large")];
}
/**
 * 書き込む前の保存済みの状態。手で戻すために mcp_audit に残す。入力は検証済み（catalog の validateInput）。
 * - save_draft: 作業下書きを重ねた内容（get_draft と同じ）を editable に残す。何も変えない保存は残さない。
 * - publish_saved_post: 公開で置き換わる記事本体を base に残す。
 * - delete_post: editable と、作業下書きがあればその下の base。
 * 記事が見つからない・版が違うときは残さない（ツールは NOT_FOUND や CONFLICT で失敗し、何も変えない）。
 * 返す snapshots の1つが1行になる。空なら前の状態を持たない1行にする。
 */
export async function previousState(
  db: D1Database,
  tool: string,
  input: Input,
): Promise<PreviousState> {
  if (tool !== "save_draft" && tool !== "publish_saved_post" && tool !== "delete_post")
    return { postId: null, snapshots: [] };
  if (typeof input.identifier !== "string") return { postId: null, snapshots: [] };
  const editable = await findPost(db, input.identifier, true);
  if (!editable) return { postId: null, snapshots: [omitted("not found")] };
  const postId = editable.id;
  if (editable.updated_at !== input.expectedVersion)
    return { postId, snapshots: [omitted("version mismatch")] };
  if (tool === "save_draft") {
    if (unchanged(editable, input)) return { postId, snapshots: [omitted("unchanged")] };
    const draft = encode({ editable: saved(editable) });
    return { postId, snapshots: [fits(draft) ? draft : omitted("snapshot too large")] };
  }
  const base = editable.has_draft ? await findPost(db, postId, false) : null;
  if (tool === "publish_saved_post") {
    // 作業下書きが無ければ、作業下書きを重ねた内容が記事本体そのもの。
    const published = encode({ base: saved(base ?? editable) });
    return { postId, snapshots: [fits(published) ? published : omitted("snapshot too large")] };
  }
  return { postId, snapshots: deleteSnapshots(editable, base) };
}
const cutoff = (now: Date) =>
  new Date(now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
/**
 * 足す前に、保持期間・行数・前の状態の合計の上限を超える分を消す。挿入とは別の文で実行し、
 * 消せなくても記録は足す（記録を残すことを優先する）。
 */
async function prune(db: D1Database, rows: number, bytes: number, now: Date) {
  try {
    await db.prepare("DELETE FROM mcp_audit WHERE at<?").bind(cutoff(now)).run();
    await db
      .prepare(
        "DELETE FROM mcp_audit WHERE outcome<>'denied' AND id NOT IN (SELECT id FROM mcp_audit WHERE outcome<>'denied' ORDER BY id DESC LIMIT ?)",
      )
      .bind(Math.max(AUDIT_MAX_ROWS - rows, 0))
      .run();
    await db
      .prepare(
        "UPDATE mcp_audit SET previous_json=NULL,previous_bytes=0,note=COALESCE(note||'; ','')||'snapshot pruned' WHERE id IN (SELECT id FROM (SELECT id,SUM(previous_bytes) OVER (ORDER BY id DESC) AS total FROM mcp_audit WHERE previous_bytes>0) WHERE total>?)",
      )
      .bind(Math.max(AUDIT_MAX_SNAPSHOT_BYTES - bytes, 0))
      .run();
  } catch (error) {
    console.error("MCP audit prune failed", error);
  }
}
/**
 * ツールを実行する前に記録する（outcome は started）。返す id を finishAudit に渡して結果を書く。
 * 前の状態が複数あれば1つずつ行にし、1つの文で足す（一部だけ残ることはない）。
 */
export async function beginAudit(
  db: D1Database,
  who: AuditCaller,
  tool: string,
  previous: PreviousState,
  now = new Date(),
): Promise<number[]> {
  const snapshots = previous.snapshots.length ? previous.snapshots : [omitted(null)];
  const bytes = snapshots.reduce((total, snapshot) => total + snapshot.bytes, 0);
  await prune(db, snapshots.length, bytes, now);
  const { results } = await db
    .prepare(
      `INSERT INTO mcp_audit(at,caller,origin,scope,tool,post_id,outcome,note,previous_json,previous_bytes) VALUES${snapshots.map(() => "(?,?,?,?,?,?,'started',?,?,?)").join(",")} RETURNING id`,
    )
    .bind(
      ...snapshots.flatMap((snapshot) => [
        now.toISOString(),
        who.caller,
        who.origin,
        who.scope,
        tool,
        previous.postId,
        snapshot.note,
        snapshot.json,
        snapshot.bytes,
      ]),
    )
    .all<{ id: number }>();
  if (results.length !== snapshots.length) throw new Error("MCP audit rows were not returned");
  return results.map((row) => row.id);
}
export interface AuditResult {
  outcome: "ok" | "failed";
  postId?: string | null;
  note?: string | null;
  /** 何も変えずに失敗したと分かっているときは、前の状態を消して上限の枠を空ける。 */
  dropSnapshot?: boolean;
}
/** beginAudit の行に結果を書く。 */
export async function finishAudit(db: D1Database, ids: number[], result: AuditResult) {
  const note = result.note ?? null;
  await db
    .prepare(
      `UPDATE mcp_audit SET outcome=?,post_id=COALESCE(?,post_id),note=CASE WHEN ? IS NULL THEN note WHEN note IS NULL THEN ? ELSE note||'; '||? END${result.dropSnapshot ? ",previous_json=NULL,previous_bytes=0" : ""} WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .bind(result.outcome, result.postId ?? null, note, note, note, JSON.stringify(ids))
    .run();
}
/**
 * 断った書き込みの試み（UNAUTHORIZED・FORBIDDEN）を前の状態なしで記録する。直近1分の拒否が上限に達していれば記録せず false。
 * 拒否の行は拒否の行の上限だけで押し出す。
 */
export async function recordDenied(
  db: D1Database,
  who: AuditCaller,
  tool: string,
  code: string,
  now = new Date(),
): Promise<boolean> {
  const recent = await db
    .prepare("SELECT COUNT(*) AS n FROM mcp_audit WHERE outcome='denied' AND at>?")
    .bind(new Date(now.getTime() - 60_000).toISOString())
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= AUDIT_DENIED_PER_MINUTE) return false;
  try {
    await db.prepare("DELETE FROM mcp_audit WHERE at<?").bind(cutoff(now)).run();
    await db
      .prepare(
        "DELETE FROM mcp_audit WHERE outcome='denied' AND id NOT IN (SELECT id FROM mcp_audit WHERE outcome='denied' ORDER BY id DESC LIMIT ?)",
      )
      .bind(AUDIT_MAX_DENIED_ROWS - 1)
      .run();
  } catch (error) {
    console.error("MCP audit prune failed", error);
  }
  await db
    .prepare(
      "INSERT INTO mcp_audit(at,caller,origin,scope,tool,outcome,note) VALUES(?,?,?,?,?,'denied',?)",
    )
    .bind(now.toISOString(), who.caller, who.origin, who.scope, tool, code)
    .run();
  return true;
}
/** 結果から記事のIDを取り出す（create_draft・save_draft・publish_saved_post は id、delete_post は deleted）。 */
export function resultPostId(result: unknown): string | null {
  if (!isRecord(result)) return null;
  if (typeof result.id === "string") return result.id;
  return typeof result.deleted === "string" ? result.deleted : null;
}
