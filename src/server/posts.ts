import { validatePublication } from "./validate-publication";
import {
  acceptMedia,
  mediaKeys,
  mediaReferenceStatements,
  prepareBody,
  readMedia,
  readyRenderKeys,
  type MediaStore,
} from "./media";
import { normalizeSingleLine, formatShortDate } from "../content/article";
import type { RequestEventBase, RequestEventCommon } from "@qwik.dev/router";

import { canonicalPath } from "~/content/post-url";
import { parseJsonInput, ValidationError } from "~/content/validation-error";
import { normalizeTags, validatePostContent } from "../content/post-validation";

import {
  normalizeDocument,
  EMPTY_DOCUMENT,
  CONTENT_SCHEMA_VERSION,
  FORMAT_VERSION,
} from "../content/document";
import type { JSONContent } from "@tiptap/core";
export interface Post {
  id: string;
  has_draft?: boolean | number;
  status: "draft" | "published";
  canonical_alias: string | null;
  format_version: number;
  body_format: string;
  content_schema_version: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
  published_at: string | null;
  body: JSONContent;
  editing_state: Record<string, unknown> | null;
}
type PostRow = Omit<Post, "tags" | "body" | "editing_state"> & {
  tags: string;
  body_json: string;
  editing_state: string | null;
};
function decodePost(row: PostRow): Post {
  if (
    row.format_version !== FORMAT_VERSION ||
    row.content_schema_version !== CONTENT_SCHEMA_VERSION ||
    row.body_format !== "tiptap-json"
  )
    throw new Error("未対応の文書形式です。元データを保持しています。");
  // The database string is not part of Post. Keeping it here would also ship
  // a second copy of the document in route-loader responses and SSR state.
  const { body_json, ...metadata } = row;
  return {
    ...metadata,
    title: normalizeSingleLine(row.title),
    subtitle: row.subtitle === null ? null : normalizeSingleLine(row.subtitle),
    tags: normalizeTags(JSON.parse(row.tags)),
    body: normalizeDocument(JSON.parse(body_json)),
    editing_state: row.editing_state ? JSON.parse(row.editing_state) : null,
  };
}
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const ALIAS_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function formText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function isUlid(value: string): boolean {
  return ULID_PATTERN.test(value);
}

export { canonicalPath };

export function normalizeAlias(value: unknown): string | null {
  const alias = formText(value).trim();
  if (!alias) return null;
  if (alias.length > 80 || !ALIAS_PATTERN.test(alias) || isUlid(alias)) {
    throw new ValidationError(
      "エイリアスは80文字以内の小文字英数字とハイフンで指定してください。ULID形式は使えません。",
    );
  }
  return alias;
}

