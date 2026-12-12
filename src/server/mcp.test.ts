import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { RequestHandler } from "@qwik.dev/router";
import { testDatabase } from "../../tests/helpers/database";
import { EMPTY_DOCUMENT } from "../content/document";
import { isRecord } from "../content/record";
import { catalog, toolDescription } from "../webmcp/catalog";
import { onDelete, onGet, onPost } from "../routes/mcp/index";
import { handleMcpRequest, type McpResponse } from "./mcp";
import { requiredScope, scopeLevels } from "./mcp-auth";
import { serverToolNames } from "./webmcp";
import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";

vi.mock("~/dev/manager", () => ({
  DEV_MANAGER_COOKIE: "blog_dev_manager",
  isDevServer: vi.fn(() => false),
}));
type McpEvent = Parameters<typeof handleMcpRequest>[0];
type RouteEvent = Parameters<RequestHandler>[0];
type Sql = ReturnType<typeof testDatabase>["sql"];
const opened: ReturnType<typeof testDatabase>[] = [];
afterEach(() => {
  opened.splice(0).forEach(({ sql }) => sql.close());
  vi.mocked(isDevServer).mockReturnValue(false);
});
const postId = (suffix: number) => `01ARZ3NDEKTSV4RRFFQ69G5${String(suffix).padStart(3, "0")}`;
const client = (id: string, scopes: string[]) => ({ id, token: `${id}-token`, scopes });
const clients = (...entries: unknown[]) => JSON.stringify(entries);
const tokenHeader = (token: string) => ({ Authorization: `Bearer ${token}` });
const bearer = (id: string) => tokenHeader(`${id}-token`);
const definition = (name: string) => catalog.find((entry) => entry.name === name)!;
const rpc = (id: unknown, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});
const tool = (id: unknown, name: string, args: unknown = {}) =>
  rpc(id, "tools/call", { name, arguments: args });
/** MCP_CLIENTS を返す疑似 event。要求は呼び出しごとに作り、設定は config で差し替えられる。 */
function setup(mcpClients?: string) {
  const test = testDatabase();
  opened.push(test);
  const config = { clients: mcpClients };
  const call = (message: unknown, headers: Record<string, string> = {}, manager = false) => {
    const request = new Request("https://blog.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof message === "string" ? message : JSON.stringify(message),
    });
    const event = {
      platform: { env: { DB: test.db, IMAGES: { delete: async () => {} } } },
      env: { get: (name: string) => (name === "MCP_CLIENTS" ? config.clients : undefined) },
      url: new URL(request.url),
      request,
      sharedMap: new Map(),
      cookie: {
        get: (name: string) => (manager && name === DEV_MANAGER_COOKIE ? { value: "1" } : null),
      },
    };
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    return handleMcpRequest(event as unknown as McpEvent);
  };
  return { ...test, call, config };
}
/** ルートの疑似 event。send / json の引数を記録し、error は status を持つ Error を返す。 */
function route(payload?: string, headers: Record<string, string> = {}, method = "POST") {
  const test = testDatabase();
  opened.push(test);
  const sent: { status: number; body: unknown }[] = [];
  const options = payload === undefined ? { method, headers } : { method, headers, body: payload };
  const fake = {
    platform: { env: { DB: test.db } },
    env: { get: () => undefined },
    url: new URL("https://blog.example/mcp"),
    request: new Request("https://blog.example/mcp", options),
    sharedMap: new Map(),
    cookie: { get: () => null },
    headers: new Headers(),
    send: (status: number, value: unknown) => sent.push({ status, body: value }),
    json: (status: number, value: unknown) => sent.push({ status, body: value }),
    error: (status: number, message: string) => Object.assign(new Error(message), { status }),
  };
  return {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    event: fake as unknown as RouteEvent,
    sent,
    headers: fake.headers,
  };
}
const insert = (sql: Sql, id: string, status: "draft" | "published", title: string) =>
  sql
    .prepare(
      "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,?,?,'[\"日本語\"]','2026-09-01','2026-09-01','2026-09-01',?)",
    )
    .run(id, status, title, JSON.stringify(EMPTY_DOCUMENT));
