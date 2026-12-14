import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
const bundle = resolve(".cloudflare/output/v1/workers/default/bundle");
const issuer = "https://runtime-test.cloudflareaccess.com",
  audience = "runtime-test-aud",
  // The /mcp Access application has its own audience; service tokens are named by Client ID.
  mcpAudience = "runtime-test-mcp-aud",
  writer = "runtime-test-writer";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: "runtime", alg: "RS256" }] };
const jwt = await new SignJWT({ email: "editor@example.test", type: "app" })
  .setProtectedHeader({ alg: "RS256", kid: "runtime" })
  .setIssuer(issuer)
  .setAudience(audience)
  .setSubject("editor")
  .setIssuedAt()
  .setExpirationTime("5m")
  .sign(privateKey);
const auth = { Cookie: `CF_Authorization=${jwt}` };
/** The application token Access injects after a Service Auth policy accepts a service token. */
const serviceToken = (clientId) =>
  new SignJWT({ type: "app", sub: "", common_name: clientId })
    .setProtectedHeader({ alg: "RS256", kid: "runtime" })
    .setIssuer(issuer)
    .setAudience(mcpAudience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
const writerJwt = await serviceToken(writer),
  unmappedJwt = await serviceToken("runtime-test-unmapped");
/** The text of an MCP tool error, which comes back with HTTP 200. */
const toolError = async (response) => {
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.equal(result.isError, true);
  return result.content[0].text;
};
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: ["index.js", ...(await readdir(`${bundle}/assets`)).map((file) => `assets/${file}`)]
      .filter((file) => file.endsWith(".js"))
      .map((file) => ({ type: "ESModule", path: resolve(bundle, file) })),
    compatibilityDate: "2026-09-04",
    compatibilityFlags: ["nodejs_compat"],
    bindings: {
      ACCESS_TEAM_DOMAIN: issuer,
      ACCESS_AUD: audience,
      MCP_ACCESS_AUD: mcpAudience,
      MCP_ACCESS_SCOPES: JSON.stringify([{ identity: writer, scopes: ["draft-write"] }]),
    },
    d1Databases: ["DB"],
    r2Buckets: ["IMAGES"],
    serviceBindings: { ASSETS: () => new Response("not found", { status: 404 }) },
    outboundService: (request) => {
      assert.equal(request.url, `${issuer}/cdn-cgi/access/certs`);
      return Response.json(jwks);
    },
  }),
);
try {
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter((f) => f.endsWith(".sql")).toSorted()) {
    const sql = (await readFile(`migrations/${file}`, "utf8"))
      .replace(/^--.*$/gm, "")
      .replace(/\n/g, " ");
    await db.exec(sql);
  }
  const published = "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    draft = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
  for (const [id, status, title] of [
    [published, "published", "PUBLIC ARTICLE"],
    [draft, "draft", "PRIVATE DRAFT"],
  ])
    await db
      .prepare(
        "INSERT INTO posts(id,status,title,created_at,updated_at,published_at) VALUES(?,?,?,?,?,?)",
      )
      .bind(id, status, title, "2026-01-01", "2026-01-01", "2026-01-01")
      .run();
  const get = (path, headers = {}) =>
    mf.dispatchFetch(`https://blog.example${path}`, { headers, redirect: "manual" });
  // Only the login path is protected by Access; ordinary requests have a cookie.
  assert.equal((await get("/auth/login")).status, 403);
  const login = await get("/auth/login?returnTo=https://evil.example", {
    "Cf-Access-Jwt-Assertion": jwt,
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/");
  assert.match(login.headers.get("cache-control"), /no-store/);
  assert.equal((await get("/auth/login", auth)).status, 303);
  const anon = await get("/");
  const anonHtml = await anon.text();
  assert.equal(anon.status, 200);
  assert(!anonHtml.includes("PRIVATE DRAFT"));
  assert(!anonHtml.includes("新規記事"));
  // Anonymous pages may be revalidated from the visitor's own cache; managers' never stored.
  assert.equal(anon.headers.get("cache-control"), "private, no-cache");
  const admin = await get("/", auth);
  const adminHtml = await admin.text();
  assert.match(admin.headers.get("cache-control"), /no-store/);
  assert(adminHtml.includes("PRIVATE DRAFT"));
  assert(adminHtml.includes("新規記事"));
  assert(adminHtml.includes("を削除"));
  assert.equal((await get(`/blog/${draft}`)).status, 404);
  assert.equal((await get(`/blog/${draft}.md`)).status, 404);
  assert.equal((await get(`/blog/${draft}`, auth)).status, 200);
  assert.equal((await get(`/blog/${draft}.md`, auth)).status, 200);
  const article = await get(`/blog/${published}?edit=1`);
  const articleHtml = await article.text();
  assert.equal(article.status, 200);
  // Inline styles may contain the class name even when the control is absent.
  assert(!/<button\b[^>]*class="[^"]*\barticle-header-edit\b/.test(articleHtml));
  assert.equal((await get("/manage/images")).status, 403);
  assert.equal((await get("/manage/images", auth)).status, 200);
  assert.equal((await get("/api/images/originals/01ARZ3NDEKTSV4RRFFQ69G5FAV.jpg")).status, 403);
  for (const headers of [
    {},
    { "Cf-Access-Authenticated-User-Email": "editor@example.test" },
    { "Cf-Access-Jwt-Assertion": "forged" },
    { Cookie: "CF_Authorization=forged" },
  ])
    assert.equal(
      (
        await mf.dispatchFetch("https://blog.example/api/images", {
          method: "POST",
          headers: { ...headers, Origin: "https://blog.example" },
        })
      ).status,
      403,
    );
  assert.equal(
    (
      await mf.dispatchFetch("https://blog.example/api/images", {
        method: "POST",
        headers: { ...auth, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await mf.dispatchFetch("https://blog.example/api/images", {
        method: "POST",
        headers: { ...auth, Origin: "https://blog.example" },
      })
    ).status,
    400,
  );
  // Extract real Qwik action URLs from authorized SSR and call them anonymously.
  const actions = [...adminHtml.matchAll(/action="([^"<>]*qaction[^"<>]*)"/g)].map((m) =>
    m[1].replaceAll("&amp;", "&"),
  );
  assert(actions.length > 0, "SSR must contain mutation forms");
  for (const action of new Set(actions)) {
    const url = new URL(action, "https://blog.example/");
    const result = await mf.dispatchFetch(url, {
      method: "POST",
      headers: {
        Origin: "https://blog.example",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `id=${published}&confirm=yes`,
    });
    assert.equal(result.status, 403);
  }
  assert.equal((await db.prepare("SELECT count(*) AS n FROM posts").first()).n, 2);
  // WebMCP uses the same signed Access session and Origin boundary as the UI.
  const tool = (name, input = {}, headers = auth) =>
    mf.dispatchFetch("https://blog.example/api/webmcp", {
      method: "POST",
      headers: { ...headers, Origin: "https://blog.example", "Content-Type": "application/json" },
      body: JSON.stringify({ name, input }),
    });
  const anonymousSearch = await tool("search_posts", {}, {});
  assert.match(anonymousSearch.headers.get("cache-control"), /no-store/);
  assert.deepEqual(
    (await anonymousSearch.json()).data.items.map((post) => post.id),
    [published],
  );
  assert.equal((await tool("get_post", { identifier: draft }, {})).status, 400);
  assert.equal((await tool("create_draft", { requestId: "denied" }, {})).status, 403);
  // Anonymous WebMCP bodies are bounded before they are read; the manager may send large inputs.
  const bounded = (headers) =>
    mf.dispatchFetch("https://blog.example/api/webmcp", {
      method: "POST",
      headers: { ...headers, Origin: "https://blog.example", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "search_posts", input: {} }).padEnd(20_000),
    });
  assert.equal((await bounded({})).status, 413);
  assert.equal((await bounded(auth)).status, 200);
  assert.equal((await tool("list_images", {}, {})).status, 403);
  assert.equal(
    (
      await mf.dispatchFetch("https://blog.example/api/webmcp", {
        method: "POST",
        headers: { ...auth, Origin: "https://evil.example" },
        body: JSON.stringify({ name: "create_draft", input: { requestId: "denied" } }),
      })
    ).status,
    403,
  );
  // Autosave is manager-only, and its body never replaces the public revision.
  const save = (input, headers = auth, origin = "https://blog.example") =>
    mf.dispatchFetch(`https://blog.example/api/posts/${published}`, {
      method: "POST",
      headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  const content = {
    title: "SECRET REVISION",
    subtitle: "PRIVATE SUBTITLE",
    description: "PRIVATE DESCRIPTION",
    tags: ["private-tag"],
    alias: "private-alias",
    body: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "PRIVATE BODY" }] }],
    },
    formatVersion: 2,
    bodyFormat: "tiptap-json",
    contentSchemaVersion: 1,
    expectedVersion: "2026-01-01",
  };
  for (const headers of [
    {},
    { Cookie: "CF_Authorization=forged" },
    { "Cf-Access-Authenticated-User-Email": "editor@example.test" },
  ])
    assert.equal((await save(content, headers)).status, 403);
  assert.equal((await save(content, auth, "https://evil.example")).status, 403);
  const saved = await save(content);
  assert.equal(saved.status, 200);
  const version = (await saved.json()).version;
  assert.equal((await save(content)).status, 409);
  for (const path of ["/", `/blog/${published}`, `/blog/${published}.md`]) {
    const response = await get(path);
    const body = await response.text();
    assert.equal(response.status, 200);
    for (const secret of [
      "SECRET REVISION",
      "PRIVATE SUBTITLE",
      "PRIVATE DESCRIPTION",
      "PRIVATE BODY",
      "private-tag",
      "private-alias",
    ])
      assert(!body.includes(secret), `${path} leaked ${secret}`);
  }
  assert.equal((await get("/blog/private-alias")).status, 404);
  assert((await (await get("/blog/private-alias", auth)).text()).includes("SECRET REVISION"));
  assert.equal(
    (await (await tool("search_posts", { query: "PRIVATE BODY" }, {})).json()).data.items.length,
    0,
  );
  assert.equal(
    (await (await tool("list_tags", {}, {})).json()).data.some(
      (entry) => entry.tag === "private-tag",
    ),
    false,
  );
  assert.equal(
    (await save({ ...content, expectedVersion: version, intent: "publish" })).status,
    200,
  );
  const updated = await get("/blog/private-alias");
  assert.equal(updated.status, 200);
  assert((await updated.text()).includes("SECRET REVISION"));
  const firstCreation = await (await tool("create_draft", { requestId: "replay" })).json();
  assert(firstCreation.ok, JSON.stringify(firstCreation));
  assert.equal((await db.prepare("SELECT count(*) AS n FROM webmcp_requests").first()).n, 0);
  const createdId = firstCreation.data.id;
  const current = (await (await tool("get_post", { identifier: createdId })).json()).data;
  assert.equal(
    (await (await tool("delete_post", { identifier: createdId, expectedVersion: "stale" })).json())
      .error.code,
    "CONFLICT",
  );
  assert.equal(
    (
      await (
        await tool("delete_post", { identifier: createdId, expectedVersion: current.version })
      ).json()
    ).ok,
    true,
  );
  const retry = await (await tool("create_draft", { requestId: "replay" })).json();
  assert(retry.ok, JSON.stringify(retry));
  assert.notEqual(retry.data.id, createdId);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM webmcp_requests").first()).n, 0);
  const retried = (await (await tool("get_post", { identifier: retry.data.id })).json()).data;
  await tool("delete_post", { identifier: retry.data.id, expectedVersion: retried.version });
  assert.equal((await db.prepare("SELECT count(*) AS n FROM posts").first()).n, 2);
  // The standard MCP endpoint authenticates through Access as well. Public reads stay open,
  // the login session keeps every scope, and a service token gets only its mapped scopes.
  const mcp = (id, name, input = {}, headers = {}) =>
    mf.dispatchFetch("https://blog.example/mcp", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: input },
      }),
    });
  const service = { "Cf-Access-Jwt-Assertion": writerJwt };
  const search = await mcp(1, "search_posts");
  assert.equal(search.status, 200);
  assert.match(search.headers.get("cache-control"), /no-store/);
  assert.deepEqual(
    (await search.json()).result.structuredContent.items.map((post) => post.id),
    [published],
  );
  assert.equal((await mcp(2, "list_drafts")).status, 401);
  // Bearer tokens are no longer a credential, and a forged header never falls back to the cookie.
  assert.equal(
    (await mcp(3, "list_drafts", {}, { Authorization: `Bearer ${writer}` })).status,
    401,
  );
  assert.equal(
    (await mcp(4, "list_drafts", {}, { ...auth, "Cf-Access-Jwt-Assertion": "forged" })).status,
    401,
  );
  // A header token that does not verify is a 401 even for public tools, decided before the body is read.
  assert.equal(
    (await mcp(4, "search_posts", {}, { "Cf-Access-Jwt-Assertion": "forged" })).status,
    401,
  );
  // Check the auth response even when the body cannot be parsed. The oversized-body
  // and bodyUsed assertions live in the route unit test: an early 401 can close
  // Miniflare's socket before Undici finishes writing a large request.
  const malformedWithInvalidCredential = await mf.dispatchFetch("https://blog.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": "forged" },
    body: "{",
  });
  assert.equal(malformedWithInvalidCredential.status, 401);
  // An authenticated service token without a mapping may read only. The shortfall is a tool error, not 401.
  assert.equal(
    await toolError(await mcp(5, "list_drafts", {}, { "Cf-Access-Jwt-Assertion": unmappedJwt })),
    "FORBIDDEN: 権限が不足しています",
  );
  // tools/list shows only what the caller's level allows.
  const listed = async (headers = {}) => {
    const response = await mf.dispatchFetch("https://blog.example/mcp", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "list", method: "tools/list" }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result.tools.map((entry) => entry.name);
  };
  const anonymousTools = await listed();
  assert(anonymousTools.includes("search_posts"));
  for (const name of ["list_drafts", "save_draft", "publish_saved_post", "delete_post"])
    assert(!anonymousTools.includes(name), `anonymous tools/list shows ${name}`);
  const writerTools = await listed({ "Cf-Access-Jwt-Assertion": writerJwt });
  assert(writerTools.includes("save_draft"));
  assert(!writerTools.includes("publish_saved_post"));
  assert((await listed({ ...auth, Origin: "https://blog.example" })).includes("delete_post"));
  const created = await mcp(6, "create_draft", { requestId: "mcp-runtime" }, service);
  assert.equal(created.status, 200);
  const mcpDraft = (await created.json()).result.structuredContent.id;
  const mcpVersion = (await (await tool("get_post", { identifier: mcpDraft })).json()).data.version;
  assert.equal(
    await toolError(
      await mcp(
        7,
        "publish_saved_post",
        { identifier: mcpDraft, expectedVersion: mcpVersion },
        service,
      ),
    ),
    "FORBIDDEN: 権限が不足しています",
  );
  // The login cookie is sent by browsers on their own, so /mcp needs the same-origin Origin for it.
  assert.equal((await mcp(8, "list_drafts", {}, auth)).status, 403);
  const formShaped = await mf.dispatchFetch("https://blog.example/mcp", {
    method: "POST",
    headers: { ...auth, Origin: "https://blog.example", "Content-Type": "text/plain" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "list_drafts", arguments: {} },
    }),
  });
  assert.equal(formShaped.status, 415);
  // The login session is a manager on /mcp as well and removes the draft again.
  const sameOrigin = { ...auth, Origin: "https://blog.example" };
  assert.equal((await mcp(8, "list_drafts", {}, sameOrigin)).status, 200);
  assert.equal(
    (await mcp(9, "delete_post", { identifier: mcpDraft, expectedVersion: mcpVersion }, sameOrigin))
      .status,
    200,
  );
  assert.equal((await db.prepare("SELECT count(*) AS n FROM posts").first()).n, 2);
  // Writes are audited in D1 before they run; a delete keeps the state it removed, and a write the
  // caller may not make is a denied row without a snapshot.
  const audit = (
    await db
      .prepare(
        "SELECT caller,origin,scope,tool,post_id,outcome,note,previous_json FROM mcp_audit ORDER BY id",
      )
      .all()
  ).results;
  assert.deepEqual(
    audit.map((row) => [row.caller, row.origin, row.scope, row.tool, row.post_id, row.outcome]),
    [
      [writer, "mcp", "draft-write", "create_draft", mcpDraft, "ok"],
      [writer, "mcp", "draft-write", "publish_saved_post", null, "denied"],
      ["editor@example.test", "login", "admin", "delete_post", mcpDraft, "ok"],
    ],
  );
  assert.equal(audit[0].previous_json, null);
  assert.equal(audit[1].note, "FORBIDDEN");
  assert.equal(audit[1].previous_json, null);
  assert.equal(JSON.parse(audit[2].previous_json).editable.id, mcpDraft);
  const create = await mf.dispatchFetch(new URL(actions[0], "https://blog.example/"), {
    method: "POST",
    redirect: "manual",
    headers: {
      ...auth,
      Origin: "https://blog.example",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "",
  });
  assert.equal(create.status, 303);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM posts").first()).n, 3);
  console.log(
    "Access runtime checks passed: SSR, private reads, forged tokens, CSRF, image API, Qwik mutations, draft isolation, explicit publication, MCP Access authorization and MCP audit",
  );
} finally {
  await mf.dispose();
}
