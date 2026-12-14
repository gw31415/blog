import { mediaOccurrences } from "../content/media-fold";
import { imageVariantId } from "./media";
import { isRecord } from "../content/record";
import { failure, ToolError, type Input } from "../webmcp/catalog";
import type { Scope } from "./mcp-auth";
import { findPost, type Post } from "./posts";

/** 監査の行を残す日数。行を足す前に、これより古い行を消す。 */
export const AUDIT_RETENTION_DAYS = 30;
/**
 * 前の状態を持たない行（拒否以外）の上限。種類（IRREVERSIBLE_TOOLS かそれ以外）ごとに数え、超えた分は古い順に消す。
 * 前の状態を持つ行はこの上限で消さない（保持期間と合計の上限だけで消す）。失敗や何も変えない呼び出しを重ねても、
 * 手で戻すための記録は押し出されない。
 */
export const AUDIT_MAX_ROWS = 200;
/** 呼び出し元ごとの拒否の行（denied）の上限。拒否の行は同じ呼び出し元の拒否の行だけを押し出す。 */
export const AUDIT_MAX_DENIED_ROWS = 100;
/** 呼び出し元ごとに、直近1分に足す拒否の行の上限。超えた拒否は記録しない。 */
export const AUDIT_DENIED_PER_MINUTE = 20;
/** previous_json の合計の上限（バイト）。超えた分は古い行の previous_json から消す（行は残す）。 */
export const AUDIT_MAX_SNAPSHOT_BYTES = 50_000_000;
/** 合計の上限で数える、前の状態を持つ行1つあたりの手間（バイト）。小さな前の状態で行数を増やせないようにする。 */
export const AUDIT_ROW_COST_BYTES = 1000;
/**
 * 管理者本人以外の呼び出し元1つが、保持期間のうちに足せる固定の前の状態（pinned）の合計（1行ごとの手間を含むバイト）。
 * 固定の前の状態は save_draft などでは押し出さないため、上限を超える保存は記録も実行もせずに断る。
 */
export const AUDIT_CALLER_PINNED_BYTES = 20_000_000;
/** 1行の previous_json の上限（バイト）。D1 の1行の上限（2MB）に収める。 */
export const PREVIOUS_MAX_BYTES = 1_800_000;
/**
 * 前の状態を戻せなくなる操作。記録できなければ実行しない。publish 以上の段階が要るため、draft-write の呼び出しは
 * これらの行を足せない。前の状態の合計が上限を超えたときは、これら以外の行の前の状態から消す。
 */
export const IRREVERSIBLE_TOOLS: readonly string[] = [
  "publish_saved_post",
  "delete_post",
  "cleanup_unused_images",
];
const irreversibleList = IRREVERSIBLE_TOOLS.map((name) => `'${name}'`).join(",");

