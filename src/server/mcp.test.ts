import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { RequestHandler } from "@qwik.dev/router";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
  type JWK,
} from "jose";
import { testDatabase } from "../../tests/helpers/database";
import { EMPTY_DOCUMENT } from "../content/document";
import { isRecord } from "../content/record";
import { catalog, toolDescription } from "../webmcp/catalog";
import { onDelete, onGet, onPost } from "../routes/mcp/index";
import { ANONYMOUS_BODY_BYTES, MAX_BODY_BYTES } from "./request-body";
import { mcpToolNames, respondTo, type McpResponse } from "./mcp";
import { authorizeMcp, requiredScope, scopeLevels, toolScopes } from "./mcp-auth";
import { serverToolNames } from "./webmcp";
import {
  AUDIT_DENIED_PER_MINUTE,
  AUDIT_MAX_DENIED_ROWS,
  AUDIT_MAX_ROWS,
  AUDIT_MAX_SNAPSHOT_BYTES,
  AUDIT_ROW_COST_BYTES,
  AUDIT_CALLER_PINNED_BYTES,
} from "./mcp-audit";
import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";

vi.mock("~/dev/manager", () => ({
  DEV_MANAGER_COOKIE: "blog_dev_manager",
  isDevServer: vi.fn(() => false),
}));
type McpEvent = Parameters<typeof respondTo>[0];
type RouteEvent = Parameters<RequestHandler>[0];
type Sql = ReturnType<typeof testDatabase>["sql"];
const opened: ReturnType<typeof testDatabase>[] = [];
afterEach(() => {
  opened.splice(0).forEach(({ sql }) => sql.close());
  vi.mocked(isDevServer).mockReturnValue(false);
});
const postId = (suffix: number) => `01ARZ3NDEKTSV4RRFFQ69G5${String(suffix).padStart(3, "0")}`;
/** Access のチームドメインと、/auth/login と /mcp を保護する2つのアプリの AUD。 */
const team = "https://test.cloudflareaccess.com",
  loginAudience = "login-aud",
  mcpAudience = "mcp-aud";
let privateKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [jwk] });
  // ルート経由の呼び出しは authorizeMcp に鍵を渡せないため、公開鍵の取得先だけを偽装する。
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string | URL) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url !== `${team}/cdn-cgi/access/certs`) throw new Error(`想定外の取得要求です: ${url}`);
      return Response.json({ keys: [jwk] });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());
/** Access のアプリケーショントークン。aud で出所（/mcp 用アプリか /auth/login）を切り替える。 */
function token(audience: string, claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: team,
    aud: [audience],
    type: "app",
    iat: now,
    exp: now + 60,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(privateKey);
}
/** /mcp 用アプリで認証されたサービストークン。common_name は Client ID で、sub は空。 */
const serviceToken = (clientId: string) => token(mcpAudience, { sub: "", common_name: clientId });
/** /auth/login で認証された利用者のセッション。 */
const userToken = (email: string) => token(loginAudience, { sub: "person", email });
/** Service Auth を通過した要求。エッジが JWT をヘッダーに注入する。 */
const assertion = (jwt: string) => ({ "Cf-Access-Jwt-Assertion": jwt });
/** /auth/login のセッションを持つブラウザー。ホスト全体に送られる Cookie。 */
const session = (jwt: string) => ({ Cookie: `CF_Authorization=${jwt}` });
/** MCP_ACCESS_SCOPES のJSON。 */
const scopes = (...entries: unknown[]) => JSON.stringify(entries);
const definition = (name: string) => catalog.find((entry) => entry.name === name)!;
const rpc = (id: unknown, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});
const tool = (id: unknown, name: string, args: unknown = {}) =>
  rpc(id, "tools/call", { name, arguments: args });
/** Access 設定と MCP_ACCESS_SCOPES を返す疑似 event。要求は呼び出しごとに作り、設定は config で差し替えられる。 */
function setup(mcpScopes?: string) {
  const test = testDatabase();
  opened.push(test);
  const config: Record<string, string | undefined> = {
    ACCESS_TEAM_DOMAIN: team,
    ACCESS_AUD: loginAudience,
    MCP_ACCESS_AUD: mcpAudience,
    MCP_ACCESS_SCOPES: mcpScopes,
  };
  /** テストごとに差し替えられる D1 と R2。 */
  const env: { DB: D1Database; IMAGES: { delete(key: string): Promise<void> } } = {
    DB: test.db,
    IMAGES: { delete: async () => {} },
  };
  const eventOf = (request: Request, manager: boolean) => ({
    platform: { env },
    env: { get: (name: string) => (Object.hasOwn(config, name) ? config[name] : undefined) },
    url: new URL(request.url),
    request,
    sharedMap: new Map(),
    cookie: {
      get: (name: string) => (manager && name === DEV_MANAGER_COOKIE ? { value: "1" } : null),
    },
  });
  const call = async (message: unknown, headers: Record<string, string> = {}, manager = false) => {
    const request = new Request("https://blog.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof message === "string" ? message : JSON.stringify(message),
    });
    const event = eventOf(request, manager);
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    return respondTo(event as unknown as McpEvent, await request.text());
  };
  /** 認可だけを確かめる。鍵はテスト用引数で渡す。 */
  const authorize = (name: string, headers: Record<string, string> = {}, manager = false) =>
    authorizeMcp(
      eventOf(new Request("https://blog.example/mcp", { headers }), manager),
      name,
      keys,
    );
  return { ...test, call, authorize, config, env };
}
/** ルートの疑似 event。send / json の引数を記録し、error は status を持つ Error を返す。 */
function route(
  payload?: string,
  headers: Record<string, string> = {},
  method = "POST",
  config: Record<string, string> = {},
) {
  const test = testDatabase();
  opened.push(test);
  const sent: { status: number; body: unknown }[] = [];
  const options = payload === undefined ? { method, headers } : { method, headers, body: payload };
  const fake = {
    platform: { env: { DB: test.db } },
    env: { get: (name: string) => (Object.hasOwn(config, name) ? config[name] : undefined) },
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
/** catalog の順で、その段階までに使える MCP のツール。 */
const upTo = (scope: keyof typeof scopeLevels) =>
  catalog
    .map((entry) => entry.name)
    .filter(
      (name) =>
        mcpToolNames.includes(name) && scopeLevels[requiredScope(name)] <= scopeLevels[scope],
    );

/** mcp_audit の行。 */
const rows = (sql: Sql) =>
  sql
    .prepare(
      "SELECT caller,origin,scope,tool,post_id,outcome,note,previous_json,previous_bytes FROM mcp_audit ORDER BY id",
    )
    .all();
const previousOf = (value: unknown) => {
  if (!isRecord(value) || typeof value.previous_json !== "string")
    throw new Error("previous_json がありません");
  const parsed: unknown = JSON.parse(value.previous_json);
  if (!isRecord(parsed)) throw new Error("previous_json がオブジェクトではありません");
  return parsed;
};
/** save_draft の入力。本文の文字で埋めて、JSON にした長さを length 単位にそろえる。 */
function saveInput(filler: string) {
  return {
    identifier: postId(404),
    expectedVersion: "v",
    body: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: filler }] }],
    },
  };
}
/** JSON にした入力がちょうど length 単位になる save_draft。本文は3バイトの「あ」で埋める。 */
const input = (length: number) =>
  saveInput("あ".repeat(length - JSON.stringify(saveInput("")).length));
/** すべての非ASCII文字を \uXXXX で書く（Python の json.dumps の既定と同じ）。 */
const asciiOnly = (json: string) =>
  json.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const unauthorized = { status: 401, code: -32001, message: "認証が必要です" };
