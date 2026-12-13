import { withDraftRequest, REQUEST_SAFETY_TTL_MS } from "./webmcp-request";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { executeServerTool, searchPosts, outline, serverToolNames } from "./webmcp";
import { savePostContent, findPost } from "./posts";
import { CONTENT_SCHEMA_VERSION, EMPTY_DOCUMENT } from "../content/document";
import { catalog, ToolError } from "../webmcp/catalog";
import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";
import { isRecord } from "../content/record";
import { onPost } from "../routes/api/webmcp/index";
import { ANONYMOUS_BODY_BYTES, MAX_BODY_BYTES } from "./request-body";
vi.mock("~/dev/manager", () => ({
  DEV_MANAGER_COOKIE: "blog_dev_manager",
  isDevServer: vi.fn(() => false),
}));
const opened: DatabaseSync[] = [];
afterEach(() => {
  opened.splice(0).forEach((db) => db.close());
  vi.mocked(isDevServer).mockReturnValue(false);
});
function setup() {
  const sql = new DatabaseSync(":memory:");
  opened.push(sql);
  sql.exec(readFileSync("migrations/0001_initial.sql", "utf8"));
  sql.exec(readFileSync("migrations/0002_webmcp_requests.sql", "utf8"));
  sql.exec(readFileSync("migrations/0003_webmcp_request_lifecycle.sql", "utf8"));
  sql.exec(readFileSync("migrations/0004_media_delivery.sql", "utf8"));
  for (const file of [
    "0005_media_history.sql",
    "0006_media_lease_grace.sql",
    "0007_retire_legacy_media.sql",
    "0008_post_drafts.sql",
    "0010_post_save_token.sql",
  ])
    sql.exec(readFileSync("migrations/" + file, "utf8"));
  class Statement {
    constructor(
      public query: string,
      public args: SQLInputValue[] = [],
    ) {}
    bind(...args: SQLInputValue[]) {
      return new Statement(this.query, args);
    }
    async first() {
      return sql.prepare(this.query).get(...this.args) ?? null;
    }
    async all() {
      return { results: sql.prepare(this.query).all(...this.args) };
    }
    async run() {
      return { meta: { changes: Number(sql.prepare(this.query).run(...this.args).changes) } };
    }
  }
  const adapter = {
    prepare: (query: string) => new Statement(query),
    async batch(statements: Statement[]) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  // Minimal D1 adapter backed by real transactional SQLite.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  const db = adapter as unknown as D1Database;
  const insert = (id: string, status: string, title: string) =>
    sql
      .prepare(
        "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,?,?,'[\"日本語\"]','2026-09-01','2026-09-01','2026-09-01',?)",
      )
      .run(
        id,
        status,
        title,
        JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "本文だけの検索語 100%" }] },
          ],
        }),
      );
  return { db, sql, insert };
}
type ToolEvent = Parameters<typeof executeServerTool>[0];
/** Access 設定を持たない要求。管理者権限は開発用クッキー（開発サーバーでのみ有効）か access 引数で与える。 */
function toolEvent(db: D1Database, options: { manager?: boolean; origin?: string } = {}) {
  const event = {
    platform: { env: { DB: db } },
    env: { get: () => undefined },
    url: new URL("https://blog.example/api/webmcp"),
    request: new Request("https://blog.example/api/webmcp", {
      method: "POST",
      headers: { Origin: options.origin ?? "https://blog.example" },
    }),
    sharedMap: new Map(),
    cookie: {
      get: (name: string) =>
        options.manager && name === DEV_MANAGER_COOKIE ? { value: "1" } : null,
    },
    error: (status: number, message: string) => Object.assign(new Error(message), { status }),
  };
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return event as unknown as ToolEvent;
}
const manager = { manager: true };
const postId = (suffix: string) => `01ARZ3NDEKTSV4RRFFQ69G5${suffix.padStart(3, "0")}`;
function record(value: unknown) {
  if (!isRecord(value)) throw new Error("応答がオブジェクトではありません");
  return value;
}
function rows(value: unknown) {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error("応答が一覧ではありません");
  return value.map(record);
}
function text(value: unknown) {
  if (typeof value !== "string") throw new Error("応答が文字列ではありません");
  return value;
}
it("searches body text, scopes tags/dates/cursors and excludes drafts", async () => {
  const { db, insert } = setup();
  for (let index = 0; index < 23; index++)
    insert(`01ARZ3NDEKTSV4RRFFQ69G5${String(index).padStart(3, "0")}`, "published", `記事${index}`);
  insert("01ARZ3NDEKTSV4RRFFQ69G5ZZZ", "draft", "秘密");
  const first = await searchPosts(db, false, {
    query: "検索語",
    tag: "日本語",
    from: "2026-09-01",
  });
  expect(first.items).toHaveLength(20);
  expect(first.next).toBeTruthy();
  const second = await searchPosts(db, false, {
    query: "検索語",
    tag: "日本語",
    from: "2026-09-01",
    cursor: first.next,
  });
  expect(second.items).toHaveLength(3);
  expect(new Set([...first.items, ...second.items].map((post) => post.id)).size).toBe(23);
  await expect(searchPosts(db, true, { cursor: first.next })).rejects.toThrow();
  expect((await searchPosts(db, false, { query: "秘密" })).items).toHaveLength(0);
  expect((await searchPosts(db, true, { query: "秘密" })).items).toHaveLength(1);
  expect((await searchPosts(db, false, { query: "100%" })).items).toHaveLength(20);
  expect((await searchPosts(db, false, { query: "100_" })).items).toHaveLength(0);
  expect((await searchPosts(db, false, { from: "2026-09-02" })).items).toHaveLength(0);
});
it("rejects stale saves without overwriting the saved document", async () => {
  const { db, insert } = setup(),
    id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  insert(id, "draft", "old");
  const input = {
    formatVersion: 2,
    bodyFormat: "tiptap-json",
    contentSchemaVersion: CONTENT_SCHEMA_VERSION,
    body: EMPTY_DOCUMENT,
    title: "new",
    status: "draft",
    tags: [],
    expectedVersion: "2026-09-01",
  };
  await savePostContent(db, id, input);
  await expect(savePostContent(db, id, { ...input, title: "stale" })).rejects.toThrow("CONFLICT");
  expect((await findPost(db, id))?.title).toBe("new");
});
it("outlines top-level sections without confusing nested headings", () => {
  expect(
    outline({
      type: "doc",
      content: [
        { type: "blockquote", content: [{ type: "heading", attrs: { level: 2 } }] },
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "節" }] },
      ],
    }),
  ).toEqual([{ block: 1, section: 0, level: 3, text: "節" }]);
});