const statusOf = (sql: Sql, id: string) =>
  sql.prepare("SELECT status FROM posts WHERE id=?").get(id)?.status;
function text(value: unknown) {
  if (typeof value !== "string") throw new Error("応答が文字列ではありません");
  return value;
}
function body(response: McpResponse) {
  if (!isRecord(response.body)) throw new Error("応答に本文がありません");
  return response.body;
}
function result(response: McpResponse) {
  const value = body(response).result;
  if (!isRecord(value)) throw new Error("応答にresultがありません");
  return value;
}
function contentText(response: McpResponse) {
  const value = result(response).content;
  if (!Array.isArray(value)) throw new Error("応答にcontentがありません");
  const items: unknown[] = value;
  return items.map((item) => (isRecord(item) ? item.text : undefined)).join("");
}
/** 成功したツール結果。text は structuredContent と同じ内容。 */
function data(response: McpResponse) {
  expect(response.status).toBe(200);
  const value = result(response);
  if (!isRecord(value.structuredContent)) throw new Error("応答にstructuredContentがありません");
  expect(value.isError).toBe(false);
  expect(contentText(response)).toBe(JSON.stringify(value.structuredContent));
  return value.structuredContent;
}
function failureText(response: McpResponse) {
  expect(response.status).toBe(200);
  expect(result(response).isError).toBe(true);
  return contentText(response);
}
function errorOf(response: McpResponse) {
  const value = body(response).error;
  if (!isRecord(value)) throw new Error("応答にerrorがありません");
  return {
    status: response.status,
    id: body(response).id,
    code: value.code,
    message: value.message,
  };
}
const unauthorized = { status: 401, code: -32001, message: "認証が必要です" };
const forbidden = { status: 403, code: -32001, message: "権限が不足しています" };

describe("MCP protocol", () => {
  it("initializes with the requested protocol version and identifies the server", async () => {
    const { call } = setup();
    expect(await call(rpc(1, "initialize", { protocolVersion: "2025-06-18" }))).toEqual({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "amas-blog", version: "1.0.0" },
        },
      },
    });
    expect(body(await call(rpc("init", "initialize")))).toMatchObject({
      id: "init",
      result: { protocolVersion: "2025-03-26" },
    });
  });

  it("answers ping with the sent id and stays silent on notifications", async () => {
    const { call, sql } = setup();
    for (const id of ["abc", 7, null])
      expect(await call(rpc(id, "ping"))).toEqual({
        status: 200,
        body: { jsonrpc: "2.0", id, result: {} },
      });
    for (const method of ["notifications/initialized", "notifications/cancelled", "tools/call"])
      expect(
        await call(
          rpc(undefined, method, { name: "create_draft", arguments: { requestId: "silent" } }),
        ),
      ).toEqual({ status: 202 });
    // 通知は実行しない。
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0);
    expect(errorOf(await call(rpc(2, "resources/list")))).toEqual({
      status: 200,
      id: 2,
      code: -32601,
      message: "Method not found",
    });
  });

  it("rejects batches, unreadable JSON and malformed requests", async () => {
    const { call } = setup();
    expect(errorOf(await call([rpc(1, "ping")]))).toEqual({
      status: 200,
      id: null,
      code: -32600,
      message: "Invalid Request",
    });
    expect(errorOf(await call("{"))).toEqual({
      status: 200,
      id: null,
      code: -32700,
      message: "Parse error",
    });
    expect(errorOf(await call(""))).toMatchObject({ code: -32700 });
    expect(errorOf(await call({ jsonrpc: "2.0", id: "x", method: 5 }))).toMatchObject({
      id: "x",
      code: -32600,
    });
    // id が文字列・数値・null 以外のときは、応答の id を null にする。
    expect(await call(rpc({ nested: true }, "ping"))).toEqual({
      status: 200,
      body: { jsonrpc: "2.0", id: null, result: {} },
    });
  });

  it("lists the server tools from the catalog with MCP annotations", async () => {
    const { call } = setup();
    const listed = result(await call(rpc(1, "tools/list"))).tools;
    if (!Array.isArray(listed) || !listed.every(isRecord))
      throw new Error("toolsが一覧ではありません");
    const names = listed.map((entry) => entry.name);
    expect(names).toEqual(
      catalog.filter((entry) => serverToolNames.includes(entry.name)).map((entry) => entry.name),
    );
    for (const name of ["list_posts", "save_draft", "publish_saved_post", "search_posts"])
      expect(names).toContain(name);
    for (const name of ["open_post", "get_editor_state", "publish_post", "update_draft"])
      expect(names).not.toContain(name);
    for (const entry of listed)
      expect(entry.inputSchema).toBe(definition(String(entry.name)).inputSchema);
    for (const [name, readOnlyHint, destructiveHint] of [
      ["list_posts", true, false],
      ["save_draft", false, false],
      ["publish_saved_post", false, true],
    ] as const)
      expect(listed.find((entry) => entry.name === name)).toEqual({
        name,
        description: toolDescription(definition(name), "mcp"),
        inputSchema: definition(name).inputSchema,
        annotations: { readOnlyHint, destructiveHint },
      });
    // 面ごとの説明上書き：mcp 上書き・共通説明・webmcp 上書きがそれぞれ解決される。
    expect(listed.find((entry) => entry.name === "attach_image")?.description).toBe(
      definition("attach_image").descriptions.mcp,
    );
    expect(listed.find((entry) => entry.name === "list_posts")?.description).toBe(
      definition("list_posts").description,
    );
    expect(listed.find((entry) => entry.name === "create_draft")?.description).toBe(
      definition("create_draft").description,
    );
    expect(toolDescription(definition("create_draft"), "webmcp")).toBe(
      definition("create_draft").descriptions.webmcp,
    );
  });
});