/** ヘッダーの資格情報を検証できなかった呼び出し。公開ツールでも匿名にせず 401 で返す。 */
const rejectedToken = { status: 401, code: -32001, message: "Access のトークンを確認できません" };
/** 段階の不足は HTTP 200 のツールのエラーとして返す。 */
const forbidden = "FORBIDDEN: 権限が不足しています";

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
    // 版を送らないときと、対応していない版のときは最新の対応版を返し、送られた文字列は返さない。
    for (const params of [undefined, { protocolVersion: "x".repeat(10_000) }])
      expect(body(await call(rpc("init", "initialize", params)))).toMatchObject({
        id: "init",
        result: { protocolVersion: "2025-11-25" },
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
    // jsonrpc が 2.0 でない要求は受け付けない。
    for (const jsonrpc of [undefined, "1.0"])
      expect(errorOf(await call({ jsonrpc, id: "v", method: "ping" }))).toMatchObject({
        id: "v",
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
    const owner = session(await userToken("owner@example.test"));
    const listed = result(await call(rpc(1, "tools/list"), owner)).tools;
    if (!Array.isArray(listed) || !listed.every(isRecord))
      throw new Error("toolsが一覧ではありません");
    const names = listed.map((entry) => entry.name);
    expect(names).toEqual(
      catalog.filter((entry) => mcpToolNames.includes(entry.name)).map((entry) => entry.name),
    );
    // 編集画面への挿入が本体の attach_image は、サーバーで動いても MCP には出さない。
    expect(serverToolNames).toContain("attach_image");
    expect(names).not.toContain("attach_image");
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
    expect(listed.find((entry) => entry.name === "export_original_image")?.description).toBe(
      definition("export_original_image").descriptions.mcp,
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

  it("lists only the tools the caller's level allows", async () => {
    const { call } = setup(
      scopes(
        { identity: "reader", scopes: ["draft-read"] },
        { identity: "writer", scopes: ["draft-write"] },
        { identity: "publisher", scopes: ["publish"] },
      ),
    );
    const names = async (headers: Record<string, string> = {}) => {
      const listed = result(await call(rpc(1, "tools/list"), headers)).tools;
      if (!Array.isArray(listed) || !listed.every(isRecord))
        throw new Error("toolsが一覧ではありません");
      return listed.map((entry) => String(entry.name));
    };
    const publicTools = upTo("read");
    expect(publicTools).toEqual([
      "search_posts",
      "list_posts",
      "get_post",
      "get_post_outline",
      "list_tags",
      "export_post",
    ]);
    // 匿名と対応付けのないトークンは公開ツールだけ、対応付けたトークンはその段階まで。
    expect(await names()).toEqual(publicTools);
    expect(await names(assertion(await serviceToken("unmapped")))).toEqual(publicTools);
    expect(await names(assertion(await serviceToken("reader")))).toEqual(upTo("draft-read"));
    expect(await names(assertion(await serviceToken("writer")))).toEqual(upTo("draft-write"));
    const publisher = await names(assertion(await serviceToken("publisher")));
    expect(publisher).toEqual(upTo("publish"));
    expect(publisher).toContain("publish_saved_post");
    expect(publisher).not.toContain("delete_post");
    // /auth/login の利用者はすべてのツールを見る。
    expect(await names(session(await userToken("owner@example.test")))).toEqual(upTo("admin"));
    expect(upTo("admin").toSorted()).toEqual(mcpToolNames.toSorted());
    // ヘッダーのトークンを検証できなければ、一覧も 401 で断る。
    expect(errorOf(await call(rpc(2, "tools/list"), assertion("forged")))).toEqual({
      ...rejectedToken,
      id: 2,
    });
  });
});

describe("MCP authorization", () => {
  it("requires an explicit scope for every tool exposed on /mcp", () => {
    expect(scopeLevels).toEqual({
      read: 0,
      "draft-read": 1,
      "draft-write": 2,
      publish: 3,
      admin: 4,
    });
    // MCP で出すツールは mcp-auth の toolScopes とここに段階を書く。注釈から導かず、段階を決めてから出す。
    const expected: Record<string, string> = {
      search_posts: "read",
      list_posts: "read",
      list_tags: "read",
      get_post: "read",
      get_post_outline: "read",
      export_post: "read",
      list_images: "draft-read",
      export_original_image: "draft-read",
      list_drafts: "draft-read",
      get_draft: "draft-read",
      save_draft: "draft-write",
      create_draft: "draft-write",
      publish_saved_post: "publish",
      // 消すと戻せない操作は、公開できるトークンにも既定では許さない。
      delete_post: "admin",
      cleanup_unused_images: "admin",
    };
    expect(mcpToolNames.toSorted()).toEqual(Object.keys(expected).toSorted());
    for (const [name, scope] of Object.entries(expected)) expect(requiredScope(name)).toBe(scope);
    // 対応表は注釈から導かない。MCP で出すツールに欠けがあればここで落とす。
    for (const name of mcpToolNames) expect(Object.hasOwn(toolScopes, name), name).toBe(true);
    expect(Object.keys(toolScopes).toSorted()).toEqual(mcpToolNames.toSorted());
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
    // ヘッダーのトークンを検証できなければ、公開ツールでも匿名にすり替えず 401 で返す。
    expect(errorOf(await call(tool(5, "search_posts", {}), assertion("forged")))).toEqual({
      ...rejectedToken,
      id: 5,
    });
    // 検証できない Cookie はブラウザーが自動で送るものなので、匿名として公開記事だけを返す。
    expect(await search(session("forged"))).toEqual([expect.objectContaining({ id: postId(1) })]);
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
    expect(errorOf(await call(tool(2, "list_drafts"), assertion("forged")))).toMatchObject(
      rejectedToken,
    );
    expect(
      errorOf(await call(tool(3, "list_drafts"), { Authorization: "Basic writer" })),
    ).toMatchObject(unauthorized);
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0);
  });

  it("no longer accepts bearer tokens", async () => {
    // 旧 MCP_CLIENTS と同じ文字列を対応付けに書いても、Authorization ヘッダーは認証にならない。
    const { call, sql } = setup(scopes({ identity: "writer-token", scopes: ["publish"] }));
    expect(
      errorOf(
        await call(tool(1, "create_draft", { requestId: "bearer" }), {
          Authorization: "Bearer writer-token",
        }),
      ),
    ).toEqual({ ...unauthorized, id: 1 });
    expect(
      errorOf(await call(tool(2, "list_drafts"), { Authorization: "Bearer writer-token" })),
    ).toMatchObject(unauthorized);
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0);
  });

  it("lets a draft-write service token create, save and read a working draft but not publish", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const headers = assertion(await serviceToken("writer"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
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
    expect(failureText(denied)).toBe(forbidden);
    // 削除は admin を要求する。保存は作業下書きに留まる。
    expect(
      failureText(
        await run(6, "delete_post", { identifier: id, expectedVersion: text(saved.version) }),
      ),
    ).toBe(forbidden);
    expect(sql.prepare("SELECT status,title FROM posts WHERE id=?").get(id)).toEqual({
      status: "draft",
      title: "無題",
    });
  });

  it("publishes a saved draft with a publish identity and deletes the post only with admin", async () => {
    const { call, sql } = setup(
      scopes(
        { identity: "publisher", scopes: ["publish"] },
        { identity: "administrator", scopes: ["admin"] },
      ),
    );
    const headers = assertion(await serviceToken("publisher"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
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
    const remove = { identifier: id, expectedVersion: text(published.version) };
    expect(failureText(await run(6, "delete_post", remove))).toBe(forbidden);
    expect(
      data(
        await call(tool(7, "delete_post", remove), assertion(await serviceToken("administrator"))),
      ),
    ).toEqual({ deleted: id, originalsPreserved: true });
    expect(statusOf(sql, id)).toBeUndefined();
  });

  it("shows drafts to a draft-read service token without letting it write", async () => {
    const { call, sql } = setup(scopes({ identity: "reader", scopes: ["draft-read"] }));
    insert(sql, postId(1), "draft", "下書きだけの記事");
    const headers = assertion(await serviceToken("reader"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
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
      expect(failureText(await run(4, name, args))).toBe(forbidden);
  });

  it("lets an authenticated service token without a mapping read only, answering a tool error instead of 401", async () => {
    const { call, sql } = setup();
    insert(sql, postId(1), "published", "公開された記事");
    insert(sql, postId(2), "draft", "秘密の下書き");
    const headers = assertion(await serviceToken("unmapped"));
    // 認証は済んでいるため、下書きは見えず、非公開ツールは HTTP 200 のツールのエラー（FORBIDDEN）で弾く。
    expect(data(await call(tool(1, "search_posts", {}), headers)).items).toEqual([
      expect.objectContaining({ id: postId(1) }),
    ]);
    expect(failureText(await call(tool(2, "list_drafts"), headers))).toBe(forbidden);
    expect(
      failureText(await call(tool(3, "create_draft", { requestId: "unmapped" }), headers)),
    ).toBe(forbidden);
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(2);
  });

  it("rejects invalid, expired and wrong-audience tokens without falling back to a valid cookie", async () => {
    const { call } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const cookie = session(await userToken("owner@example.test"));
    // 同じ鍵で署名した有効なトークンは通る。以下の拒否は検証によるもの。
    const valid = await serviceToken("writer");
    expect((await call(tool(1, "list_drafts"), assertion(valid))).status).toBe(200);
    const parts = valid.split(".");
    parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
    const rejected = [
      "forged",
      parts.join("."),
      await token(mcpAudience, { sub: "", common_name: "writer", exp: 1 }),
      await token("other-audience", { sub: "", common_name: "writer" }),
      await token(mcpAudience, { sub: "", common_name: "writer", type: "service" }),
    ];
    for (const [index, jwt] of rejected.entries())
      expect(
        errorOf(await call(tool(index + 2, "list_drafts"), { ...assertion(jwt), ...cookie })),
      ).toMatchObject(rejectedToken);
  });

  it("grants an /auth/login person every scope, as the site does, whatever the mappings say", async () => {
    const { call, config, sql } = setup();
    const headers = session(await userToken("owner@example.test"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
    // 対応付けのないセッションは管理者として、作成・保存・公開・削除ができる。
    const id = text(data(await run(1, "create_draft", { requestId: "session" })).id);
    const version = text(data(await run(2, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(3, "save_draft", {
        identifier: id,
        expectedVersion: version,
        title: "セッションで保存",
      }),
    );
    expect(
      data(
        await run(4, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toMatchObject({ id, status: "published" });
    const published = data(await run(5, "get_post", { identifier: id }));
    expect(
      data(
        await run(6, "delete_post", { identifier: id, expectedVersion: text(published.version) }),
      ),
    ).toEqual({ deleted: id, originalsPreserved: true });
    expect(statusOf(sql, id)).toBeUndefined();
    // 同じ Cookie で管理画面を使えるため、対応付けや壊れた設定で MCP だけを狭めることはしない。
    for (const [index, raw] of [
      scopes({ identity: "owner@example.test", scopes: ["draft-read"] }),
      "{",
    ].entries()) {
      config.MCP_ACCESS_SCOPES = raw;
      expect(
        data(await run(7 + index, "create_draft", { requestId: `kept-${index}` })),
      ).toHaveProperty("id");
    }
  });

  it("never treats a service token on the login audience as the site manager", async () => {
    const { call, sql } = setup(scopes({ identity: "client", scopes: ["publish"] }));
    // /auth/login のアプリに Service Auth が加わっても、email を持たないトークンは管理者にしない。
    const loginService = await token(loginAudience, { sub: "", common_name: "client" });
    expect(
      errorOf(
        await call(
          tool(1, "create_draft", { requestId: "login-service" }),
          assertion(loginService),
        ),
      ),
    ).toMatchObject(rejectedToken);
    expect(
      errorOf(
        await call(tool(1, "create_draft", { requestId: "login-service" }), session(loginService)),
      ),
    ).toMatchObject(unauthorized);
    // email はあっても sub の無い login トークンも同じ。
    const noSubject = await token(loginAudience, { sub: "", email: "owner@example.test" });
    expect(errorOf(await call(tool(2, "list_drafts"), session(noSubject)))).toMatchObject(
      unauthorized,
    );
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(0);
  });

  it("matches /mcp user identities by email regardless of case", async () => {
    const { call } = setup(scopes({ identity: "Editor@Example.test", scopes: ["draft-read"] }));
    const editor = await token(mcpAudience, { sub: "person", email: "editor@example.TEST" });
    expect((await call(tool(1, "list_drafts"), assertion(editor))).status).toBe(200);
    // 段階は対応付けどおりで、それより上は拒む。
    expect(
      failureText(await call(tool(2, "create_draft", { requestId: "editor" }), assertion(editor))),
    ).toBe(forbidden);
  });

  it("rejects unsigned, wrongly signed, early and incomplete tokens", async () => {
    const { call } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: team, aud: [mcpAudience], type: "app", sub: "", common_name: "writer" };
    const rejected = [
      // alg: none
      new UnsecuredJWT({ ...claims, iat: now, exp: now + 60 }).encode(),
      // HS256 を公開鍵や任意の秘密で署名したもの
      await new SignJWT({ ...claims, iat: now, exp: now + 60 })
        .setProtectedHeader({ alg: "HS256", kid: "test" })
        .sign(new TextEncoder().encode("secret-secret-secret-secret-secret")),
      // 別の発行者
      await token(mcpAudience, {
        sub: "",
        common_name: "writer",
        iss: "https://evil.cloudflareaccess.com",
      }),
      // まだ有効でない
      await token(mcpAudience, { sub: "", common_name: "writer", nbf: now + 3600 }),
      // sub・iat・exp の欠落
      await token(mcpAudience, { common_name: "writer", sub: undefined }),
      await token(mcpAudience, { sub: "", common_name: "writer", iat: undefined }),
      await token(mcpAudience, { sub: "", common_name: "writer", exp: undefined }),
      // 持ち主を特定できない
      await token(mcpAudience, { sub: "" }),
    ];
    for (const [index, jwt] of rejected.entries())
      expect(errorOf(await call(tool(index + 1, "list_drafts"), assertion(jwt)))).toMatchObject(
        rejectedToken,
      );
  });

  it("finds long and mixed-case queries without LIKE patterns", async () => {
    const { call, sql } = setup();
    const title = "Kidney Diuretics " + "あ".repeat(60);
    sql
      .prepare(
        "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,?,?,'[]','2026-09-01','2026-09-01','2026-09-01',?)",
      )
      .run(postId(1), "published", title, JSON.stringify(EMPTY_DOCUMENT));
    for (const query of ["kidney diuretics", "あ".repeat(60), "DIURETICS あ"])
      expect(data(await call(tool(1, "search_posts", { query }))).items).toEqual([
        expect.objectContaining({ id: postId(1) }),
      ]);
    // % や _ は文字どおりに扱う。
    for (const query of ["Kidney%", "K_dney"])
      expect(data(await call(tool(2, "search_posts", { query }))).items).toEqual([]);
  });

  it("reports a service token that Access did not accept instead of answering anonymously", async () => {
    const { authorize, call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    insert(sql, postId(1), "published", "公開された記事");
    const sent = { "CF-Access-Client-Id": "writer", "CF-Access-Client-Secret": "expired" };
    await expect(authorize("search_posts", sent)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const denied = await call(tool(1, "search_posts", {}), sent);
    expect(denied.status).toBe(401);
    // Access が受け付けて JWT を付けたなら、トークンの持ち主で決める。
    expect(
      await authorize("get_post", { ...sent, ...assertion(await serviceToken("writer")) }),
    ).toMatchObject({ clientId: "writer", level: scopeLevels["draft-write"] });
  });

  it("pages a search whose filter is all quotes and backslashes", async () => {
    const { call, sql } = setup();
    const query = '"'.repeat(200);
    const tag = "\\".repeat(100);
    for (let index = 1; index <= 21; index += 1)
      sql
        .prepare(
          "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,?,?,?,'2026-09-01','2026-09-01','2026-09-01',?)",
        )
        .run(
          postId(index),
          "published",
          query,
          JSON.stringify([tag]),
          JSON.stringify(EMPTY_DOCUMENT),
        );
    const first = data(await call(tool(1, "search_posts", { query, tag })));
    expect(first.items).toHaveLength(20);
    const next = data(await call(tool(2, "search_posts", { query, tag, cursor: first.next })));
    expect(next.items).toHaveLength(1);
  });

  it("keeps the search cursor short for control characters and lone surrogates", async () => {
    const { call, sql } = setup();
    // 制御文字と孤立サロゲートは JSON で6文字（埋め込むと7文字）になる。条件を埋め込むと上限を超えていた。
    const query = "\u0001".repeat(100) + "\ud800".repeat(50) + "\udfff".repeat(50);
    const tag = "\u0001".repeat(100);
    for (let index = 1; index <= 21; index += 1)
      sql
        .prepare(
          "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,?,?,?,'2026-09-01','2026-09-01','2026-09-01',?)",
        )
        .run(
          postId(index),
          "published",
          query,
          JSON.stringify([tag]),
          JSON.stringify(EMPTY_DOCUMENT),
        );
    const first = data(await call(tool(1, "search_posts", { query, tag })));
    expect(first.items).toHaveLength(20);
    const cursor = text(first.next);
    expect(cursor.length).toBeLessThan(100);
    const next = data(await call(tool(2, "search_posts", { query, tag, cursor })));
    expect(next.items).toHaveLength(1);
    // 別の条件（孤立サロゲートだけが違うものも）には使えない。
    for (const other of [
      { query: query.replace("\ud800", "\udbff"), tag },
      { query, tag: "\u0002".repeat(100) },
      { tag },
    ])
      expect(failureText(await call(tool(3, "search_posts", { ...other, cursor })))).toBe(
        "INVALID_INPUT: 検索条件とカーソルが一致しません",
      );
  });

  it("treats null arguments as none and reports the published URL after an alias change", async () => {
    const { call } = setup(scopes({ identity: "publisher", scopes: ["publish"] }));
    expect(
      data(await call(rpc(1, "tools/call", { name: "search_posts", arguments: null }))),
    ).toEqual({ items: [], next: null });
    const headers = assertion(await serviceToken("publisher"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
    const id = text(data(await run(2, "create_draft", { requestId: "alias" })).id);
    const version = text(data(await run(3, "get_draft", { identifier: id })).version);
    const saved = data(
      await run(4, "save_draft", {
        identifier: id,
        expectedVersion: version,
        title: "別名つき",
        alias: "named-post",
      }),
    );
    // 保存では公開中のURLは変わらない。
    expect(saved.url).toBe(`/blog/${id}`);
    const published = data(
      await run(5, "publish_saved_post", { identifier: id, expectedVersion: text(saved.version) }),
    );
    expect(published.url).toBe("/blog/named-post");
  });

  it("hides internal failure text from anonymous callers but keeps input errors readable", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    expect(failureText(await call(tool(1, "search_posts", { from: "x" })))).toBe(
      "INVALID_INPUT: fromは YYYY-MM-DD の日付です",
    );
    // D1 の失敗のような ToolError 以外は、匿名には中身を返さない。
    sql.exec("DROP VIEW IF EXISTS posts_unused_probe");
    sql.exec("ALTER TABLE posts RENAME TO posts_hidden");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(failureText(await call(tool(2, "search_posts", {})))).toBe(
      "FAILED: 処理できませんでした",
    );
    // 認証済みでも、下書きを扱えない（対応付けのない）トークンには中身を返さない。
    const unmapped = assertion(await serviceToken("unmapped"));
    expect(failureText(await call(tool(4, "search_posts", {}), unmapped))).toBe(
      "FAILED: 処理できませんでした",
    );
    error.mockRestore();
    sql.exec("ALTER TABLE posts_hidden RENAME TO posts");
    // 入れ子が深すぎる本文は検証で弾く。
    let deep: Record<string, unknown> = { type: "text", text: "x" };
    for (let level = 0; level < 200; level++) deep = { type: "paragraph", content: [deep] };
    const headers = assertion(await serviceToken("writer"));
    expect(
      failureText(
        await call(
          tool(3, "save_draft", { identifier: postId(1), expectedVersion: "v", body: deep }),
          headers,
        ),
      ),
    ).toBe("INVALID_INPUT: bodyの形式が不正です");
  });

  it("follows changes to MCP_ACCESS_SCOPES for the same identity", async () => {
    const { call, config, sql } = setup(scopes({ identity: "editor", scopes: ["draft-write"] }));
    const headers = assertion(await serviceToken("editor"));
    const create = (id: number) =>
      call(tool(id, "create_draft", { requestId: `request-${id}` }), headers);
    expect(data(await create(1))).toMatchObject({
      url: expect.stringMatching(/^\/blog\/[0-9A-HJKMNP-TV-Z]{26}\?edit=1$/),
    });
    // スコープを減らすと同じトークンでも書き込みを拒否する。
    config.MCP_ACCESS_SCOPES = scopes({ identity: "editor", scopes: ["draft-read"] });
    expect(failureText(await create(2))).toBe(forbidden);
    // 対応付けを外すと、認証済みのサービストークンは読み取りだけが残る。
    config.MCP_ACCESS_SCOPES = undefined;
    expect(failureText(await create(3))).toBe(forbidden);
    // 対応付けは要求ごとに読むため、戻せば再び書き込める。
    config.MCP_ACCESS_SCOPES = scopes({ identity: "editor", scopes: ["draft-write"] });
    expect(data(await create(4))).toHaveProperty("id");
    expect(sql.prepare("SELECT count(*) AS n FROM posts").get()?.n).toBe(2);
  });

  it("ignores malformed mappings without dropping the valid ones", async () => {
    const { call } = setup(
      scopes(
        null,
        "text",
        { scopes: ["publish"] },
        { identity: "", scopes: ["publish"] },
        { identity: 12, scopes: ["publish"] },
        { identity: "reader" },
        { identity: "narrow", scopes: "draft-write" },
        { identity: "writer", scopes: ["draft-write", "superuser", 3] },
      ),
    );
    const run = async (id: unknown, name: string, args: unknown, clientId: string) =>
      call(tool(id, name, args), assertion(await serviceToken(clientId)));
    // scopes を持たない要素と、配列でない scopes の要素は読み取りだけを許す。
    for (const [index, clientId] of ["reader", "narrow"].entries())
      expect(failureText(await run(index + 1, "list_drafts", {}, clientId))).toBe(forbidden);
    expect(data(await run(3, "search_posts", {}, "narrow")).items).toEqual([]);
    // 未知のスコープは無視して、有効なスコープだけを残す。
    expect((await run(4, "list_drafts", {}, "writer")).status).toBe(200);
    expect(
      failureText(
        await run(
          5,
          "publish_saved_post",
          { identifier: postId(1), expectedVersion: "v" },
          "writer",
        ),
      ),
    ).toBe(forbidden);
    // 解析できない設定と配列でない設定は、対応付けなしとして扱う。
    for (const raw of ["{", '{"identity":"writer","scopes":["publish"]}']) {
      const other = setup(raw);
      expect(
        failureText(
          await other.call(tool(6, "list_drafts"), assertion(await serviceToken("writer"))),
        ),
      ).toBe(forbidden);
    }
  });

  it("keeps only public reads and /auth/login sessions while MCP_ACCESS_AUD is unset", async () => {
    const { call, config, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    config.MCP_ACCESS_AUD = "";
    insert(sql, postId(1), "published", "公開された記事");
    expect(data(await call(tool(1, "search_posts", {}))).items).toEqual([
      expect.objectContaining({ id: postId(1) }),
    ]);
    // 検証する AUD が無いヘッダーのトークンは、公開ツールでも認証の失敗として返す。
    const headers = assertion(await serviceToken("writer"));
    expect(errorOf(await call(tool(1, "search_posts", {}), headers))).toMatchObject(rejectedToken);
    expect(errorOf(await call(tool(2, "list_drafts"), headers))).toMatchObject(rejectedToken);
    expect(
      (await call(tool(3, "list_drafts"), session(await userToken("owner@example.test")))).status,
    ).toBe(200);
  });

  it("resolves the caller and its level from the verified token", async () => {
    const { authorize } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const anonymous = {
      clientId: null,
      origin: null,
      owner: false,
      level: scopeLevels.read,
      manager: false,
    };
    // /mcp 用アプリのサービストークンは common_name が id で、対応付けした段階を持つ。
    expect(await authorize("get_post", assertion(await serviceToken("writer")))).toEqual({
      clientId: "writer",
      origin: "mcp",
      owner: false,
      level: scopeLevels["draft-write"],
      manager: true,
    });
    // 対応付けのない /mcp 用トークンは読み取りだけ。/auth/login のセッションは email で全スコープ。
    expect(await authorize("get_post", assertion(await serviceToken("unknown")))).toEqual({
      clientId: "unknown",
      origin: "mcp",
      owner: false,
      level: scopeLevels.read,
      manager: false,
    });
    expect(await authorize("get_post", session(await userToken("owner@example.test")))).toEqual({
      clientId: "owner@example.test",
      origin: "login",
      owner: true,
      level: scopeLevels.admin,
      manager: true,
    });
    expect(await authorize("get_post")).toEqual(anonymous);
    // 未認証の書き込みは認証を求め、対応付けのないサービストークンは権限不足で弾く。
    await expect(authorize("create_draft")).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      authorize("create_draft", session(await serviceToken("unknown"))),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("verifies the header before the cookie, by audience, and only for configured audiences", async () => {
    const { authorize, config } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const owner = await userToken("owner@example.test");
    const readOnly = { owner: false, level: scopeLevels.read, manager: false };
    // ヘッダーがあるときは Cookie にフォールバックせず、ヘッダーの持ち主で決める。
    expect(
      await authorize("get_post", {
        ...assertion(await serviceToken("unknown")),
        ...session(owner),
      }),
    ).toEqual({ clientId: "unknown", origin: "mcp", ...readOnly });
    // ヘッダーでも Cookie でも、どちらのアプリのトークンかは AUD で決まる。
    expect(await authorize("get_post", assertion(owner))).toMatchObject({
      clientId: "owner@example.test",
      level: scopeLevels.admin,
    });
    expect(await authorize("get_post", session(await serviceToken("writer")))).toMatchObject({
      clientId: "writer",
      level: scopeLevels["draft-write"],
    });
    // Cookie が複数あるときはどれも使わない。
    expect(
      await authorize("get_post", {
        Cookie: `CF_Authorization=${owner}; CF_Authorization=${owner}`,
      }),
    ).toEqual({ clientId: null, origin: null, ...readOnly });
    // AUD が空の経路は検証しない。
    config.ACCESS_AUD = "";
    expect(await authorize("get_post", session(owner))).toEqual({
      clientId: null,
      origin: null,
      ...readOnly,
    });
    expect(await authorize("get_post", assertion(await serviceToken("writer")))).toMatchObject({
      clientId: "writer",
    });
    // 両方の AUD が同じ値でも、ヘッダーは mcp、Cookie は login の順で当てはまる。
    config.ACCESS_AUD = loginAudience;
    config.MCP_ACCESS_AUD = loginAudience;
    expect(await authorize("get_post", assertion(owner))).toEqual({
      clientId: "owner@example.test",
      origin: "mcp",
      ...readOnly,
    });
    expect(await authorize("get_post", session(owner))).toMatchObject({
      clientId: "owner@example.test",
      level: scopeLevels.admin,
    });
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

  it("returns tool failures as results and rejects names the server cannot run", async () => {
    const { call, sql } = setup(scopes({ identity: "publisher", scopes: ["publish"] }));
    const headers = assertion(await serviceToken("publisher"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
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
    // 保存・公開の検証で断られたものは、理由を付けて REJECTED で返す。
    expect(
      failureText(
        await run(6, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toBe("REJECTED: 公開時はタイトルが必要です（200文字以内）");
    expect(statusOf(sql, id)).toBe("draft");
    expect(
      failureText(await run(7, "save_draft", { identifier: id, expectedVersion: version })),
    ).toMatch(/^CONFLICT: (?!CONFLICT)/);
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

/** 公開中の記事と、あれば作業下書き。本文は1段落で、text で大きさを決める。 */
const doc = (filler: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: filler }] }],
  });
function withDraft(sql: Sql, id: string, base: string, draft: string | null) {
  sql
    .prepare(
      "INSERT INTO posts(id,status,title,tags,created_at,updated_at,published_at,body_json) VALUES(?,'published','公開中の題','[]','2026-09-01','2026-09-01','2026-09-01',?)",
    )
    .run(id, doc(base));
  if (draft !== null)
    sql
      .prepare(
        "INSERT INTO post_drafts(id,title,tags,body_json,published_at,updated_at,save_token) VALUES(?,'作業中の題','[]',?,'2026-09-01','2026-09-02','token')",
      )
      .run(id, doc(draft));
}
/** 過去の行を直接足す。 */
const past = (
  sql: Sql,
  values: {
    at?: string;
    outcome?: string;
    caller?: string;
    tool?: string;
    previous?: string;
    bytes?: number;
    post?: string;
    pinned?: boolean;
  },
) =>
  sql
    .prepare(
      "INSERT INTO mcp_audit(at,caller,origin,scope,tool,outcome,previous_json,previous_bytes,post_id,pinned,operation_id) VALUES(?,?,'mcp','admin',?,?,?,?,?,?,?)",
    )
    .run(
      values.at ?? new Date().toISOString(),
      values.caller ?? "earlier",
      values.tool ?? "save_draft",
      values.outcome ?? "ok",
      values.previous ?? null,
      values.bytes ?? 0,
      values.post ?? null,
      values.pinned ? 1 : 0,
      crypto.randomUUID(),
    );
const count = (sql: Sql, where: string) =>
  Number(sql.prepare(`SELECT COUNT(*) AS n FROM mcp_audit WHERE ${where}`).get()?.n);

describe("MCP audit", () => {
  it("records writes with the caller, scope and the state a save replaced, and denied writes without it", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const headers = assertion(await serviceToken("writer"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
    const id = text(data(await run(1, "create_draft", { requestId: "audit" })).id);
    const first = text(data(await run(2, "get_draft", { identifier: id })).version);
    const kept = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "残したい本文" }] }],
    };
    const saved = data(
      await run(3, "save_draft", {
        identifier: id,
        expectedVersion: first,
        title: "一回目",
        body: kept,
      }),
    );
    expect(saved).not.toHaveProperty("auditRecorded");
    data(
      await run(4, "save_draft", {
        identifier: id,
        expectedVersion: text(saved.version),
        title: "上書き",
        body: EMPTY_DOCUMENT,
      }),
    );
    // 段階の不足は前の状態なしの denied として残し、読み取りは残さない。
    expect(
      failureText(
        await run(5, "publish_saved_post", {
          identifier: id,
          expectedVersion: text(saved.version),
        }),
      ),
    ).toBe(forbidden);
    data(await run(6, "list_drafts", {}));
    // 匿名と、資格情報を検証できない書き込みの試みは残さない（だれでも D1 への書き込みを起こせないようにする）。
    expect(errorOf(await call(tool(7, "save_draft", { identifier: id })))).toMatchObject(
      unauthorized,
    );
    expect(
      errorOf(await call(tool(8, "delete_post", { identifier: id }), assertion("forged"))),
    ).toMatchObject({ status: 401 });
    const recorded = rows(sql);
    expect(
      recorded.map((row) => [
        row.caller,
        row.origin,
        row.scope,
        row.tool,
        row.post_id,
        row.outcome,
        row.note,
      ]),
    ).toEqual([
      ["writer", "mcp", "draft-write", "create_draft", id, "ok", null],
      ["writer", "mcp", "draft-write", "save_draft", id, "ok", null],
      ["writer", "mcp", "draft-write", "save_draft", id, "ok", null],
      ["writer", "mcp", "draft-write", "publish_saved_post", null, "denied", "FORBIDDEN"],
    ]);
    expect(recorded[0].previous_json).toBeNull();
    expect(previousOf(recorded[1]).editable).toMatchObject({
      id,
      title: "無題",
      updated_at: first,
    });
    // 上書きされた内容（一回目の題と本文）を手で戻せる。
    const replaced = previousOf(recorded[2]).editable;
    expect(replaced).toMatchObject({ id, title: "一回目", body: kept, updated_at: saved.version });
    expect(replaced).not.toHaveProperty("editing_state");
    expect(previousOf(recorded[2])).not.toHaveProperty("base");
    expect(recorded[2].previous_bytes).toBe(
      new TextEncoder().encode(text(recorded[2].previous_json)).byteLength,
    );
    expect(recorded[3].previous_json).toBeNull();
  });

  it("validates the input before reading the previous state and skips saves that change nothing", async () => {
    const { call, sql } = setup();
    const owner = session(await userToken("owner@example.test"));
    insert(sql, postId(1), "published", "公開中の題");
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), owner);
    // 入力が不正なら、前の状態を読まず、行も足さない。
    expect(failureText(await run(1, "save_draft", { identifier: postId(1), title: "題" }))).toBe(
      "INVALID_INPUT: expectedVersionが必要です",
    );
    expect(
      failureText(await run(2, "delete_post", { identifier: postId(1), expectedVersion: 1 })),
    ).toBe("INVALID_INPUT: expectedVersionの形式が不正です");
    expect(rows(sql)).toEqual([]);
    // 何も変えない保存は前の状態を残さず、理由を note に書く。
    const same = data(
      await run(3, "save_draft", {
        identifier: postId(1),
        expectedVersion: "2026-09-01",
        title: "公開中の題",
        body: EMPTY_DOCUMENT,
      }),
    );
    // 古い版の保存は記録も実行もせずに断る（記事が無いときも同じ）。
    expect(
      failureText(
        await run(4, "save_draft", {
          identifier: postId(1),
          expectedVersion: "2026-09-01",
          title: "別の題",
        }),
      ),
    ).toMatch(/^CONFLICT: /);
    expect(
      rows(sql).map((row) => [row.tool, row.post_id, row.outcome, row.note, row.previous_json]),
    ).toEqual([["save_draft", postId(1), "ok", "unchanged", null]]);
    expect(same.version).not.toBe("2026-09-01");
  });

  it("keeps both the working draft and the post beneath it when a post is deleted", async () => {
    const { call, sql } = setup();
    const owner = session(await userToken("owner@example.test"));
    insert(sql, postId(1), "published", "公開中の題");
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), owner);
    const saved = data(
      await run(1, "save_draft", {
        identifier: postId(1),
        expectedVersion: "2026-09-01",
        title: "作業中の題",
      }),
    );
    data(await run(2, "delete_post", { identifier: postId(1), expectedVersion: saved.version }));
    expect(statusOf(sql, postId(1))).toBeUndefined();
    const [, removed] = rows(sql);
    expect(removed).toMatchObject({
      caller: "owner@example.test",
      origin: "login",
      scope: "admin",
      tool: "delete_post",
      post_id: postId(1),
      outcome: "ok",
    });
    expect(previousOf(removed)).toMatchObject({
      editable: { id: postId(1), title: "作業中の題", has_draft: 1 },
      base: { id: postId(1), title: "公開中の題", status: "published" },
    });
  });

  it("splits an oversized delete snapshot into two rows and refuses what it cannot keep", async () => {
    const { call, sql, db } = setup();
    const owner = session(await userToken("owner@example.test"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), owner);
    // 3バイトの文字で、どちらも1行に収まるが、合わせると収まらない大きさ。
    withDraft(sql, postId(1), "公".repeat(350_000), "作".repeat(350_000));
    data(await run(1, "delete_post", { identifier: postId(1), expectedVersion: "2026-09-02" }));
    const split = rows(sql);
    expect(split.map((row) => [row.tool, row.post_id, row.outcome, row.note])).toEqual([
      ["delete_post", postId(1), "ok", null],
      ["delete_post", postId(1), "ok", null],
    ]);
    expect(previousOf(split[0])).toMatchObject({ base: { title: "公開中の題" } });
    expect(previousOf(split[0])).not.toHaveProperty("editable");
    expect(previousOf(split[1])).toMatchObject({ editable: { title: "作業中の題" } });
    // 2つの大きな前の状態は、1行ずつ別の文で足す（1つの文に約1.8MBの値を2つ載せない）。
    withDraft(sql, postId(3), "公".repeat(350_000), "作".repeat(350_000));
    const prepare = vi.spyOn(db, "prepare");
    data(await run(3, "delete_post", { identifier: postId(3), expectedVersion: "2026-09-02" }));
    const inserts = prepare.mock.calls.filter(([query]) =>
      query.startsWith("INSERT INTO mcp_audit"),
    );
    expect(inserts).toHaveLength(2);
    // 1つの文が足すのは1行（前の状態の値は1つ）。
    expect(inserts.map(([query]) => query.match(/'started'/g)?.length)).toEqual([1, 1]);
    prepare.mockRestore();
    // どちらかが1行に収まらなければ、残せない内容を消さないよう削除も公開も断る（ブラウザーから操作する）。
    withDraft(sql, postId(2), "公".repeat(350_000), "作".repeat(650_000));
    expect(
      failureText(
        await run(4, "delete_post", { identifier: postId(2), expectedVersion: "2026-09-02" }),
      ),
    ).toMatch(/^AUDIT_UNAVAILABLE: 置き換わる内容が大きすぎて記録できない/);
    withDraft(sql, postId(4), "公".repeat(650_000), "作");
    expect(
      failureText(
        await run(5, "publish_saved_post", {
          identifier: postId(4),
          expectedVersion: "2026-09-02",
        }),
      ),
    ).toMatch(/^AUDIT_UNAVAILABLE: /);
    expect(
      failureText(
        await run(6, "save_draft", {
          identifier: postId(2),
          expectedVersion: "2026-09-02",
          title: "上書き",
        }),
      ),
    ).toMatch(/^AUDIT_UNAVAILABLE: /);
    expect([statusOf(sql, postId(2)), statusOf(sql, postId(4))]).toEqual([
      "published",
      "published",
    ]);
    expect(rows(sql)).toHaveLength(4);
  });

  it("keeps the published post a publication replaces", async () => {
    const { call, sql } = setup();
    const owner = session(await userToken("owner@example.test"));
    withDraft(sql, postId(1), "公開中の本文", "作業中の本文");
    data(
      await call(
        tool(1, "publish_saved_post", { identifier: postId(1), expectedVersion: "2026-09-02" }),
        owner,
      ),
    );
    const [published] = rows(sql);
    expect(published).toMatchObject({ tool: "publish_saved_post", outcome: "ok" });
    expect(previousOf(published)).toMatchObject({
      base: {
        id: postId(1),
        title: "公開中の題",
        status: "published",
        body: JSON.parse(doc("公開中の本文")),
      },
    });
    expect(sql.prepare("SELECT title FROM posts WHERE id=?").get(postId(1))?.title).toBe(
      "作業中の題",
    );
  });

  it("reports a delete whose media cleanup failed as done, after recording what it removed", async () => {
    const { call, sql, env, db } = setup();
    const owner = session(await userToken("owner@example.test"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), owner);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // 回収待ちの配信用画像を R2 から消せない。
    sql.exec(
      "INSERT INTO image_originals(id,object_key) VALUES('01ARZ3NDEKTSV4RRFFQ69G5FAV','images/originals/01ARZ3NDEKTSV4RRFFQ69G5FAV')",
    );
    sql.exec(
      "INSERT INTO media_variants(id,kind,original_id,recipe,object_key,content_hash,mime,width,height,state,created_at) VALUES('01ARZ3NDEKTSV4RRFFQ69G5FAW.webp','raster','01ARZ3NDEKTSV4RRFFQ69G5FAV','w800','images/variants/01ARZ3NDEKTSV4RRFFQ69G5FAW.webp','h','image/webp',800,600,'deleting',0)",
    );
    const removeImage = vi.fn(async () => {
      throw new Error("R2 unavailable");
    });
    env.IMAGES = { delete: removeImage };
    insert(sql, postId(1), "published", "消す記事");
    expect(
      data(await run(1, "delete_post", { identifier: postId(1), expectedVersion: "2026-09-01" })),
    ).toEqual({ deleted: postId(1), originalsPreserved: true });
    expect(removeImage).toHaveBeenCalledWith("images/variants/01ARZ3NDEKTSV4RRFFQ69G5FAW.webp");
    expect(statusOf(sql, postId(1))).toBeUndefined();
    // D1 側の整理が失敗しても、削除は成功として警告を付けて返す（定期処理が回収する）。
    insert(sql, postId(2), "published", "もう一つ");
    const failing = {
      prepare(query: string) {
        if (query.startsWith("DELETE FROM media_upload_leases")) throw new Error("D1 unavailable");
        return db.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => db.batch(statements),
    };
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    env.DB = failing as unknown as D1Database;
    expect(
      data(await run(2, "delete_post", { identifier: postId(2), expectedVersion: "2026-09-01" })),
    ).toEqual({
      deleted: postId(2),
      originalsPreserved: true,
      warning: "記事は削除しました。配信用画像の整理は失敗したため、定期処理で回収します",
    });
    expect(statusOf(sql, postId(2))).toBeUndefined();
    const recorded = rows(sql);
    expect(recorded.map((row) => [row.post_id, row.outcome, row.note])).toEqual([
      [postId(1), "ok", null],
      [postId(2), "ok", "warning"],
    ]);
    expect(previousOf(recorded[1])).toMatchObject({ editable: { title: "もう一つ" } });
    error.mockRestore();
  });

  it("refuses to replace anything without a record, but still runs calls that replace nothing", async () => {
    const { call, sql } = setup(scopes({ identity: "admin", scopes: ["admin"] }));
    const headers = assertion(await serviceToken("admin"));
    const run = (id: unknown, name: string, args: unknown) => call(tool(id, name, args), headers);
    insert(sql, postId(1), "published", "公開中の題");
    insert(sql, postId(2), "draft", "公開前の題");
    sql.exec("DROP TABLE mcp_audit");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused =
      "AUDIT_UNAVAILABLE: 操作を記録できないため実行しませんでした。時間をおいて再試行してください";
    expect(
      failureText(
        await run(1, "delete_post", { identifier: postId(1), expectedVersion: "2026-09-01" }),
      ),
    ).toBe(refused);
    expect(statusOf(sql, postId(1))).toBe("published");
    expect(
      failureText(
        await run(2, "publish_saved_post", {
          identifier: postId(2),
          expectedVersion: "2026-09-01",
        }),
      ),
    ).toBe(refused);
    expect(statusOf(sql, postId(2))).toBe("draft");
    expect(failureText(await run(3, "cleanup_unused_images", {}))).toBe(refused);
    // 内容を置き換える保存も、前の状態を残せなければ断る。
    expect(
      failureText(
        await run(4, "save_draft", {
          identifier: postId(1),
          expectedVersion: "2026-09-01",
          title: "記録なしの保存",
        }),
      ),
    ).toBe(refused);
    expect(sql.prepare("SELECT title FROM posts WHERE id=?").get(postId(1))?.title).toBe(
      "公開中の題",
    );
    // 何も置き換えない保存と作成は記録できなくても済ませ、記録できなかったことを結果に付ける。
    expect(
      data(
        await run(5, "save_draft", {
          identifier: postId(1),
          expectedVersion: "2026-09-01",
          title: "公開中の題",
        }),
      ),
    ).toMatchObject({ id: postId(1), auditRecorded: false });
    expect(data(await run(6, "create_draft", { requestId: "unrecorded" }))).toMatchObject({
      auditRecorded: false,
    });
    expect(error).toHaveBeenCalledWith("MCP audit failed", "delete_post", expect.anything());
    error.mockRestore();
  });

  it("reports a failure to read the previous state as itself, not as an audit failure", async () => {
    const { call, sql, env, db } = setup();
    const owner = session(await userToken("owner@example.test"));
    insert(sql, postId(1), "published", "読めない記事");
    // 記事を読む D1 の問い合わせが失敗する（記録の表は使える）。
    const failing = {
      prepare(query: string) {
        if (query.startsWith("SELECT * FROM editable_posts")) throw new Error("D1 read failed");
        return db.prepare(query);
      },
      batch: (statements: D1PreparedStatement[]) => db.batch(statements),
    };
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    env.DB = failing as unknown as D1Database;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      failureText(
        await call(
          tool(1, "delete_post", { identifier: postId(1), expectedVersion: "2026-09-01" }),
          owner,
        ),
      ),
    ).toBe("FAILED: D1 read failed");
    expect(rows(sql)).toEqual([]);
    expect(statusOf(sql, postId(1))).toBe("published");
    error.mockRestore();
  });

  it("never lets rows without a snapshot evict rows with one or the records of irreversible tools", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const headers = assertion(await serviceToken("writer"));
    past(sql, { at: new Date(Date.now() - 31 * 86_400_000).toISOString(), caller: "expired" });
    // 手で戻すための前の状態を持つ行、公開・削除・掃除の行、拒否の行、前の状態を持たない下書きの行。
    for (let index = 0; index < 5; index++)
      past(sql, { caller: "snapshot", previous: `{"editable":${index}}`, bytes: 15 });
    past(sql, { caller: "deleted", tool: "delete_post", previous: "{}", bytes: 2 });
    for (let index = 0; index < 3; index++)
      past(sql, { caller: "cleanup", tool: "cleanup_unused_images" });
    for (let index = 0; index < 5; index++) past(sql, { outcome: "denied", caller: "denied" });
    for (let index = 0; index < 50; index++) past(sql, { caller: `row${index}` });
    // 記事が無い・版が違う呼び出しは行を足さない。
    insert(sql, postId(1), "draft", "下書き");
    const before = count(sql, "1");
    for (const [identifier, expectedVersion] of [
      [postId(404), "v"],
      [postId(1), "v"],
    ])
      expect(
        failureText(await call(tool(0, "save_draft", { identifier, expectedVersion }), headers)),
      ).toMatch(/^(NOT_FOUND|CONFLICT): /);
    expect(count(sql, "1")).toBe(before);
    // draft-write の呼び出し元が、何も変えずに失敗する安い呼び出し（検証で断られる保存）を上限より多く重ねる。
    const spam = AUDIT_MAX_ROWS + 20;
    for (let index = 0; index < spam; index++)
      expect(
        failureText(
          await call(
            tool(index, "save_draft", {
              identifier: postId(1),
              expectedVersion: "2026-09-01",
              alias: "A B",
            }),
            headers,
          ),
        ),
      ).toMatch(/^REJECTED: /);
    expect(count(sql, "caller='expired'")).toBe(0);
    // 押し出されるのは前の状態を持たない下書きの行だけで、古いものから消える。
    expect(count(sql, "caller LIKE 'row%'")).toBe(0);
    // 最後の呼び出しの行は前の状態を消した後に数に入るため、次に足すときに消える1行だけ上限を超える。
    expect(count(sql, "caller='writer'")).toBe(AUDIT_MAX_ROWS + 1);
    expect(
      sql
        .prepare(
          "SELECT caller,tool,previous_json FROM mcp_audit WHERE caller IN ('snapshot','deleted') ORDER BY id",
        )
        .all(),
    ).toEqual([
      ...[0, 1, 2, 3, 4].map((index) => ({
        caller: "snapshot",
        tool: "save_draft",
        previous_json: `{"editable":${index}}`,
      })),
      { caller: "deleted", tool: "delete_post", previous_json: "{}" },
    ]);
    expect(count(sql, "caller='cleanup'")).toBe(3);
    expect(count(sql, "outcome='denied'")).toBe(5);
  });

  it("prunes the oldest snapshots over the size cap, keeping publications and deletions first", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const headers = assertion(await serviceToken("writer"));
    const third = Math.ceil(AUDIT_MAX_SNAPSHOT_BYTES / 2.5);
    past(sql, { caller: "published", tool: "publish_saved_post", previous: "{}", bytes: third });
    past(sql, { caller: "saved", previous: "{}", bytes: third });
    past(sql, { caller: "deleted", tool: "delete_post", previous: "{}", bytes: third });
    data(await call(tool(1, "create_draft", { requestId: "pruned" }), headers));
    // 下書きの保存の前の状態は、新しくても公開・削除の前の状態より先に消す。行は残す。
    expect(
      sql
        .prepare(
          "SELECT caller,previous_json,previous_bytes,note FROM mcp_audit WHERE caller IN ('published','saved','deleted') ORDER BY id",
        )
        .all(),
    ).toEqual([
      { caller: "published", previous_json: "{}", previous_bytes: third, note: null },
      { caller: "saved", previous_json: null, previous_bytes: 0, note: "snapshot pruned" },
      { caller: "deleted", previous_json: "{}", previous_bytes: third, note: null },
    ]);
    // 公開・削除の前の状態だけで上限に近くても、下書きの保存はそれを消さない。
    sql.exec("DELETE FROM mcp_audit");
    const half = Math.floor(AUDIT_MAX_SNAPSHOT_BYTES / 2) - AUDIT_ROW_COST_BYTES;
    past(sql, { caller: "published", tool: "publish_saved_post", previous: "{}", bytes: half });
    past(sql, { caller: "deleted", tool: "delete_post", previous: "{}", bytes: half });
    insert(sql, postId(1), "draft", "下書き");
    const full = await call(
      tool(3, "save_draft", {
        identifier: postId(1),
        expectedVersion: "2026-09-01",
        title: "題",
      }),
      headers,
    );
    expect(failureText(full)).toMatch(/^AUDIT_UNAVAILABLE:/);
    expect(count(sql, "previous_json IS NOT NULL")).toBe(2);
    expect(sql.prepare("SELECT title FROM editable_posts WHERE id=?").get(postId(1))?.title).toBe(
      "下書き",
    );
    // 小さな前の状態でも1行ごとの手間を数え、行数を際限なく増やせない。
    sql.exec("DELETE FROM mcp_audit");
    // 前の状態だけなら全部が上限に収まるが、1行ごとの手間を加えると10行が収まらない大きさ。
    const small = 49_000;
    const rowsWithin = Math.floor(AUDIT_MAX_SNAPSHOT_BYTES / (AUDIT_ROW_COST_BYTES + small));
    expect((rowsWithin + 10) * small).toBeLessThan(AUDIT_MAX_SNAPSHOT_BYTES);
    sql.exec("BEGIN");
    for (let index = 0; index < rowsWithin + 10; index++)
      past(sql, { caller: "tiny", previous: "{}", bytes: small });
    sql.exec("COMMIT");
    data(await call(tool(2, "create_draft", { requestId: "tiny" }), headers));
    expect(count(sql, "previous_json IS NOT NULL")).toBe(rowsWithin);
    // 前の状態を消した行は、前の状態を持たない行の上限で消える。
    expect(count(sql, "previous_json IS NULL AND caller='tiny'")).toBeLessThanOrEqual(
      AUDIT_MAX_ROWS,
    );
  });

  it("keeps every state a token replaced that it did not write itself, while it saves its own drafts over and over", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const writer = assertion(await serviceToken("writer"));
    const versionOf = (id: string) =>
      text(sql.prepare("SELECT updated_at FROM editable_posts WHERE id=?").get(id)?.updated_at);
    const save = async (id: string, title: string) =>
      data(
        await call(
          tool(1, "save_draft", { identifier: id, expectedVersion: versionOf(id), title }),
          writer,
        ),
      );
    insert(sql, postId(1), "draft", "持ち主の題");
    insert(sql, postId(2), "draft", "トークンの下書き");
    // 1. トークンが記事 P を一度保存する（持ち主の内容は固定）。
    await save(postId(1), "一回目");
    // 2. 持ち主がブラウザーで P を書き直す（記録されない）。
    sql
      .prepare("UPDATE posts SET title='持ち主の書き直し',updated_at='2026-10-01' WHERE id=?")
      .run(postId(1));
    sql.prepare("DELETE FROM post_drafts WHERE id=?").run(postId(1));
    // 3. トークンが P を上書きする。置き換わるのは持ち主の書き直しなので固定。
    await save(postId(1), "壊す");
    // 4. トークンが自分の下書き Q を保存し直す。2回目以降は自分で書いた版の上書きなので固定しない。
    await save(postId(2), "Q1");
    await save(postId(2), "Q2");
    const pinnedOf = (post: string) =>
      sql
        .prepare("SELECT pinned FROM mcp_audit WHERE post_id=? ORDER BY id")
        .all(post)
        .map((row) => row.pinned);
    expect(pinnedOf(postId(1))).toEqual([1, 1]);
    expect(pinnedOf(postId(2))).toEqual([1, 0]);
    // 何も変えない保存は版を進めるが、置き換えた内容を残さないため自分の版にはならない。続く上書きの前の状態は固定。
    insert(sql, postId(4), "draft", "持ち主の下書き");
    data(
      await call(
        tool(1, "save_draft", {
          identifier: postId(4),
          expectedVersion: versionOf(postId(4)),
          title: "持ち主の下書き",
        }),
        writer,
      ),
    );
    await save(postId(4), "壊す");
    expect(pinnedOf(postId(4))).toEqual([0, 1]);
    // 5. Q の大きな保存し直しで合計の上限を超えさせる。
    const large = Math.ceil(AUDIT_MAX_SNAPSHOT_BYTES / 10);
    for (let index = 0; index < 12; index++)
      past(sql, { caller: "writer", post: postId(2), previous: "{}", bytes: large });
    await save(postId(2), "Q3");
    // 持ち主の書き直し（と最初の内容）は残り、トークンが自分で書いた版の前の状態だけが古いものから消える。
    const titles = sql
      .prepare(
        "SELECT json_extract(previous_json,'$.editable.title') AS title FROM mcp_audit WHERE post_id=? AND previous_json IS NOT NULL ORDER BY id",
      )
      .all(postId(1))
      .map((row) => row.title);
    expect(titles).toEqual(["持ち主の題", "持ち主の書き直し"]);
    expect(
      count(sql, `post_id='${postId(2)}' AND pinned=0 AND previous_json IS NULL`),
    ).toBeGreaterThan(0);
    // 6. 安い失敗（検証で断られる保存。行は足す）を重ねても、前の状態を持つ P の行は消えない。
    for (let index = 0; index < AUDIT_MAX_ROWS + 5; index++)
      expect(
        failureText(
          await call(
            tool(index, "save_draft", {
              identifier: postId(2),
              expectedVersion: versionOf(postId(2)),
              alias: "A B",
            }),
            writer,
          ),
        ),
      ).toMatch(/^REJECTED: /);
    expect(count(sql, `post_id='${postId(1)}' AND previous_json IS NOT NULL`)).toBe(2);
  });

  it("refuses a token's save once the pinned states it added would exceed its share", async () => {
    const { call, sql } = setup(scopes({ identity: "writer", scopes: ["draft-write"] }));
    const writer = assertion(await serviceToken("writer"));
    const owner = session(await userToken("owner@example.test"));
    const versionOf = (id: string) =>
      text(sql.prepare("SELECT updated_at FROM editable_posts WHERE id=?").get(id)?.updated_at);
    const save = (id: string, title: string, headers: Record<string, string>) =>
      call(
        tool(1, "save_draft", { identifier: id, expectedVersion: versionOf(id), title }),
        headers,
      );
    for (const id of [postId(1), postId(2), postId(3)]) insert(sql, id, "draft", "下書き");
    // 自分で書いた版の上書きは固定しないため、上限に達しても保存できる（先に1つ作っておく）。
    data(await save(postId(3), "自分の版", writer));
    // writer が固定の前の状態で、自分の上限をほぼ使い切る。
    const each = Math.floor(AUDIT_CALLER_PINNED_BYTES / 4) - AUDIT_ROW_COST_BYTES;
    for (let index = 0; index < 4; index++)
      past(sql, {
        caller: "writer",
        post: postId(100 + index),
        previous: "{}",
        bytes: each,
        pinned: true,
      });
    // 他人の内容を置き換える保存は、記録も実行もせずに断る。
    expect(failureText(await save(postId(1), "新", writer))).toMatch(
      /^AUDIT_UNAVAILABLE: この呼び出し元が/,
    );
    expect(sql.prepare("SELECT title FROM editable_posts WHERE id=?").get(postId(1))?.title).toBe(
      "下書き",
    );
    expect(count(sql, `post_id='${postId(1)}'`)).toBe(0);
    data(await save(postId(3), "次の版", writer));
    // 管理者本人は上限を受けない。
    data(await save(postId(2), "新", owner));
  });

  it("records denials only for verified callers, atomically per caller, without evicting others", async () => {
    const { call, sql } = setup();
    const reader = assertion(await serviceToken("reader"));
    const earlier = new Date(Date.now() - 120_000).toISOString();
    past(sql, { caller: "write" });
    past(sql, { at: earlier, outcome: "denied", caller: "other" });
    for (let index = 0; index < AUDIT_MAX_DENIED_ROWS; index++)
      past(sql, { at: earlier, outcome: "denied", caller: "reader" });
    // 同時に届いた拒否でも、1分あたりの上限を超えて足さない（確認と挿入が1つの文）。
    const responses = await Promise.all(
      Array.from({ length: AUDIT_DENIED_PER_MINUTE * 2 }, (_, index) =>
        call(tool(index, "delete_post", { identifier: postId(1) }), reader),
      ),
    );
    for (const response of responses) expect(failureText(response)).toBe(forbidden);
    expect(count(sql, `caller='reader' AND at>'${earlier}'`)).toBe(AUDIT_DENIED_PER_MINUTE);
    // 拒否の行は同じ呼び出し元の古い拒否だけを押し出す。
    expect(count(sql, "caller='reader'")).toBe(AUDIT_MAX_DENIED_ROWS);
    expect(count(sql, "caller='other'")).toBe(1);
    expect(count(sql, "caller='write'")).toBe(1);
    expect(
      sql
        .prepare(
          "SELECT origin,scope,tool,note FROM mcp_audit WHERE caller='reader' ORDER BY id DESC LIMIT 1",
        )
        .get(),
    ).toEqual({ origin: "mcp", scope: "read", tool: "delete_post", note: "FORBIDDEN" });
    // 匿名と検証できない資格情報の試みは、何度でも D1 に書かない。
    const before = count(sql, "1");
    for (let index = 0; index < 5; index++) {
      expect(
        errorOf(await call(tool(index, "save_draft", { identifier: postId(1) }))),
      ).toMatchObject(unauthorized);
      expect(
        errorOf(await call(tool(index, "delete_post", {}), assertion("forged"))),
      ).toMatchObject({ status: 401 });
    }
    expect(count(sql, "1")).toBe(before);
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
  const json = { "Content-Type": "application/json" };
  const sameOrigin = { ...json, Origin: "https://blog.example" };
  it("keeps the route same-origin, uncached and limited to POST with a bounded body", async () => {
    // 検証できないヘッダーの資格情報は、本文を読む前に 401 で断る（大きな本文でも 413 にしない）。
    const forged = route(" ".repeat(MAX_BODY_BYTES + 1), {
      ...json,
      "Cf-Access-Jwt-Assertion": "token",
    });
    await onPost(forged.event);
    expect(forged.sent).toEqual([
      {
        status: 401,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Access のトークンを確認できません" },
        },
      },
    ]);
    expect(forged.event.request.bodyUsed).toBe(false);
    expect(forged.headers.get("Cache-Control")).toBe("private, no-store");
    // Access が受け付けなかったサービストークン（Client ID だけが届く）も同じ。
    const clientId = route(JSON.stringify(rpc(1, "ping")), {
      ...json,
      "CF-Access-Client-Id": "writer",
    });
    await onPost(clientId.event);
    expect(clientId.sent).toMatchObject([{ status: 401 }]);
    // 宣言された長さが上限を超えれば、本文を読まずに断る。
    expect(
      await rejection(() =>
        onPost(route("{}", { ...json, "Content-Length": String(ANONYMOUS_BODY_BYTES + 1) }).event),
      ),
    ).toMatchObject({ status: 413 });
    // 長さを宣言しないストリームも、上限を超えた時点で断る。
    const chunk = new TextEncoder().encode(" ".repeat(100_000));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 10) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const streamed = route(undefined, json);
    Object.defineProperty(streamed.event, "request", {
      value: new Request("https://blog.example/mcp", {
        method: "POST",
        headers: json,
        body: stream,
        // @ts-expect-error Node の fetch はストリーム本文に duplex を要求する。
        duplex: "half",
      }),
    });
    expect(await rejection(() => onPost(streamed.event))).toMatchObject({ status: 413 });
    expect(sent).toBeLessThanOrEqual(7);
    // 資格情報の無い要求は、公開ツールに足りる小さな本文までにする。
    expect(
      await rejection(() =>
        onPost(route(JSON.stringify(rpc(1, "ping")).padEnd(16_385), json).event),
      ),
    ).toMatchObject({ status: 413 });
    const small = route(JSON.stringify(rpc(1, "ping")).padEnd(16_384), json);
    await onPost(small.event);
    expect(small.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
    expect(
      await rejection(() => onPost(route("{}", { ...json, Origin: "https://evil.example" }).event)),
    ).toMatchObject({ status: 403, message: "送信元が不正です" });
    for (const [handler, method] of [
      [onGet, "GET"],
      [onDelete, "DELETE"],
    ] as const)
      expect(await rejection(() => handler(route(undefined, {}, method).event))).toMatchObject({
        status: 405,
      });
    // 同一生成元と、Origin を送らないサーバー間のクライアントを受け付ける。
    const notification = route(
      JSON.stringify(rpc(undefined, "notifications/initialized")),
      sameOrigin,
    );
    await onPost(notification.event);
    expect(notification.sent).toEqual([{ status: 202, body: "" }]);
    expect(notification.headers.get("Cache-Control")).toBe("private, no-store");
    // 検証できない Cookie は匿名として扱い、小さな本文の上限のまま。
    expect(
      await rejection(() =>
        onPost(
          route(JSON.stringify(rpc(1, "ping")).padEnd(ANONYMOUS_BODY_BYTES + 1), {
            ...sameOrigin,
            Cookie: "CF_Authorization=forged",
          }).event,
        ),
      ),
    ).toMatchObject({ status: 413 });
    // 検証できた資格情報がある要求は、境界の長さまで受け付ける。
    const verified = { ACCESS_TEAM_DOMAIN: team, MCP_ACCESS_AUD: mcpAudience };
    const limit = route(
      JSON.stringify(rpc(1, "ping")).padEnd(MAX_BODY_BYTES),
      { ...json, ...assertion(await serviceToken("anyone")) },
      "POST",
      verified,
    );
    await onPost(limit.event);
    expect(limit.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
    expect(limit.headers.get("Cache-Control")).toBe("private, no-store");
    expect(
      await rejection(async () =>
        onPost(
          route(
            JSON.stringify(rpc(1, "ping")).padEnd(MAX_BODY_BYTES + 1),
            { ...json, ...assertion(await serviceToken("anyone")) },
            "POST",
            verified,
          ).event,
        ),
      ),
    ).toMatchObject({ status: 413 });
  });

  it("lets the catalog, not the byte cap, limit a verified caller's multibyte input", async () => {
    const config = {
      ACCESS_TEAM_DOMAIN: team,
      MCP_ACCESS_AUD: mcpAudience,
      MCP_ACCESS_SCOPES: scopes({ identity: "writer", scopes: ["draft-write"] }),
    };
    const writer = { ...json, ...assertion(await serviceToken("writer")) };
    const send = async (payload: string) => {
      const sent = route(payload, writer, "POST", config);
      await onPost(sent.event);
      expect(sent.sent).toHaveLength(1);
      const [{ status, body: value }] = sent.sent;
      return failureText({ status, body: value });
    };
    const largest = JSON.stringify(tool(1, "save_draft", input(550_000)));
    expect(JSON.stringify(input(550_000))).toHaveLength(550_000);
    const escaped = asciiOnly(largest);
    expect(new TextEncoder().encode(largest).byteLength).toBeGreaterThan(1_600_000);
    expect(escaped.length).toBeGreaterThan(3_200_000);
    expect(escaped.length).toBeLessThanOrEqual(MAX_BODY_BYTES);
    // catalog が受け付ける最大の入力は、UTF-8 でも \uXXXX でも本文の上限に収まり、ツールまで届く。
    for (const payload of [largest, escaped])
      expect(await send(payload)).toBe("NOT_FOUND: 記事が見つかりません");
    // それを超える入力は本文の上限ではなく catalog の検証で断る。
    expect(await send(asciiOnly(JSON.stringify(tool(2, "save_draft", input(550_001)))))).toBe(
      "INVALID_INPUT: 入力が長すぎます",
    );
  });

  it("gives the dev manager cookie the verified body limit on the dev server", async () => {
    const large = JSON.stringify(rpc(1, "ping")).padEnd(ANONYMOUS_BODY_BYTES + 1);
    const devCookie = (sent: ReturnType<typeof route>) => {
      Object.defineProperty(sent.event, "cookie", {
        value: { get: (name: string) => (name === DEV_MANAGER_COOKIE ? { value: "1" } : null) },
      });
      return sent;
    };
    // 本番のビルドでは dev の Cookie は何も広げない。
    expect(await rejection(() => onPost(devCookie(route(large, json)).event))).toMatchObject({
      status: 413,
    });
    vi.mocked(isDevServer).mockReturnValue(true);
    const dev = devCookie(route(large, json));
    await onPost(dev.event);
    expect(dev.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
  });

  it("refuses cross-site and form-shaped requests that a browser could send with the cookie", async () => {
    const ping = JSON.stringify(rpc(1, "ping"));
    const cookie = { Cookie: "CF_Authorization=anything" };
    // フォームで送れる Content-Type と、Content-Type なしは受け付けない。
    for (const type of ["text/plain", "application/x-www-form-urlencoded", undefined])
      expect(
        await rejection(() =>
          onPost(
            route(ping, {
              Origin: "https://blog.example",
              ...cookie,
              ...(type ? { "Content-Type": type } : {}),
            }).event,
          ),
        ),
      ).toMatchObject({ status: 415 });
    // Cookie の資格情報は、同一生成元の Origin がなければ受け付けない。
    expect(await rejection(() => onPost(route(ping, { ...json, ...cookie }).event))).toMatchObject({
      status: 403,
    });
    // ブラウザーの別サイト（同じ登録ドメインの別ホストも含む）からの要求は、Origin が無くても弾く。
    for (const site of ["cross-site", "same-site"])
      expect(
        await rejection(() => onPost(route(ping, { ...json, "Sec-Fetch-Site": site }).event)),
      ).toMatchObject({ status: 403 });
    const direct = route(ping, { ...json, "Sec-Fetch-Site": "none" });
    await onPost(direct.event);
    expect(direct.sent).toHaveLength(1);
    const allowed = route(ping, { ...sameOrigin, ...cookie, "Sec-Fetch-Site": "same-origin" });
    await onPost(allowed.event);
    expect(allowed.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
    // ヘッダーの資格情報はページから付けられないため、Origin なしでも受け付ける。
    const header = route(
      ping,
      { ...json, ...cookie, ...assertion(await serviceToken("anyone")) },
      "POST",
      { ACCESS_TEAM_DOMAIN: team, MCP_ACCESS_AUD: mcpAudience },
    );
    await onPost(header.event);
    expect(header.sent).toEqual([{ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } }]);
  });
});