it("derives the server tools from the catalog and rejects browser-only tools", async () => {
  const { db } = setup(),
    event = toolEvent(db);
  const server = catalog.filter((tool) => tool.location === "server").map((tool) => tool.name);
  expect(serverToolNames).toEqual(expect.arrayContaining(server));
  expect(new Set(serverToolNames).size).toBe(serverToolNames.length);
  for (const name of serverToolNames) expect(catalog.some((tool) => tool.name === name)).toBe(true);
  await expect(executeServerTool(event, "open_post", { identifier: "x" })).rejects.toMatchObject({
    code: "WRONG_CONTEXT",
  });
  await expect(
    executeServerTool(event, "publish_post", { expectedState: "x" }, manager),
  ).rejects.toMatchObject({ code: "WRONG_CONTEXT" });
  await expect(executeServerTool(event, "unknown", {}, manager)).rejects.toMatchObject({
    code: "UNKNOWN_TOOL",
  });
});

it("lists only published posts without a manager and pages with the returned cursor", async () => {
  const { db, insert } = setup(),
    event = toolEvent(db);
  for (let index = 0; index < 23; index++)
    insert(postId(String(index).padStart(3, "0")), "published", `記事${index}`);
  insert(postId("ZZZ"), "draft", "秘密");
  const first = record(await executeServerTool(event, "list_posts", {}));
  const second = record(await executeServerTool(event, "list_posts", { cursor: first.next }));
  expect(rows(first.items)).toHaveLength(20);
  expect(rows(second.items)).toHaveLength(3);
  expect(new Set([...rows(first.items), ...rows(second.items)].map((post) => post.id)).size).toBe(
    23,
  );
  expect(JSON.stringify([first, second])).not.toContain("秘密");
});

