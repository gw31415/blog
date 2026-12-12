import { isRecord } from "../content/record";
import { findPost, type Post } from "./posts";

/** 監査の行を残す日数。行を足すたびに、これより古い行を消す。 */
export const AUDIT_RETENTION_DAYS = 30;
/** previous_json の上限（バイト）。D1 の1行の上限（2MB）に収める。 */
const PREVIOUS_MAX_BYTES = 1_800_000;
/** 上書き・削除の前に残す状態。editing_state は編集画面の中間状態なので含めない。 */
function snapshot(post: Post) {
  const { editing_state: _editing, ...saved } = post;
  return saved;
}
/**
 * save_draft と delete_post が置き換える前の保存済みの状態（JSON）。手で戻すために残す。
 * editable は作業下書きを重ねた内容（get_draft と同じ）。削除では作業下書きの下にある記事本体も base に残す。
 * 大きすぎるときは base を落とし、それでも収まらなければ残さない（null）。
 */
export async function previousState(
  db: D1Database,
  tool: string,
  args: unknown,
): Promise<string | null> {
  if (tool !== "save_draft" && tool !== "delete_post") return null;
  if (!isRecord(args) || typeof args.identifier !== "string") return null;
  const editable = await findPost(db, args.identifier, true);
  if (!editable) return null;
  const candidates: unknown[] = [];
  if (tool === "delete_post" && editable.has_draft) {
    const base = await findPost(db, editable.id, false);
    if (base) candidates.push({ editable: snapshot(editable), base: snapshot(base) });
  }
  candidates.push({ editable: snapshot(editable) });
  const encoder = new TextEncoder();
  for (const candidate of candidates) {
    const text = JSON.stringify(candidate);
    if (encoder.encode(text).byteLength <= PREVIOUS_MAX_BYTES) return text;
  }
  console.warn("MCP audit: previous state is too large to keep", tool, editable.id);
  return null;
}
export interface AuditEntry {
  caller: string;
  tool: string;
  postId: string | null;
  previous: string | null;
}
/** 監査の行を足し、保持期間を過ぎた行を同じバッチで消す。 */
export async function recordAudit(db: D1Database, entry: AuditEntry, now = new Date()) {
  const cutoff = new Date(now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
  await db.batch([
    db
      .prepare("INSERT INTO mcp_audit(at,caller,tool,post_id,previous_json) VALUES(?,?,?,?,?)")
      .bind(now.toISOString(), entry.caller, entry.tool, entry.postId, entry.previous),
    db.prepare("DELETE FROM mcp_audit WHERE at<?").bind(cutoff),
  ]);
}