/** 記録する呼び出し元。origin は資格情報の出所、scope は許した段階。 */
export interface AuditCaller {
  caller: string;
  origin: "login" | "mcp" | "dev";
  scope: Scope;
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
  /** 置き換わる保存済みの版（save_draft だけ）。この呼び出し元が自分で書いた版かを見分ける。 */
  version?: string | null;
  /** 置き換わる内容の一部が1行に収まらず残せない。save_draft・publish_saved_post・delete_post は実行しない。 */
  incomplete?: boolean;
}
/** 上書き・削除の前に残す状態。editing_state は編集画面の中間状態なので含めない。 */
async function saved(db: D1Database, post: Post) {
  const { editing_state: _editing, ...rest } = post;
  const ids = new Set<string>();
  for (const { node } of mediaOccurrences(post.body)) {
    if (node.type !== "image" && node.type !== "figure") continue;
    const id = imageVariantId(node);
    if (id) ids.add(id);
  }
  if (!ids.size) return rest;
  const { results } = await db
    .prepare(
      `SELECT id,original_id FROM media_variants
     WHERE state='ready' AND original_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify([...ids]))
    .all<{ id: string; original_id: string }>();
  return {
    ...rest,
    variantOriginals: Object.fromEntries(results.map((row) => [row.id, row.original_id])),
  };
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
/** 1行に収まる前の状態。収まらなければ残せないことを incomplete で伝える。 */
function single(postId: string, snapshot: Snapshot): PreviousState {
  return fits(snapshot)
    ? { postId, snapshots: [snapshot] }
    : { postId, snapshots: [omitted("snapshot too large")], incomplete: true };
}
/**
 * 削除の前の状態。作業下書きがあれば、その下の記事本体（公開中の記事）も base に残す。
 * 1行に収まらなければ base と editable の2行に分ける。それでも収まらないものがあれば incomplete にする。
 */
function deleteSnapshots(
  postId: string,
  editable: Awaited<ReturnType<typeof saved>>,
  base: Awaited<ReturnType<typeof saved>> | null,
): PreviousState {
  const draft = encode({ editable });
  if (!base) return single(postId, draft);
  const both = encode({ editable, base });
  if (fits(both)) return { postId, snapshots: [both] };
  const published = encode({ base });
  if (fits(published) && fits(draft)) return { postId, snapshots: [published, draft] };
  return { postId, snapshots: [omitted("snapshot too large")], incomplete: true };
}
/**
 * 書き込む前の保存済みの状態。手で戻すために mcp_audit に残す。入力は検証済み（catalog の validateInput）。
 * - save_draft: 作業下書きを重ねた内容（get_draft と同じ）を editable に残す。何も変えない保存は残さない。
 * - publish_saved_post: 公開で置き換わる記事本体を base に残す。
 * - delete_post: editable と、作業下書きがあればその下の base。
 * 記事が見つからない・版が違うときは、記録も実行もせずに NOT_FOUND や CONFLICT で断る。
 * 返す snapshots の1つが1行になる。空なら前の状態を持たない1行にする。置き換わる内容が1行に収まらなければ incomplete。
 */
export async function previousState(
  db: D1Database,
  tool: string,
  input: Input,
): Promise<PreviousState> {
  if (tool !== "save_draft" && tool !== "publish_saved_post" && tool !== "delete_post")
    return { postId: null, snapshots: [] };
  if (typeof input.identifier !== "string")
    throw new ToolError("INVALID_INPUT", "identifierが必要です");
  const editable = await findPost(db, input.identifier, true);
  if (!editable) throw new ToolError("NOT_FOUND", "記事が見つかりません");
  const postId = editable.id;
  if (editable.updated_at !== input.expectedVersion)
    throw new ToolError("CONFLICT", "記事が変更されています。再取得してください");
  if (tool === "save_draft") {
    if (unchanged(editable, input)) return { postId, snapshots: [omitted("unchanged")] };
    return {
      ...single(postId, encode({ editable: await saved(db, editable) })),
      version: editable.updated_at,
    };
  }
  const base = editable.has_draft ? await findPost(db, postId, false) : null;
  // 作業下書きがあるときは、別に読んだ記事本体が必須。下書きで代用しない。
  if (editable.has_draft && !base) throw new ToolError("NOT_FOUND", "記事が見つかりません");
  if (tool === "publish_saved_post") {
    // 作業下書きが無ければ、作業下書きを重ねた内容が記事本体そのもの。
    return single(postId, encode({ base: await saved(db, base ?? editable) }));
  }
  return deleteSnapshots(postId, await saved(db, editable), base && (await saved(db, base)));
}
const cutoff = (now: Date) =>
  new Date(now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
/** 行の種類。前の状態を持たない行の上限は種類ごとに数える。 */
const irreversible = (tool: string) => (IRREVERSIBLE_TOOLS.includes(tool) ? 1 : 0);
// 結果未記録の started は成功の可能性がある。操作全体が通常の保持期限を過ぎるまで保護する。
async function expire(db: D1Database, now: Date) {
  await db
    .prepare(`DELETE FROM mcp_audit WHERE operation_id IN (
    SELECT old.operation_id FROM mcp_audit AS old WHERE old.at<?1 AND NOT EXISTS (
      SELECT 1 FROM mcp_audit AS recent WHERE recent.operation_id=old.operation_id AND recent.at>=?1
    )
  )`)
    .bind(cutoff(now))
    .run();
}

/** 実行中の全操作を先に数え、次に公開・削除、固定分、その他の順で操作単位に残す。 */
async function prune(
  db: D1Database,
  tool: string,
  snapshots: Snapshot[],
  now: Date,
  remaining: number,
) {
  const protectedGroup = irreversible(tool) ? "active" : "(active OR kind OR pinned)";
  const bare = snapshots.filter((snapshot) => snapshot.json === null).length;
  try {
    await expire(db, now);
    await db
      .prepare(
        `UPDATE mcp_audit SET previous_json=NULL,previous_bytes=0,note=COALESCE(note||'; ','')||'snapshot pruned'
         WHERE operation_id IN (
           SELECT operation_id FROM (
             SELECT operation_id,${protectedGroup} AS protected,
               SUM(CASE WHEN ${protectedGroup} THEN cost ELSE 0 END) OVER () AS reserved,
               SUM(cost) OVER (ORDER BY active DESC,kind DESC,pinned DESC,newest DESC) AS total
             FROM (
               SELECT operation_id,MAX(id) AS newest,MAX(tool IN (${irreversibleList})) AS kind,
                 MAX(pinned) AS pinned,MAX(outcome='started') AS active,
                 SUM(CASE WHEN previous_json IS NULL THEN 0 ELSE previous_bytes+${AUDIT_ROW_COST_BYTES} END) AS cost
               FROM mcp_audit GROUP BY operation_id HAVING MAX(previous_json IS NOT NULL)=1
             )
           ) WHERE protected=0 AND reserved<=?1 AND total>?1)`,
      )
      .bind(remaining)
      .run();
    await db
      .prepare(
        `DELETE FROM mcp_audit WHERE operation_id IN (
           SELECT operation_id FROM (
             SELECT operation_id,active,kind,
               SUM(row_count) OVER (PARTITION BY kind ORDER BY active DESC,newest DESC) AS total
             FROM (
               SELECT operation_id,MAX(id) AS newest,MAX(outcome='started') AS active,
                 MAX(tool IN (${irreversibleList})) AS kind,COUNT(*) AS row_count
               FROM mcp_audit GROUP BY operation_id
               HAVING MAX(previous_json IS NOT NULL)=0 AND MAX(outcome='denied')=0
             )
           ) WHERE active=0 AND total>CASE WHEN kind=?1 THEN ?2 ELSE ?3 END
         )`,
      )
      .bind(irreversible(tool), Math.max(AUDIT_MAX_ROWS - bare, 0), AUDIT_MAX_ROWS)
      .run();
  } catch (error) {
    console.error("MCP audit prune failed", error);
  }
}
/**
 * ツールを実行する前に記録する（outcome は started）。返す id を finishAudit に渡して結果を書く。
 * 前の状態が複数あれば1つずつ行にし、1つの batch（1つのトランザクション）で足す（一部だけ残ることはない）。
 * 1行を1文にし、1つの文に大きな値を2つ載せない。
 */
export async function beginAudit(
  db: D1Database,
  who: AuditCaller,
  tool: string,
  previous: PreviousState,
  now = new Date(),
  budget = AUDIT_MAX_SNAPSHOT_BYTES,
): Promise<number[]> {
  const snapshots = previous.snapshots.length ? previous.snapshots : [omitted(null)];
  const cost = snapshots.reduce(
    (sum, row) => sum + (row.json === null ? 0 : row.bytes + AUDIT_ROW_COST_BYTES),
    0,
  );
  const remaining = Math.min(budget, AUDIT_MAX_SNAPSHOT_BYTES) - cost;
  if (remaining < 0) throw new ToolError("AUDIT_UNAVAILABLE", "操作記録の容量が不足しています");
  await prune(db, tool, snapshots, now, remaining);
  // 同じ出所・呼び出し元・段階で書いた版だけを自分の版とする。固定分の上限は段階をまたいで数える。
  // 管理者本人の前の状態は常に固定する（draft-write の保存し直しで押し出させない）。
  // 管理者本人以外は、固定の前の状態の合計が上限を超えるなら足さない。判定と挿入は1つの文で行う。
  // 同じ batch の先行断片を除き、全断片の合計で各 INSERT が同じ判定を行う。
  const operationId = crypto.randomUUID();
  const inserted = await db.batch<{ id: number }>(
    snapshots.map((snapshot) =>
      db
        .prepare(
          `INSERT INTO mcp_audit(at,caller,origin,scope,tool,post_id,outcome,note,previous_bytes,pinned,previous_json,operation_id)
           SELECT ?1,?2,?3,?4,?5,?6,'started',?7,?8,p,?9,?11 FROM (
             SELECT CASE WHEN ?9 IS NULL OR ?10 IS NULL THEN 0
               WHEN ?3 IN ('login','dev') THEN 1
               ELSE NOT EXISTS(
                 SELECT 1 FROM mcp_audit WHERE post_id=?6 AND caller=?2 AND origin=?3 AND scope=?4
                   AND outcome='ok' AND version=?10 AND tool IN ('save_draft','publish_saved_post')
                   AND note IS NOT 'unchanged'
               ) END AS p
           ) WHERE (?12=0 OR (
             SELECT COALESCE(SUM(previous_bytes+${AUDIT_ROW_COST_BYTES}),0)
             FROM mcp_audit WHERE previous_json IS NOT NULL AND operation_id<>?11
           )<=?13) AND (p=0 OR ?3 IN ('login','dev') OR (
             SELECT COALESCE(SUM(previous_bytes+${AUDIT_ROW_COST_BYTES}),0)
             FROM mcp_audit WHERE caller=?2 AND origin=?3 AND pinned=1 AND previous_json IS NOT NULL AND operation_id<>?11
           )+?12<=${AUDIT_CALLER_PINNED_BYTES}) RETURNING id`,
        )
        .bind(
          now.toISOString(),
          who.caller,
          who.origin,
          who.scope,
          tool,
          previous.postId,
          snapshot.note,
          snapshot.bytes,
          snapshot.json,
          tool === "save_draft" ? (previous.version ?? null) : null,
          operationId,
          cost,
          remaining,
        ),
    ),
  );
  const ids = inserted.flatMap((result) => result.results.map((row) => row.id));
  if (!ids.length && cost)
    throw new ToolError(
      "AUDIT_UNAVAILABLE",
      "この呼び出し元が利用できる操作記録の容量を超えるため実行しませんでした。ブラウザーの編集画面から操作してください",
    );
  if (ids.length !== snapshots.length) throw new Error("MCP audit rows were not returned");
  return ids;
}
export interface AuditResult {
  outcome: "ok" | "failed";
  postId?: string | null;
  note?: string | null;
  /** 置き換え前の内容を記録した書き込みが作った記事の版。 */
  version?: string | null;
  /** 何も変えずに失敗したと分かっているときは、前の状態を消して上限の枠を空ける。 */
  dropSnapshot?: boolean;
  requireSnapshot?: boolean;
}
/** 変更前に断ったと分かる失敗だけ、前の状態を破棄する。 */
export function failedAudit(error: unknown): AuditResult {
  const { code } = failure(error).error;
  return {
    outcome: "failed",
    note: code,
    dropSnapshot: ["NOT_FOUND", "CONFLICT", "INVALID_INPUT", "REJECTED"].includes(code),
  };
}
/** beginAudit の行に結果を書く。 */
export async function finishAudit(db: D1Database, ids: number[], result: AuditResult) {
  const note = result.note ?? null;
  const { meta } = await db
    .prepare(
      `UPDATE mcp_audit SET outcome=?,post_id=COALESCE(?,post_id),version=?,note=CASE WHEN ? IS NULL THEN note WHEN note IS NULL THEN ? ELSE note||'; '||? END${result.dropSnapshot ? ",previous_json=NULL,previous_bytes=0" : ""}
       WHERE operation_id=(
         SELECT operation_id FROM mcp_audit WHERE id IN (SELECT value FROM json_each(?))
         GROUP BY operation_id HAVING COUNT(*)=? AND MIN(outcome='started')=1
           AND (?=0 OR (COUNT(previous_json)=COUNT(*) AND MIN(previous_bytes=length(CAST(previous_json AS BLOB)))=1))
       )`,
    )
    .bind(
      result.outcome,
      result.postId ?? null,
      result.version ?? null,
      note,
      note,
      note,
      JSON.stringify(ids),
      ids.length,
      result.requireSnapshot ? 1 : 0,
    )
    .run();
  if (meta.changes !== ids.length) throw new Error("MCP audit finalization incomplete");
}
/**
 * 段階が足りずに断った書き込みの試み（FORBIDDEN）を前の状態なしで記録する。資格情報を検証できた呼び出し元にだけ使う
 * （匿名・検証できない呼び出し元は記録しない）。上限の確認と挿入は1つの文で行い、同時の呼び出しでも上限を超えない。
 * 直近1分の同じ呼び出し元の拒否が上限に達していれば記録せず false。拒否の行は同じ呼び出し元の拒否の行だけを押し出す。
 */
export async function recordDenied(
  db: D1Database,
  who: AuditCaller,
  tool: string,
  code: string,
  now = new Date(),
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      "INSERT INTO mcp_audit(at,caller,origin,scope,tool,outcome,note,operation_id) SELECT ?,?,?,?,?,'denied',?,? WHERE (SELECT COUNT(*) FROM mcp_audit WHERE outcome='denied' AND caller=? AND at>?)<?",
    )
    .bind(
      now.toISOString(),
      who.caller,
      who.origin,
      who.scope,
      tool,
      code,
      crypto.randomUUID(),
      who.caller,
      new Date(now.getTime() - 60_000).toISOString(),
      AUDIT_DENIED_PER_MINUTE,
    )
    .run();
  if (!meta.changes) return false;
  try {
    await expire(db, now);
    await db
      .prepare(
        "DELETE FROM mcp_audit WHERE id IN (SELECT id FROM mcp_audit WHERE outcome='denied' AND caller=? ORDER BY id DESC LIMIT -1 OFFSET ?)",
      )
      .bind(who.caller, AUDIT_MAX_DENIED_ROWS)
      .run();
  } catch (error) {
    console.error("MCP audit prune failed", error);
  }
  return true;
}
/** 結果から記事のIDを取り出す（create_draft・save_draft・publish_saved_post は id、delete_post は deleted）。 */
export function resultPostId(result: unknown): string | null {
  if (!isRecord(result)) return null;
  if (typeof result.id === "string") return result.id;
  return typeof result.deleted === "string" ? result.deleted : null;
}

/** 実行後の記録の失敗で、成功した書き込みを再実行させない。 */
export async function finishSuccessfulAudit(
  db: D1Database,
  rows: number[] | null,
  result: unknown,
  hasSnapshot: boolean,
) {
  if (!rows) return isRecord(result) ? { ...result, auditRecorded: false } : result;
  try {
    await finishAudit(db, rows, {
      outcome: "ok",
      requireSnapshot: hasSnapshot,
      postId: resultPostId(result),
      // 置き換えた内容を記録した書き込みの版だけを残す（何も変えない保存などで、他人の内容を自分の版に見せかけない）。
      version:
        hasSnapshot && isRecord(result) && typeof result.version === "string"
          ? result.version
          : null,
      note: isRecord(result) && typeof result.warning === "string" ? "warning" : null,
    });

    return result;
  } catch (error) {
    console.error("MCP audit finalization failed", error);
    const data: Record<string, unknown> = isRecord(result) ? result : { result };
    const warning =
      "操作は成功しましたが、監査記録の結果更新が未完了です。操作を再実行しないでください。";
    return {
      ...data,
      auditRecorded: false,
      warning: typeof data.warning === "string" ? data.warning + " " + warning : warning,
    };
  }
}