it("lists unpublished posts and working drafts of published posts, newest first", async () => {
  const { db, insert } = setup(),
    event = toolEvent(db);
  for (let index = 0; index < 23; index++)
    insert(postId(String(index).padStart(3, "0")), "draft", `下書き${index}`);
  for (const suffix of ["P01", "P02", "P03"]) insert(postId(suffix), "published", "公開だけ");
  const editing = postId("ZZZ");
  insert(editing, "published", "公開済み");
  const saved = record(
    await executeServerTool(
      event,
      "save_draft",
      { identifier: editing, expectedVersion: "2026-09-01", title: "作業中" },
      manager,
    ),
  );
  const first = record(await executeServerTool(event, "list_drafts", {}, manager));
  const second = record(
    await executeServerTool(event, "list_drafts", { cursor: first.next }, manager),
  );
  const items = [...rows(first.items), ...rows(second.items)];
  expect(items).toHaveLength(24);
  expect(new Set(items.map((post) => post.id)).size).toBe(24);
  expect(JSON.stringify(items)).not.toContain("公開だけ");
  expect(second.next).toBeNull();
  // 作業下書きを保存した記事が最新、続きは更新時刻が同じためidの降順。
  expect(items.at(0)).toEqual({
    id: editing,
    title: "作業中",
    subtitle: null,
    description: null,
    tags: ["日本語"],
    status: "published",
    has_draft: 1,
    canonical_alias: null,
    published_at: "2026-09-01",
    created_at: "2026-09-01",
    updated_at: saved.version,
    url: `/blog/${editing}`,
    version: saved.version,
  });
  expect(items.at(1)).toEqual({
    id: postId("22"),
    title: "下書き22",
    subtitle: null,
    description: null,
    tags: ["日本語"],
    status: "draft",
    has_draft: 0,
    canonical_alias: null,
    published_at: "2026-09-01",
    created_at: "2026-09-01",
    updated_at: "2026-09-01",
    url: `/blog/${postId("22")}`,
    version: "2026-09-01",
  });
  expect(items.at(-1)?.id).toBe(postId("0"));
  for (const cursor of ["not-json", "[1,2]", JSON.stringify(["2026-09-01"])])
    await expect(
      executeServerTool(event, "list_drafts", { cursor }, manager),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});

it("saves working drafts without touching the published revision and publishes on request", async () => {
  const { db, sql } = setup(),
    event = toolEvent(db);
  const created = record(
    await executeServerTool(event, "create_draft", { requestId: "lifecycle" }, manager),
  );
  const target = text(created.id);
  const getDraft = async () =>
    record(await executeServerTool(event, "get_draft", { identifier: target }, manager));
  const live = () => sql.prepare("SELECT * FROM posts WHERE id=?").get(target);
  const body = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "保存済みの本文" }] }],
  };
  expect(created.url).toBe(`/blog/${target}?edit=1`);
  const empty = await getDraft();
  expect(empty).toMatchObject({
    id: target,
    title: "無題",
    status: "draft",
    has_draft: 0,
    url: `/blog/${target}`,
    body: EMPTY_DOCUMENT,
  });
  expect(empty).not.toHaveProperty("editing_state");
  const draft = record(
    await executeServerTool(
      event,
      "save_draft",
      {
        identifier: target,
        expectedVersion: text(empty.version),
        title: "公開する題名",
        body,
        publishedAt: "2026-12-01",
      },
      manager,
    ),
  );
  expect(draft).toMatchObject({
    id: target,
    url: `/blog/${target}`,
    status: "draft",
    hasDraft: true,
    publishedAt: "2026-12-01T00:00:00.000Z",
  });
  expect(live()).toMatchObject({ title: "無題", status: "draft" });
  expect(await getDraft()).toMatchObject({
    title: "公開する題名",
    has_draft: 1,
    version: draft.version,
  });
  const published = record(
    await executeServerTool(
      event,
      "publish_saved_post",
      { identifier: target, expectedVersion: text(draft.version) },
      manager,
    ),
  );
  expect(published).toMatchObject({
    id: target,
    url: `/blog/${target}`,
    status: "published",
    hasDraft: false,
    publishedAt: "2026-12-01T00:00:00.000Z",
  });
  const revision = live();
  expect(revision).toMatchObject({ title: "公開する題名", status: "published" });
  expect(sql.prepare("SELECT count(*) AS n FROM post_drafts WHERE id=?").get(target)?.n).toBe(0);
  // 公開済み記事への保存は作業下書きだけを更新する。省略した項目は現在の内容を維持する。
  const saved = record(
    await executeServerTool(
      event,
      "save_draft",
      { identifier: target, expectedVersion: text(published.version), title: "作業中の題名" },
      manager,
    ),
  );
  expect(saved).toMatchObject({
    id: target,
    url: `/blog/${target}`,
    status: "published",
    hasDraft: true,
    publishedAt: "2026-12-01T00:00:00.000Z",
  });
  expect(live()).toEqual(revision);
  const working = await getDraft();
  expect(working).toMatchObject({
    id: target,
    title: "作業中の題名",
    status: "published",
    has_draft: 1,
    body,
    subtitle: null,
    description: null,
    tags: [],
    published_at: "2026-12-01T00:00:00.000Z",
    url: `/blog/${target}`,
    version: saved.version,
  });
  expect(working).not.toHaveProperty("editing_state");
  expect(text(working.markdown)).toContain("作業中の題名");
  expect(await executeServerTool(event, "get_post", { identifier: target })).toMatchObject({
    title: "公開する題名",
  });
  expect(await executeServerTool(event, "get_post", { identifier: target }, manager)).toMatchObject(
    { title: "作業中の題名", has_draft: 1 },
  );
  // 版が古い保存と公開は競合として拒否し、どちらの内容も変えない。
  const stale = { identifier: target, expectedVersion: text(published.version) };
  await expect(
    executeServerTool(event, "save_draft", { ...stale, title: "競合" }, manager),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    executeServerTool(event, "publish_saved_post", stale, manager),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(live()).toEqual(revision);
  expect(sql.prepare("SELECT title FROM post_drafts WHERE id=?").get(target)?.title).toBe(
    "作業中の題名",
  );
  const updated = record(
    await executeServerTool(
      event,
      "publish_saved_post",
      { identifier: target, expectedVersion: text(saved.version) },
      manager,
    ),
  );
  expect(updated).toMatchObject({ id: target, status: "published", hasDraft: false });
  expect(sql.prepare("SELECT status,title FROM posts WHERE id=?").get(target)).toEqual({
    status: "published",
    title: "作業中の題名",
  });
  expect(sql.prepare("SELECT count(*) AS n FROM post_drafts WHERE id=?").get(target)?.n).toBe(0);
});