export function newUlid(now = Date.now()): string {
  let time = now;
  let id = "";
  for (let i = 0; i < 10; i++) {
    id = CROCKFORD[time % 32] + id;
    time = Math.floor(time / 32);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  for (const byte of bytes) id += CROCKFORD[byte & 31];
  return id;
}

export function database(event: RequestEventBase): D1Database {
  const db = event.platform.env?.DB ?? event.env.get("DB");
  if (!db) throw new Error("D1 binding DB is missing");
  return db;
}

export async function listPosts(db: D1Database): Promise<Post[]> {
  const { results } = await db
    .prepare("SELECT * FROM editable_posts ORDER BY created_at DESC, id DESC")
    .all<PostRow>();
  return results.map(decodePost);
}

export async function findPost(
  db: D1Database,
  identifier: string,
  includeDraft = true,
): Promise<Post | null> {
  const table = includeDraft ? "editable_posts" : "posts";
  const row = isUlid(identifier)
    ? await db
        .prepare(`SELECT * FROM ${table} WHERE id = ?`)
        .bind(identifier.toUpperCase())
        .first<PostRow>()
    : await db
        .prepare(
          `SELECT * FROM ${table} WHERE canonical_alias = ?${includeDraft ? " OR id IN (SELECT id FROM posts WHERE canonical_alias=?)" : ""}`,
        )
        .bind(...(includeDraft ? [identifier, identifier] : [identifier]))
        .first<PostRow>();
  return row ? decodePost(row) : null;
}
/** 保存要求を受け付けない理由。HTTPの状態コードを持つ。 */
export class SaveRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export type SaveIntent = "save" | "publish" | "unpublish";
export function parsePostInput(values: Record<string, unknown>) {
  if (
    Number(values.formatVersion) !== 2 ||
    Number(values.contentSchemaVersion) !== CONTENT_SCHEMA_VERSION ||
    values.bodyFormat !== "tiptap-json"
  )
    throw new ValidationError("未対応の文書形式です");
  const status = values.status;
  if (status !== "draft" && status !== "published")
    throw new ValidationError("公開状態を選択してください");
  const content = validatePostContent(
    {
      ...values,
      body:
        typeof values.body === "string"
          ? parseJsonInput(values.body, "本文が不正です")
          : values.body,
      tags:
        typeof values.tags === "string"
          ? parseJsonInput(values.tags, "タグが不正です")
          : values.tags,
    },
    status === "published",
  );
  return { ...content, status };
}
export async function createDraft(db: D1Database): Promise<string> {
  const id = newUlid();
  const now = new Date().toISOString();
  await db
    .prepare("INSERT INTO posts (id,created_at,updated_at,body_json,title) VALUES (?,?,?,?,'無題')")
    .bind(id, now, now, JSON.stringify(EMPTY_DOCUMENT))
    .run();
  return id;
}
export interface SaveOutcome {
  version: string;
  status: "draft" | "published";
  hasDraft: boolean;
  publishedAt: string | null;
  /** この版を書き込んだ保存試行。クライアントが応答を失った試行の判定に使う。 */
  saveId: string;
  /** 本文の描画キーのうち、サーバーが生成物を保持しているもの。 */
  renderKeys: string[];
  /** 同じ保存試行の再送で、書き込みをしなかった。 */
  replayed?: boolean;
}
interface SaveStateRow {
  id: string;
  status: "draft" | "published";
  format_version: number;
  body_format: string;
  content_schema_version: number;
  updated_at: string;
  published_at: string | null;
  save_token: string | null;
  has_draft: number;
}
const SAVE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** Existing plain values also remain readable. The suffix is never a response/recovery ID. */
const storedSaveId = (value: string | null) => value?.split(":", 1)[0];
function saveIdentifiers(values: Record<string, unknown>) {
  const saveId =
    typeof values.saveId === "string" && SAVE_ID_PATTERN.test(values.saveId)
      ? values.saveId
      : undefined;
  const recover = Array.isArray(values.recoverSaveIds)
    ? values.recoverSaveIds
        .filter((value): value is string => typeof value === "string")
        .filter((value) => SAVE_ID_PATTERN.test(value))
        .slice(0, 8)
    : [];
  return { saveId, recover };
}
/** 本文を復号せずに、保存の条件判定に要る列だけを1回で読む。 */
function readSaveState(db: D1Database, id: string) {
  return db
    .prepare(
      `SELECT p.id,p.status,p.format_version,p.body_format,p.content_schema_version,
        COALESCE(d.updated_at,p.updated_at) AS updated_at,
        CASE WHEN d.id IS NULL THEN p.published_at ELSE d.published_at END AS published_at,
        CASE WHEN d.id IS NULL THEN t.save_token ELSE d.save_token END AS save_token,
        d.id IS NOT NULL AS has_draft
      FROM posts p LEFT JOIN post_drafts d ON d.id=p.id
      LEFT JOIN post_save_tokens t ON t.post_id=p.id AND t.post_version=p.updated_at WHERE p.id=?`,
    )
    .bind(id)
    .first<SaveStateRow>();
}
export async function savePostContent(
  db: D1Database,
  postId: string,
  values: Record<string, unknown>,
  objects?: MediaStore,
): Promise<SaveOutcome> {
  const id = isUlid(postId) ? postId.toUpperCase() : (await findPost(db, postId))?.id;
  if (!id) throw new ValidationError("記事が見つかりません");
  const intent = values.intent ?? "save";
  if (intent !== "save" && intent !== "publish" && intent !== "unpublish")
    throw new ValidationError("保存操作が不正です");
  const { saveId, recover } = saveIdentifiers(values);
  const input = parsePostInput({ ...values, status: intent === "publish" ? "published" : "draft" });
  // 本文の正規化・文字列化・描画キーは1回だけ求め、生成物と参照の処理で共有する。
  const prepared = await prepareBody(input.body);
  const [old, media] = await Promise.all([
    readSaveState(db, id),
    readMedia(db, mediaKeys(prepared)),
  ]);
  if (!old) throw new ValidationError("記事が見つかりません");
  if (
    old.format_version !== FORMAT_VERSION ||
    old.content_schema_version !== CONTENT_SCHEMA_VERSION ||
    old.body_format !== "tiptap-json"
  )
    throw new Error("未対応の文書形式です。元データを保持しています。");
  const replay = (row: SaveStateRow, requestId: string, artifacts: typeof media): SaveOutcome => ({
    version: row.updated_at,
    status: row.status,
    hasDraft: !!row.has_draft,
    publishedAt: row.published_at,
    saveId: requestId,
    renderKeys: readyRenderKeys(prepared, artifacts),
    replayed: true,
  });
  const priorId = storedSaveId(old.save_token);
  // 応答を失った同じ試行の再送。すでに書き込んだ版をそのまま返す。
  if (saveId && priorId === saveId) return replay(old, saveId, media);
  // 応答を失った自身の保存が現在の版を作った場合に限り、その版を基準とみなす。
  const recovered = !!priorId && recover.includes(priorId);
  if (
    typeof values.expectedVersion !== "string" ||
    (values.expectedVersion !== old.updated_at && !recovered)
  )
    throw new Error("CONFLICT: 記事が変更されています。入力を保持したまま再読込してください");
  if (
    values.editingState &&
    typeof values.editingState === "object" &&
    (("pending" in values.editingState && values.editingState.pending) ||
      ("uploading" in values.editingState && values.editingState.uploading))
  )
    throw new ValidationError("入力中のフォームや画像処理を完了してください");
  if (intent === "publish") await validatePublication(input.body);
  const alias = normalizeAlias(values.alias);
  const now = new Date(Math.max(Date.now(), Date.parse(old.updated_at) + 1)).toISOString();
  let publishedAt = old.published_at ?? (intent === "publish" ? now : null);
  if (values.publishedAt != null && values.publishedAt !== "") {
    if (typeof values.publishedAt !== "string")
      throw new ValidationError("公開日を確認してください");
    try {
      formatShortDate(values.publishedAt);
    } catch {
      throw new ValidationError("公開日を確認してください");
    }
    if (values.publishedAt !== old.published_at?.slice(0, 10))
      publishedAt = values.publishedAt + "T00:00:00.000Z";
  }
  const body = prepared.json;
  const requestId = saveId ?? crypto.randomUUID();
  // 同じ要求が同時に届いても、勝った実行だけが参照や公開行を変えられるようにする。
  const token = requestId + ":" + crypto.randomUUID();
  prepared.media = media;
  const accepted = objects
    ? await acceptMedia(
        db,
        objects,
        id,
        input.body,
        values.renderArtifacts,
        prepared,
        intent === "save",
      )
    : undefined;
  // One conditional write arbitrates all concurrent saves and publication requests.
  const statements = [
    db
      .prepare(`
    INSERT INTO post_drafts(id,title,subtitle,description,tags,body_json,canonical_alias,published_at,updated_at,save_token)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM editable_posts WHERE id=? AND updated_at=?)
      AND (? IS NULL OR (NOT EXISTS(SELECT 1 FROM posts WHERE canonical_alias=? AND id<>?)
        AND NOT EXISTS(SELECT 1 FROM post_drafts WHERE canonical_alias=? AND id<>?)))
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,subtitle=excluded.subtitle,
      description=excluded.description,tags=excluded.tags,body_json=excluded.body_json,
      canonical_alias=excluded.canonical_alias,published_at=excluded.published_at,updated_at=excluded.updated_at,save_token=excluded.save_token
  `)
      .bind(
        id,
        input.title,
        input.subtitle,
        input.description,
        JSON.stringify(input.tags),
        body,
        alias,
        publishedAt,
        now,
        token,
        id,
        old.updated_at,
        alias,
        alias,
        id,
        alias,
        id,
      ),
  ];
  if (intent === "save") {
    statements.push(
      ...(await mediaReferenceStatements(
        db,
        id,
        input.body,
        now,
        accepted?.lease ?? "",
        false,
        "draft",
        token,
        prepared,
      )),
    );
  } else {
    statements.push(
      db
        .prepare(`UPDATE posts SET title=?,subtitle=?,description=?,tags=?,body_json=?,status=?,canonical_alias=?,published_at=?,updated_at=?,editing_state=NULL
      WHERE id=? AND EXISTS(SELECT 1 FROM post_drafts WHERE id=? AND updated_at=? AND body_json=? AND save_token=?)`)
        .bind(
          input.title,
          input.subtitle,
          input.description,
          JSON.stringify(input.tags),
          body,
          intent === "publish" ? "published" : "draft",
          alias,
          publishedAt,
          now,
          id,
          id,
          now,
          body,
          token,
        ),
    );
    statements.push(
      db
        .prepare(`
        INSERT INTO post_save_tokens(post_id,post_version,save_token)
        SELECT ?,?,? WHERE EXISTS(
          SELECT 1 FROM post_drafts WHERE id=? AND updated_at=? AND save_token=?
        ) AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=?)
        ON CONFLICT(post_id) DO UPDATE SET
          post_version=excluded.post_version,save_token=excluded.save_token
      `)
        .bind(id, now, token, id, now, token, id, now),
    );
    statements.push(
      ...(await mediaReferenceStatements(
        db,
        id,
        input.body,
        now,
        accepted?.lease ?? "",
        intent === "publish",
        "published",
        token,
        prepared,
      )),
    );
    statements.push(
      db
        .prepare(
          "DELETE FROM post_drafts WHERE id=? AND updated_at=? AND save_token=? AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=?)",
        )
        .bind(id, now, token, id, now),
    );
  }
  const result = await db.batch(statements);
  if (!result[0]?.meta.changes) {
    const current = await readSaveState(db, id);
    if (saveId && current && storedSaveId(current.save_token) === saveId)
      return replay(current, saveId, await readMedia(db, mediaKeys(prepared)));
    if (!current || current.updated_at !== old.updated_at)
      throw new Error("CONFLICT: 記事が変更されています。入力を保持したまま再読込してください");
    // 失敗の理由を分けるのは失敗したときだけにし、通常の保存にD1の往復を足さない。
    // 別名の重複は入力の誤りで、版の競合と違って別名を直せば次の保存で通る。
    if (
      alias &&
      (await db
        .prepare(
          "SELECT 1 FROM posts WHERE canonical_alias=? AND id<>? UNION ALL SELECT 1 FROM post_drafts WHERE canonical_alias=? AND id<>? LIMIT 1",
        )
        .bind(alias, id, alias, id)
        .first())
    )
      throw new SaveRejected(
        422,
        `URL別名「${alias}」は別の記事で使われています。別の名前にしてください`,
      );
    throw new Error("CONFLICT: 記事が変更されています。入力を保持したまま再読込してください");
  }
  return {
    version: now,
    status: intent === "save" ? old.status : intent === "publish" ? "published" : "draft",
    hasDraft: intent === "save",
    publishedAt,
    saveId: requestId,
    renderKeys: readyRenderKeys(prepared, prepared.media),
  };
}

export async function deletePost(
  db: D1Database,
  id: string,
  expectedVersion?: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      "DELETE FROM posts WHERE id=? AND (? IS NULL OR EXISTS(SELECT 1 FROM editable_posts e WHERE e.id=posts.id AND e.updated_at=?))",
    )
    .bind(id, expectedVersion ?? null, expectedVersion ?? null)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export function redirectCanonical(event: RequestEventCommon, path: string): never {
  event.headers.set("Cache-Control", "no-cache");
  throw event.redirect(308, path);
}