describe("MCP authorization", () => {
  it("derives the required scope from the catalog", () => {
    expect(scopeLevels).toEqual({ read: 0, "draft-read": 1, "draft-write": 2, publish: 3 });
    for (const [name, scope] of [
      ["search_posts", "read"],
      ["get_post_outline", "read"],
      ["list_drafts", "draft-read"],
      ["get_draft", "draft-read"],
      ["save_draft", "draft-write"],
      ["create_draft", "draft-write"],
      ["publish_saved_post", "publish"],
      ["delete_post", "publish"],
    ] as const)
      expect(requiredScope(name)).toBe(scope);
    expect(() => requiredScope("unknown")).toThrow(
      expect.objectContaining({ code: "UNKNOWN_TOOL" }),
    );
  });

  it("lets anonymous callers read published posts only", async () => {
    const { call, sql } = setup();
    insert(sql, postId(1), "published", "公開された記事");
    insert(sql, postId(2), "draft", "秘密の下書き");
    const search = async (headers: Record<string, string> = {}) =>
      data(await call(tool(1, "search_posts", {}), headers)).items;
    expect(await search()).toEqual([expect.objectContaining({ id: postId(1) })]);
    expect(data(await call(tool(2, "get_post", { identifier: postId(1) })))).toMatchObject({
      id: postId(1),
      title: "公開された記事",
      status: "published",
    });
    expect(failureText(await call(tool(3, "get_post", { identifier: postId(2) })))).toBe(
      "NOT_FOUND: 記事が見つかりません",
    );
    // 無効なトークンでも公開ツールは読める。下書きは見せない。
    expect(await search(bearer("unknown"))).toEqual([expect.objectContaining({ id: postId(1) })]);
    // 結果が配列のツールは text だけを返す。
    const tags = await call(tool(4, "list_tags"));
    expect(result(tags)).not.toHaveProperty("structuredContent");
    expect(contentText(tags)).toBe(JSON.stringify([{ tag: "日本語", count: 1 }]));
  });

  it("asks for authentication before running a tool that is not public", async () => {
    const { call, sql } = setup();
    const denied = await call(tool(1, "create_draft", { requestId: "anonymous" }));
    expect(denied.status).toBe(401);
    expect(errorOf(denied)).toEqual({ ...unauthorized, id: 1 });
    for (const headers of [bearer("unknown"), { Authorization: "Basic writer-token" }])
      expect(errorOf(await call(tool(2, "list_drafts"), headers))).toMatchObject(unauthorized);
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0);
  });

  it("lets a draft-write token create, save and read a working draft but not publish", async () => {
    const { call, sql } = setup(clients(client("writer", ["draft-write"])));
    const run = (id: unknown, name: string, args: unknown) =>
      call(tool(id, name, args), bearer("writer"));
    const id = text(data(await run(1, "create_draft", { requestId: "mcp" })).id);
    const version = text(data(await run(2, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(3, "save_draft", {
        identifier: id,
        expectedVersion: version,
        title: "保存した下書き",
      }),
    );
    expect(saved).toMatchObject({ id, status: "draft", hasDraft: true });
    expect(data(await run(4, "get_draft", { identifier: id }))).toMatchObject({
      title: "保存した下書き",
      has_draft: 1,
    });
    const denied = await run(5, "publish_saved_post", {
      identifier: id,
      expectedVersion: text(saved.version),
    });
    expect(errorOf(denied)).toEqual({ ...forbidden, id: 5 });
    // 削除は公開と同じ段階を要求する。保存は作業下書きに留まる。
    expect(
      errorOf(
        await run(6, "delete_post", { identifier: id, expectedVersion: text(saved.version) }),
      ),
    ).toMatchObject(forbidden);
    expect(sql.prepare("SELECT status,title FROM posts WHERE id=?").get(id)).toEqual({
      status: "draft",
      title: "無題",
    });
  });

  it("publishes a saved draft and deletes the post with a publish token", async () => {
    const { call, sql } = setup(clients(client("publisher", ["publish"])));
    const run = (id: unknown, name: string, args: unknown) =>
      call(tool(id, name, args), bearer("publisher"));
    const id = text(data(await run(1, "create_draft", { requestId: "publish" })).id);
    const version = text(data(await run(2, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(3, "save_draft", {
        identifier: id,
        expectedVersion: version,
        title: "公開する題名",
      }),
    );
    expect(
      data(
        await run(4, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toMatchObject({ id, url: `/blog/${id}`, status: "published", hasDraft: false });
    expect(sql.prepare("SELECT status,title FROM posts WHERE id=?").get(id)).toEqual({
      status: "published",
      title: "公開する題名",
    });
    expect(sql.prepare("SELECT count(*) AS n FROM post_drafts WHERE id=?").get(id)?.n).toBe(0);
    // 公開後は匿名でも読める。
    const published = data(await call(tool(5, "get_post", { identifier: id })));
    expect(published).toMatchObject({ id, title: "公開する題名" });
    expect(
      data(
        await run(6, "delete_post", { identifier: id, expectedVersion: text(published.version) }),
      ),
    ).toEqual({ deleted: id, originalsPreserved: true });
    expect(statusOf(sql, id)).toBeUndefined();
  });

  it("shows drafts to a draft-read token without letting it write", async () => {
    const { call, sql } = setup(clients(client("reader", ["draft-read"])));
    insert(sql, postId(1), "draft", "下書きだけの記事");
    const run = (id: unknown, name: string, args: unknown) =>
      call(tool(id, name, args), bearer("reader"));
    expect(data(await run(1, "list_drafts", {})).items).toEqual([
      expect.objectContaining({ id: postId(1) }),
    ]);
    expect(data(await run(2, "search_posts", {})).items).toEqual([
      expect.objectContaining({ id: postId(1) }),
    ]);
    expect(data(await run(3, "get_post", { identifier: postId(1) }))).toMatchObject({
      title: "下書きだけの記事",
      has_draft: 0,
    });
    for (const [name, args] of [
      ["create_draft", { requestId: "reader" }],
      ["save_draft", { identifier: postId(1), expectedVersion: "2026-09-01" }],
    ] as const)
      expect(errorOf(await run(4, name, args))).toMatchObject(forbidden);
  });

  it("follows changes to MCP_CLIENTS for the same token", async () => {
    const { call, config, sql } = setup(clients(client("editor", ["draft-write"])));
    const create = (id: number) =>
      call(tool(id, "create_draft", { requestId: `request-${id}` }), bearer("editor"));
    expect(data(await create(1))).toMatchObject({
      url: expect.stringMatching(/^\/blog\/[0-9A-HJKMNP-TV-Z]{26}\?edit=1$/),
    });
    // スコープを減らすと同じトークンでも書き込みを拒否する。
    config.clients = clients(client("editor", ["draft-read"]));
    expect(errorOf(await create(2))).toMatchObject(forbidden);
    // トークンを差し替えると旧トークンは使えず、新しいトークンが使える。
    config.clients = clients({ id: "editor", token: "rotated", scopes: ["draft-write"] });
    expect(errorOf(await create(3))).toMatchObject(unauthorized);
    const rotated = await call(tool(4, "create_draft", { requestId: "rotated" }), {
      Authorization: "Bearer rotated",
    });
    expect(data(rotated)).toHaveProperty("id");
    // 設定を外すと管理ツールは再び認証を求める。
    config.clients = undefined;
    expect(errorOf(await create(5))).toMatchObject(unauthorized);
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(2);
  });

  it("ignores unreadable client entries without dropping the valid ones", async () => {
    const { call } = setup(
      clients(
        null,
        "text",
        { id: "no-token" },
        { id: "number", token: 12 },
        { id: "", token: "empty-id" },
        { token: "no-id" },
        { id: "writer", token: "writer-token", scopes: ["draft-write", "admin", 3] },
        { id: "reader", token: "reader-token" },
      ),
    );
    for (const token of ["no-id", "empty-id", "12"])
      expect(errorOf(await call(tool(1, "list_drafts"), tokenHeader(token)))).toMatchObject(
        unauthorized,
      );
    // scopes の無い要素は公開ツールだけを許す。未知のスコープは無視する。
    expect(errorOf(await call(tool(2, "list_drafts"), tokenHeader("reader-token")))).toMatchObject(
      forbidden,
    );
    expect(data(await call(tool(3, "search_posts"), tokenHeader("reader-token"))).items).toEqual(
      [],
    );
    expect((await call(tool(4, "list_drafts"), tokenHeader("writer-token"))).status).toBe(200);
    expect(
      errorOf(
        await call(
          tool(5, "publish_saved_post", { identifier: postId(1), expectedVersion: "v" }),
          tokenHeader("writer-token"),
        ),
      ),
    ).toMatchObject(forbidden);
    // 解析できない設定と配列でない設定は、呼び出し元なしとして扱う。
    for (const raw of ["{", '{"id":"writer","token":"writer-token"}'])
      expect(
        errorOf(await setup(raw).call(tool(6, "list_drafts"), tokenHeader("writer-token"))),
      ).toMatchObject(unauthorized);
  });

  it("grants Access managers every scope only where the session is trusted", async () => {
    // 本番と同じ設定では、開発用Cookieを管理者にしない。
    expect(errorOf(await setup().call(tool(1, "list_drafts"), {}, true))).toMatchObject(
      unauthorized,
    );
    vi.mocked(isDevServer).mockReturnValue(true);
    const { call, sql } = setup();
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), {}, true);
    const id = text(data(await run(2, "create_draft", { requestId: "manager" })).id);
    const version = text(data(await run(3, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(4, "save_draft", {
        identifier: id,
        expectedVersion: version,
        title: "管理者の下書き",
      }),
    );
    expect(
      data(
        await run(5, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toMatchObject({ id, status: "published" });
    expect(statusOf(sql, id)).toBe("published");
    expect(data(await call(tool(6, "get_post", { identifier: id })))).toMatchObject({
      title: "管理者の下書き",
    });
  });

  it("compares tokens through SHA-256 digests", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    try {
      const { call } = setup(clients(client("writer", ["draft-write"])));
      expect((await call(tool(1, "list_drafts"), bearer("writer"))).status).toBe(200);
      expect((await call(tool(2, "list_drafts"), bearer("unknown"))).status).toBe(401);
      expect(digest).toHaveBeenCalled();
      expect(digest.mock.calls.every(([algorithm]) => algorithm === "SHA-256")).toBe(true);
    } finally {
      digest.mockRestore();
    }
  });

  it("returns tool failures as results and rejects names the server cannot run", async () => {
    const { call, sql } = setup(clients(client("publisher", ["publish"])));
    const run = (id: unknown, name: string, args: unknown) =>
      call(tool(id, name, args), bearer("publisher"));
    expect(failureText(await call(tool(1, "get_post")))).toBe(
      "INVALID_INPUT: identifierが必要です",
    );
    expect(failureText(await call(tool(2, "get_post", { identifier: postId(404) })))).toBe(
      "NOT_FOUND: 記事が見つかりません",
    );
    const id = text(data(await run(3, "create_draft", { requestId: "failures" })).id);
    const version = text(data(await run(4, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(5, "save_draft", { identifier: id, expectedVersion: version, title: "" }),
    );
    // 公開検証のエラーは ToolError ではないため、ブラウザの経路と同じ失敗の形で返す。
    expect(
      failureText(
        await run(6, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toBe("FAILED: 公開時はタイトルが必要です（200文字以内）");
    expect(statusOf(sql, id)).toBe("draft");
    expect(
      failureText(await run(7, "save_draft", { identifier: id, expectedVersion: version })),
    ).toMatch(/^CONFLICT: /);
    // 実行できないツール名は認証より前にパラメータエラーとして弾く。
    for (const [index, name] of [
      "open_post",
      "get_editor_state",
      "publish_post",
      "update_draft",
      "unknown",
    ].entries())
      expect(errorOf(await call(tool(10 + index, name)))).toEqual({
        status: 200,
        id: 10 + index,
        code: -32602,
        message: "Invalid params",
      });
    for (const params of [{ name: 5 }, {}, "ping"])
      expect(errorOf(await call(rpc(20, "tools/call", params)))).toMatchObject({ code: -32602 });
  });
});

/** ハンドラーの拒否。同期的に投げる error も promise の拒否も同じ形で受ける。 */
async function rejection(run: () => unknown) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("拒否されませんでした");
}

describe("MCP route", () => {
  it("keeps the route same-origin, uncached and limited to POST with a bounded body", async () => {
    expect(await rejection(() => onPost(route(" ".repeat(560_001)).event))).toMatchObject({
      status: 400,
    });
    expect(
      await rejection(() => onPost(route("{}", { Origin: "https://evil.example" }).event)),
    ).toMatchObject({ status: 403, message: "送信元が不正です" });
    for (const [handler, method] of [
      [onGet, "GET"],
      [onDelete, "DELETE"],
    ] as const)
      expect(await rejection(() => handler(route(undefined, {}, method).event))).toMatchObject({
        status: 405,
      });
    // 同一生成元と、Origin を送らないサーバー間のクライアントを受け付ける。
    const notification = route(JSON.stringify(rpc(undefined, "notifications/initialized")), {
      Origin: "https://blog.example",
    });
    await onPost(notification.event);
    expect(notification.sent).toEqual([{ status: 202, body: "" }]);
    expect(notification.headers.get("Cache-Control")).toBe("private, no-store");
    // 境界の長さは受け付ける。
    const limit = route(JSON.stringify(rpc(1, "ping")).padEnd(560_000));
    await onPost(limit.event);
    expect(limit.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
    expect(limit.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