it("reports canonical URLs for the revision each save and publication committed", async () => {
  const { db, sql, insert } = setup();
  const id = postId("64");
  insert(id, "published", "公開する題名");
  sql.prepare("UPDATE posts SET canonical_alias=? WHERE id=?").run("published-url", id);
  const event = toolEvent(db);
  const original = record(await executeServerTool(event, "get_draft", { identifier: id }, manager));
  const first = record(
    await executeServerTool(
      event,
      "save_draft",
      {
        identifier: id,
        expectedVersion: text(original.version),
        alias: "next-url",
      },
      manager,
    ),
  );
  const second = record(
    await executeServerTool(
      event,
      "save_draft",
      {
        identifier: id,
        expectedVersion: text(first.version),
        title: "次の題名",
      },
      manager,
    ),
  );
  expect(first.url).toBe("/blog/published-url");
  expect(second.url).toBe("/blog/published-url");

  const batch = db.batch.bind(db);
  const spy = vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
    const result = await batch(statements);
    const published = await findPost(db, id, false);
    if (!published) throw new Error("expected published revision");
    await savePostContent(db, id, {
      formatVersion: 2,
      contentSchemaVersion: CONTENT_SCHEMA_VERSION,
      bodyFormat: "tiptap-json",
      expectedVersion: published.updated_at,
      intent: "save",
      title: published.title,
      body: published.body,
      alias: "future-draft-url",
    });
    return result;
  });
  try {
    const published = record(
      await executeServerTool(
        event,
        "publish_saved_post",
        {
          identifier: id,
          expectedVersion: text(second.version),
        },
        manager,
      ),
    );
    expect(published.url).toBe("/blog/next-url");
    expect((await findPost(db, id, false))?.updated_at).toBe(published.version);
    expect((await findPost(db, id, true))?.canonical_alias).toBe("future-draft-url");
  } finally {
    spy.mockRestore();
  }
});

