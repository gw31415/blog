import { withDraftRequest } from "./webmcp-request";
import type { RequestEventCommon } from "@qwik.dev/router";
import { canManagePosts, requireManager } from "./access";
import {
  database,
  findPost,
  canonicalPath,
  deletePost,
  normalizeAlias,
  savePostContent,
  SaveRejected,
  type Post,
} from "./posts";
import { exportArticle, type ExportTarget } from "../content/export-article";
import { formatShortDate } from "../content/article";
import { CONTENT_SCHEMA_VERSION, EMPTY_DOCUMENT } from "../content/document";
import { ValidationError } from "../content/validation-error";
import {
  collectUnusedImages,
  imageIdPattern,
  listOriginals,
  postImageIds,
  removeUnusedVariants,
} from "./images";
import {
  catalog,
  ToolError,
  inputText,
  validateInput,
  type Input,
  type ToolName,
} from "../webmcp/catalog";
import type { JSONContent } from "@tiptap/core";

/** 呼び出し元が認可を済ませた要求の可視範囲。manager は下書きを含めて読めるかを決める。 */
export interface ToolAccess {
  manager: boolean;
}
export async function visiblePost(
  event: RequestEventCommon,
  identifier: string,
  manager?: boolean,
) {
  const visible = manager ?? (await canManagePosts(event));
  const post = await findPost(database(event), identifier, visible);
  if (!post || (post.status !== "published" && !visible))
    throw new ToolError("NOT_FOUND", "記事が見つかりません");
  return post;
}
function nodeText(node: JSONContent): string {
  return node.text ?? node.content?.map(nodeText).join("") ?? "";
}
export function outline(body: JSONContent) {
  return (body.content ?? [])
    .flatMap((node, block) =>
      node.type === "heading"
        ? [{ block, level: Number(node.attrs?.level), text: nodeText(node) }]
        : [],
    )
    .map((heading, index) => ({ ...heading, section: index }));
}
export async function searchPosts(db: D1Database, manager: boolean, input: Input) {
  const conditions = [manager ? "1=1" : "p.status='published'"];
  const bindings: (string | number)[] = [];
  if (input.query) {
    // D1 は LIKE のパターンを50バイトまでに制限するため、部分一致は instr で調べる。
    // 大文字小文字の区別は LIKE と同じく ASCII だけを無視する。
    const query = inputText(input, "query");
    conditions.push(
      "(instr(lower(p.title),lower(?))>0 OR instr(lower(p.subtitle),lower(?))>0 OR instr(lower(p.description),lower(?))>0 OR EXISTS(SELECT 1 FROM json_tree(p.body_json) WHERE key='text' AND instr(lower(value),lower(?))>0))",
    );
    bindings.push(query, query, query, query);
  }
  if (input.tag) {
    conditions.push("EXISTS(SELECT 1 FROM json_each(p.tags) WHERE value=?)");
    bindings.push(inputText(input, "tag"));
  }
  for (const key of ["from", "to"] as const) {
    if (!input[key]) continue;
    try {
      formatShortDate(inputText(input, key));
    } catch {
      throw new ToolError("INVALID_INPUT", `${key}は YYYY-MM-DD の日付です`);
    }
    conditions.push(`substr(p.published_at,1,10) ${key === "from" ? ">=" : "<="} ?`);
    bindings.push(inputText(input, key));
  }
  // カーソルには検索条件そのものではなく短いハッシュを入れ、別の条件に使い回されたカーソルを断る。
  // 条件に制御文字や孤立サロゲートがあっても、カーソルの長さは変わらない（JSON.stringify は孤立サロゲートも \uXXXX にする）。
  const filter = await filterHash([
    input.query ?? "",
    input.tag ?? "",
    input.from ?? "",
    input.to ?? "",
    manager,
  ]);
  if (input.cursor) {
    let cursor: unknown;
    try {
      cursor = JSON.parse(inputText(input, "cursor"));
    } catch {
      throw new ToolError("INVALID_INPUT", "検索カーソルが不正です");
    }
    if (
      !Array.isArray(cursor) ||
      cursor.length !== 3 ||
      cursor.some((v) => typeof v !== "string") ||
      cursor[2] !== filter
    )
      throw new ToolError("INVALID_INPUT", "検索条件とカーソルが一致しません");
    conditions.push(
      "(COALESCE(p.published_at,p.created_at) < ? OR (COALESCE(p.published_at,p.created_at)=? AND p.id<?))",
    );
    bindings.push(cursor[0], cursor[0], cursor[1]);
  }
  const { results } = await db
    .prepare(
      `SELECT p.id,p.title,p.subtitle,p.description,p.tags,p.status,p.canonical_alias,p.published_at,p.created_at,p.updated_at FROM ${manager ? "editable_posts" : "posts"} p WHERE ${conditions.join(" AND ")} ORDER BY COALESCE(p.published_at,p.created_at) DESC,p.id DESC LIMIT 21`,
    )
    .bind(...bindings)
    .all<{
      id: string;
      title: string;
      tags: string;
      canonical_alias: string | null;
      published_at: string | null;
      created_at: string;
      updated_at: string;
    }>();
  const items = results.slice(0, 20).map((row) => ({
    ...row,
    tags: JSON.parse(row.tags),
    url: canonicalPath(row),
    version: row.updated_at,
  }));
  const last = items.at(-1);
  return {
    items,
    next:
      results.length > 20 && last
        ? JSON.stringify([last.published_at ?? last.created_at, last.id, filter])
        : null,
  };
}
/** 検索条件のJSONの SHA-256 の先頭16桁（16進）。 */
async function filterHash(filter: unknown[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(filter)),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
async function createDraftForRequest(db: D1Database, requestId: string) {
  return withDraftRequest(db, requestId, async (id) => {
    const now = new Date().toISOString();
    const result = await db
      .prepare(
        "INSERT INTO posts(id,created_at,updated_at,body_json,title) SELECT ?,?,?,?,'無題' WHERE EXISTS(SELECT 1 FROM webmcp_requests WHERE request_id=? AND post_id=? AND expires_at>?)",
      )
      .bind(id, now, now, JSON.stringify(EMPTY_DOCUMENT), requestId, id, Date.now())
      .run();
    if (!result.meta.changes) throw new ToolError("EXPIRED", "作成要求の有効期限が切れました");
    return { id, url: `/blog/${id}?edit=1` };
  });
}
/** get_post / get_draft の共用応答。editing_state は編集画面の中間状態なので含めない。 */
function postResult(post: Post, origin: string) {
  const { editing_state: _editing, ...publicPost } = post;
  return {
    ...publicPost,
    url: canonicalPath(post),
    version: post.updated_at,
    ...exportArticle(post, "canonical", origin),
  };
}
/** 作業下書きを重ねた見た目で記事を探す。管理者向けのため公開状態は問わない。 */
async function editablePost(db: D1Database, input: Input) {
  const post = await findPost(db, inputText(input, "identifier"), true);
  if (!post) throw new ToolError("NOT_FOUND", "記事が見つかりません");
  return post;
}
/** 省略した項目は現在の内容で埋める。公開日は同じ日付なら時刻を保つため日付だけ渡す。 */
function draftValues(post: Post, input: Input) {
  const values: Record<string, unknown> = {
    expectedVersion: inputText(input, "expectedVersion"),
    formatVersion: 2,
    contentSchemaVersion: CONTENT_SCHEMA_VERSION,
    bodyFormat: "tiptap-json",
    title: input.title ?? post.title,
    subtitle: input.subtitle ?? post.subtitle,
    description: input.description ?? post.description,
    tags: input.tags ?? post.tags,
    alias: input.alias ?? post.canonical_alias,
    body: input.body ?? post.body,
  };
  if (input.publishedAt !== undefined) values.publishedAt = input.publishedAt;
  else if (post.published_at) values.publishedAt = post.published_at.slice(0, 10);
  return values;
}
async function saveEditable(db: D1Database, post: Post, input: Input, intent: "save" | "publish") {
  let result: Awaited<ReturnType<typeof savePostContent>>;
  let canonicalAlias: string | null;
  try {
    const values = draftValues(post, input);
    if (intent === "publish") {
      // この書き込みで使う別名を返す。後から作られた下書きの別名は公開URLではない。
      canonicalAlias = normalizeAlias(values.alias);
    } else {
      const base = await db
        .prepare("SELECT canonical_alias FROM posts WHERE id=?")
        .bind(post.id)
        .first<{ canonical_alias: string | null }>();
      if (!base) throw new ToolError("NOT_FOUND", "記事が見つかりません");
      canonicalAlias = base.canonical_alias;
    }
    result = await savePostContent(db, post.id, { ...values, intent });
  } catch (error) {
    // 条件付き更新の失敗は再取得を促す競合として返す。保存・公開の検証で断られたものは理由ごと伝える。
    if (error instanceof ToolError) throw error;
    if (error instanceof Error && error.message.startsWith("CONFLICT:"))
      throw new ToolError("CONFLICT", error.message.replace(/^CONFLICT:\s*/, ""));
    // 別名の重複は再取得ではなく別名の修正で解決する入力の誤り。
    if (error instanceof SaveRejected && error.status === 422)
      throw new ToolError("INVALID_INPUT", error.message);
    if (error instanceof ValidationError) throw new ToolError("REJECTED", error.message);
    // D1・R2 の失敗や実装の不具合は内部の文言を含みうるため、ToolError にしない（MCP は管理者以外に一般的な文言を返す）。
    throw error;
  }
  // 版の条件付き更新が通った場合だけ、その版に対応する公開URLを返す。
  return {
    version: result.version,
    status: result.status,
    hasDraft: result.hasDraft,
    publishedAt: result.publishedAt,
    id: post.id,
    url: canonicalPath({ id: post.id, canonical_alias: canonicalAlias }),
  };
}
type Context = {
  event: RequestEventCommon;
  db: D1Database;
  input: Input;
  manager: boolean;
};
type Handler = (context: Context) => unknown;
/**
 * サーバーで実行する処理。ブラウザやエディターが確認・状態同期を担うツール
 * （create_draft、attach_image、delete_post、cleanup_unused_images）も、DBの変更はここに集約する。
 */
const handlers: Partial<Record<ToolName, Handler>> = {
  search_posts: ({ db, manager, input }) => searchPosts(db, manager, input),
  list_posts: ({ db, input }) => searchPosts(db, false, input),
  async list_tags({ db, manager }) {
    return (
      await db
        .prepare(
          `SELECT value AS tag, COUNT(DISTINCT p.id) AS count FROM ${manager ? "editable_posts" : "posts"} p, json_each(p.tags) WHERE ${manager ? "1=1" : "p.status='published'"} GROUP BY value ORDER BY count DESC,tag LIMIT 500`,
        )
        .all()
    ).results;
  },
  async get_post({ event, manager, input }) {
    const post = await visiblePost(event, inputText(input, "identifier"), manager);
    return postResult(post, event.url.origin);
  },
  async get_post_outline({ event, manager, input }) {
    const post = await visiblePost(event, inputText(input, "identifier"), manager);
    const headings = outline(post.body);
    if (input.section === undefined) return { url: canonicalPath(post), headings };
    const heading = headings[Number(input.section)];
    if (!heading) throw new ToolError("NOT_FOUND", "見出しがありません");
    const end =
      headings.find((h) => h.block > heading.block && h.level <= heading.level)?.block ??
      post.body.content?.length;
    return {
      url: `${canonicalPath(post)}#webmcp-section-${Number(input.section)}`,
      heading,
      body: { type: "doc", content: post.body.content?.slice(heading.block, end) },
    };
  },
  async export_post({ event, manager, input }) {
    const post = await visiblePost(event, inputText(input, "identifier"), manager);
    return {
      url: canonicalPath(post),
      ...exportArticle(post, exportTarget(input.target), event.url.origin),
    };
  },
  create_draft: ({ db, input }) => createDraftForRequest(db, inputText(input, "requestId")),
  async list_drafts({ db, input }) {
    const conditions = ["(p.status='draft' OR p.has_draft=1)"];
    const bindings: string[] = [];
    if (input.cursor) {
      let cursor: unknown;
      try {
        cursor = JSON.parse(inputText(input, "cursor"));
      } catch {
        throw new ToolError("INVALID_INPUT", "一覧カーソルが不正です");
      }
      if (
        !Array.isArray(cursor) ||
        cursor.length !== 2 ||
        cursor.some((value) => typeof value !== "string")
      )
        throw new ToolError("INVALID_INPUT", "一覧カーソルが不正です");
      conditions.push("(p.updated_at<? OR (p.updated_at=? AND p.id<?))");
      bindings.push(cursor[0], cursor[0], cursor[1]);
    }
    const { results } = await db
      .prepare(
        `SELECT p.id,p.title,p.subtitle,p.description,p.tags,p.status,p.has_draft,p.canonical_alias,p.published_at,p.created_at,p.updated_at FROM editable_posts p WHERE ${conditions.join(" AND ")} ORDER BY p.updated_at DESC,p.id DESC LIMIT 21`,
      )
      .bind(...bindings)
      .all<{
        id: string;
        title: string;
        subtitle: string | null;
        description: string | null;
        tags: string;
        status: "draft" | "published";
        has_draft: number;
        canonical_alias: string | null;
        published_at: string | null;
        created_at: string;
        updated_at: string;
      }>();
    const items = results.slice(0, 20).map((row) => ({
      ...row,
      tags: JSON.parse(row.tags),
      url: canonicalPath(row),
      version: row.updated_at,
    }));
    const last = items.at(-1);
    return {
      items,
      next: results.length > 20 && last ? JSON.stringify([last.updated_at, last.id]) : null,
    };
  },
  async get_draft({ event, db, input }) {
    return postResult(await editablePost(db, input), event.url.origin);
  },
  async save_draft({ db, input }) {
    return saveEditable(db, await editablePost(db, input), input, "save");
  },
  async publish_saved_post({ db, input }) {
    return saveEditable(db, await editablePost(db, input), input, "publish");
  },
  async list_images({ db, input }) {
    const page = await listOriginals(db, input.unused === true, inputText(input, "cursor"));
    const items = await Promise.all(
      page.items.map(async (item) => ({
        ...item,
        originalUrl: `/api/images/originals/${item.id}`,
        variants: (
          await db
            .prepare(
              "SELECT id,width,height FROM media_variants WHERE original_id=? AND state='ready' ORDER BY id",
            )
            .bind(item.id)
            .all()
        ).results,
      })),
    );
    return { items, next: page.next };
  },
  async attach_image({ event, db, input }) {
    const id = inputText(input, "variantId");
    if (
      !imageIdPattern.test(id) ||
      !(await db
        .prepare("SELECT id FROM media_variants WHERE id=? AND state='ready'")
        .bind(id)
        .first()) ||
      !(await event.platform.env.IMAGES.head(`images/variants/${id}`))
    )
      throw new ToolError("NOT_FOUND", "配信画像が見つかりません");
    return { url: `/images/variants/${id}` };
  },
  async export_original_image({ event, input }) {
    const id = inputText(input, "originalId");
    if (
      !imageIdPattern.test(id) ||
      !(await event.platform.env.IMAGES.head(`images/originals/${id}`))
    )
      throw new ToolError("NOT_FOUND", "元画像が見つかりません");
    return { url: `/api/images/originals/${id}` };
  },
  async delete_post({ event, db, manager, input }) {
    const post = await visiblePost(event, inputText(input, "identifier"), manager);
    if (post.updated_at !== input.expectedVersion)
      throw new ToolError("CONFLICT", "記事が変更されています。再取得してください");
    const images = await postImageIds(db, post.id);
    if (!(await deletePost(db, post.id, inputText(input, "expectedVersion"))))
      throw new ToolError("CONFLICT", "記事が変更または削除されています");
    // 記事は消えている。配信用画像の整理に失敗しても削除は成功として返し（再試行させない）、定期処理（cron）に回収を任せる。
    try {
      await removeUnusedVariants(db, event.platform.env.IMAGES, images);
    } catch (error) {
      console.error("Media cleanup after delete failed", post.id, error);
      return {
        deleted: post.id,
        originalsPreserved: true,
        warning: "記事は削除しました。配信用画像の整理は失敗したため、定期処理で回収します",
      };
    }
    return { deleted: post.id, originalsPreserved: true };
  },
  async cleanup_unused_images({ event, db }) {
    await collectUnusedImages(db, event.platform.env.IMAGES);
    return { originalsPreserved: true };
  },
};
/** サーバーで実行できるツール。別の入り口（MCPなど）はこの一覧からツールを公開する。 */
export const serverToolNames: string[] = Object.keys(handlers);

export async function executeServerTool(
  event: RequestEventCommon,
  name: string,
  raw: unknown,
  access?: ToolAccess,
): Promise<unknown> {
  const input = validateInput(name, raw);
  const definition = catalog.find((entry) => entry.name === name)!;
  // access を渡す入り口は認可と送信元の検証を済ませている。従来の呼び出しはここで管理者を確認する。
  if (!access && definition.scope !== "public") await requireManager(event);
  const db = database(event);
  const handler = handlers[definition.name];
  if (!handler)
    throw new ToolError("WRONG_CONTEXT", "このツールは記事の編集画面で実行してください");
  return handler({ event, db, input, manager: access?.manager ?? (await canManagePosts(event)) });
}

function exportTarget(value: unknown): ExportTarget {
  if (value === "canonical" || value === "github" || value === "zenn" || value === "qiita")
    return value;
  throw new ToolError("INVALID_INPUT", "未対応の出力形式です");
}