it("keeps version conflicts, alias input errors, and validation rejections distinct", async () => {
  const { db, sql } = setup(),
    event = toolEvent(db);
  const missing = postId("FFF");
  await expect(
    executeServerTool(event, "get_draft", { identifier: missing }, manager),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const name of ["save_draft", "publish_saved_post"])
    await expect(
      executeServerTool(event, name, { identifier: missing, expectedVersion: "v" }, manager),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const create = async (requestId: string) =>
    text(record(await executeServerTool(event, "create_draft", { requestId }, manager)).id);
  const a = await create("alias-a"),
    b = await create("alias-b");
  const version = async (id: string) =>
    text(record(await executeServerTool(event, "get_draft", { identifier: id }, manager)).version);
  await executeServerTool(
    event,
    "save_draft",
    { identifier: a, expectedVersion: await version(a), alias: "same-name", title: "" },
    manager,
  );
  await expect(
    executeServerTool(
      event,
      "save_draft",
      { identifier: b, expectedVersion: await version(b), alias: "same-name" },
      manager,
    ),
  ).rejects.toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("URL別名") });
  expect(sql.prepare("SELECT canonical_alias FROM post_drafts WHERE id=?").get(b)).toBeUndefined();
  // 公開前の検証は保存・公開のメッセージのまま、競合とは別の REJECTED で伝える。
  const emptyTitle = { identifier: a, expectedVersion: await version(a) };
  const failure = await executeServerTool(event, "publish_saved_post", emptyTitle, manager).catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ToolError);
  expect(failure).toMatchObject({
    code: "REJECTED",
    message: "公開時はタイトルが必要です（200文字以内）",
  });
  expect(sql.prepare("SELECT status FROM posts WHERE id=?").get(a)).toEqual({ status: "draft" });
  expect(sql.prepare("SELECT count(*) AS n FROM post_drafts WHERE id=?").get(a)?.n).toBe(1);
  // 検証の失敗（ValidationError）だけを REJECTED にする。別名や公開日の形式も同じ。
  for (const [values, message] of [
    [{ alias: "Not An Alias" }, /^エイリアスは/],
    [{ publishedAt: "2026-02-30" }, /^公開日を確認してください$/],
  ] as const)
    await expect(
      executeServerTool(
        event,
        "save_draft",
        { identifier: a, expectedVersion: await version(a), ...values },
        manager,
      ),
    ).rejects.toMatchObject({ code: "REJECTED", message: expect.stringMatching(message) });
});

it("keeps failures that are not validation out of REJECTED", async () => {
  const { db } = setup(),
    event = toolEvent(db);
  const id = text(
    record(await executeServerTool(event, "create_draft", { requestId: "internal" }, manager)).id,
  );
  const expectedVersion = text(
    record(await executeServerTool(event, "get_draft", { identifier: id }, manager)).version,
  );
  // D1 の失敗や不具合の文言（D1_ などの印を持たないものも）を、利用者向けの検証の拒否として返さない。
  vi.spyOn(db, "batch").mockRejectedValueOnce(new Error("internal detail"));
  const failure = await executeServerTool(
    event,
    "save_draft",
    { identifier: id, expectedVersion, title: "保存" },
    manager,
  ).catch((error: unknown) => error);
  expect(failure).not.toBeInstanceOf(ToolError);
  expect(failure).toMatchObject({ message: "internal detail" });
});

/** /api/webmcp の疑似 event。dev の管理者 Cookie で管理者を表す。 */
function route(db: D1Database, body: string, options: { manager?: boolean } = {}) {
  const sent: { status: number; body: unknown }[] = [];
  const event = {
    platform: { env: { DB: db } },
    env: { get: () => undefined },
    url: new URL("https://blog.example/api/webmcp"),
    request: new Request("https://blog.example/api/webmcp", {
      method: "POST",
      headers: { Origin: "https://blog.example", "Content-Type": "application/json" },
      body,
    }),
    sharedMap: new Map(),
    headers: new Headers(),
    cookie: {
      get: (name: string) =>
        options.manager && name === DEV_MANAGER_COOKIE ? { value: "1" } : null,
    },
    json: (status: number, value: unknown) => sent.push({ status, body: value }),
    error: (status: number, message: string) => Object.assign(new Error(message), { status }),
  };
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return { event: event as unknown as Parameters<typeof onPost>[0], sent };
}
const call = (name: string, input: unknown) => JSON.stringify({ name, input });

describe("WebMCP route", () => {
  it("bounds the body before reading it, by whether the caller is the manager", async () => {
    vi.mocked(isDevServer).mockReturnValue(true);
    const { db } = setup();
    const padded = call("search_posts", {}).padEnd(ANONYMOUS_BODY_BYTES + 1);
    const anonymous = route(db, padded);
    await onPost(anonymous.event);
    expect(anonymous.sent).toEqual([
      {
        status: 413,
        body: { ok: false, error: { code: "INVALID_INPUT", message: "入力が長すぎます" } },
      },
    ]);
    const small = route(db, call("search_posts", {}).padEnd(ANONYMOUS_BODY_BYTES));
    await onPost(small.event);
    expect(small.sent).toEqual([
      { status: 200, body: { ok: true, data: { items: [], next: null } } },
    ]);
    // 管理者は catalog が受け付ける大きさ（3バイトの文字で埋めた入力）まで送れる。
    const large = route(db, call("search_posts", {}).padEnd(1_000_000), { manager: true });
    await onPost(large.event);
    expect(large.sent).toMatchObject([{ status: 200, body: { ok: true } }]);
    const tooLarge = route(db, call("search_posts", {}).padEnd(MAX_BODY_BYTES + 1), {
      manager: true,
    });
    await onPost(tooLarge.event);
    expect(tooLarge.sent).toMatchObject([{ status: 413 }]);
  });

  it("returns internal failure text only to the manager", async () => {
    vi.mocked(isDevServer).mockReturnValue(true);
    const { db } = setup();
    // D1 の失敗の代わり。内部の文言を持つ ToolError 以外の失敗。
    const prepare = vi.spyOn(db, "prepare").mockImplementation(() => {
      throw new Error("internal detail");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const anonymous = route(db, call("search_posts", {}));
    await onPost(anonymous.event);
    expect(anonymous.sent).toEqual([
      {
        status: 400,
        body: { ok: false, error: { code: "FAILED", message: "処理できませんでした" } },
      },
    ]);
    const owner = route(db, call("search_posts", {}), { manager: true });
    await onPost(owner.event);
    expect(owner.sent).toEqual([
      { status: 400, body: { ok: false, error: { code: "FAILED", message: "internal detail" } } },
    ]);
    error.mockRestore();
    prepare.mockRestore();
    // ToolError は利用者向けの文言なので、だれにでも返す。
    const invalid = route(db, call("search_posts", { from: "x" }));
    await onPost(invalid.event);
    expect(invalid.sent).toEqual([
      {
        status: 400,
        body: {
          ok: false,
          error: { code: "INVALID_INPUT", message: "fromは YYYY-MM-DD の日付です" },
        },
      },
    ]);
  });
});

it("keeps the Access check for the browser route and replaces it when access is supplied", async () => {
  vi.mocked(isDevServer).mockReturnValue(true);
  const { db, insert } = setup();
  const secret = postId("ZZZ");
  insert(secret, "draft", "秘密");
  // 開発用クッキーもAccessトークンも無い要求は、公開ツールだけを実行できる。
  const anonymous = toolEvent(db);
  await expect(executeServerTool(anonymous, "list_drafts", {})).rejects.toMatchObject({
    status: 403,
    message: "Cloudflare Accessへのログインが必要です",
  });
  await expect(executeServerTool(anonymous, "get_editor_state", {})).rejects.toMatchObject({
    status: 403,
  });
  expect(await executeServerTool(anonymous, "search_posts", { query: "秘密" })).toMatchObject({
    items: [],
  });
  // 管理者クッキーがあっても同一生成元からの要求だけを受け付ける。
  const foreign = { manager: true, origin: "https://evil.example" };
  await expect(executeServerTool(toolEvent(db, foreign), "list_drafts", {})).rejects.toMatchObject({
    status: 403,
    message: "送信元が不正です",
  });
  expect(
    await executeServerTool(toolEvent(db, { manager: true }), "list_drafts", {}),
  ).toMatchObject({
    items: [{ id: secret }],
  });
  expect(
    await executeServerTool(toolEvent(db, { manager: true }), "search_posts", { query: "秘密" }),
  ).toMatchObject({ items: [{ id: secret }] });
  // list_posts は管理者や access でも公開記事だけを返す。
  expect(await executeServerTool(toolEvent(db, { manager: true }), "list_posts", {})).toMatchObject(
    {
      items: [],
    },
  );
  // accessを渡す呼び出し元は認可と生成元の検証を済ませており、可視範囲はaccess.managerで決まる。
  const caller = toolEvent(db, foreign);
  expect(await executeServerTool(caller, "list_drafts", {}, manager)).toMatchObject({
    items: [{ id: secret }],
  });
  expect(await executeServerTool(caller, "list_posts", {}, manager)).toMatchObject({ items: [] });
  expect(
    await executeServerTool(caller, "get_draft", { identifier: secret }, manager),
  ).toMatchObject({ id: secret, title: "秘密" });
  expect(
    await executeServerTool(caller, "search_posts", { query: "秘密" }, { manager: false }),
  ).toMatchObject({ items: [] });
  await expect(
    executeServerTool(caller, "get_post", { identifier: secret }, { manager: false }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("removes the guard on success and treats a completed request ID as a new request", async () => {
  const { db, sql } = setup();
  const first = await withDraftRequest(db, "request", async (id) => {
    expect(sql.prepare("SELECT post_id FROM webmcp_requests").get()?.post_id).toBe(id);
    return id;
  });
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
  const second = await withDraftRequest(db, "request", async (id) => id);
  expect(second).not.toBe(first);
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
});

it("removes the guard when creation fails", async () => {
  const { db, sql } = setup();
  await expect(
    withDraftRequest(db, "failed", async () => {
      throw new Error("creation failed");
    }),
  ).rejects.toThrow("creation failed");
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
});

it("rejects overlapping requests without releasing the active owner's guard", async () => {
  const { db, sql } = setup();
  await withDraftRequest(db, "overlap", async (id) => {
    const work = vi.fn();
    await expect(withDraftRequest(db, "overlap", work)).rejects.toMatchObject({ code: "BUSY" });
    expect(work).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT post_id FROM webmcp_requests").get()?.post_id).toBe(id);
  });
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
});

it("uses expiry only when cleanup fails and reclaims leftovers at the next creation", async () => {
  const { db, sql } = setup();
  const originalPrepare = db.prepare.bind(db);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const prepare = vi.spyOn(db, "prepare").mockImplementation((query) => {
    if (query.startsWith("DELETE FROM webmcp_requests WHERE request_id="))
      throw new Error("cleanup unavailable");
    return originalPrepare(query);
  });
  try {
    expect(await withDraftRequest(db, "leftover", async () => "created")).toBe("created");
    expect(warning).toHaveBeenCalledOnce();
    const row = sql.prepare("SELECT expires_at FROM webmcp_requests").get()!;
    expect(Number(row.expires_at)).toBeGreaterThan(Date.now());
    expect(Number(row.expires_at)).toBeLessThanOrEqual(Date.now() + REQUEST_SAFETY_TTL_MS);
  } finally {
    prepare.mockRestore();
    warning.mockRestore();
  }
  sql.prepare("UPDATE webmcp_requests SET expires_at=0").run();
  await withDraftRequest(db, "next", async () => {
    expect(
      sql.prepare("SELECT 1 FROM webmcp_requests WHERE request_id='leftover'").get(),
    ).toBeUndefined();
  });
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
});

it("an old finally cannot remove a newer owner after safety expiry", async () => {
  const { db, sql } = setup();
  let newer: Promise<string> | undefined;
  let release!: () => void;
  await withDraftRequest(db, "replace", async () => {
    sql.prepare("UPDATE webmcp_requests SET expires_at=0").run();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    newer = withDraftRequest(db, "replace", async (id) => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return id;
    });
    await ready;
  });
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(1);
  release();
  await newer;
  expect(sql.prepare("SELECT count(*) AS n FROM webmcp_requests").get()?.n).toBe(0);
});
