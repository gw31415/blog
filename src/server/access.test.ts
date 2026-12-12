import { describe, expect, it, beforeAll, beforeEach, vi } from "vite-plus/test";
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from "jose";
import {
  verifyAccess,
  verifyAccessIdentity,
  requireManager,
  canManagePosts,
  accessIdentity,
} from "./access";
import { isDevServer } from "~/dev/manager";
vi.mock("~/dev/manager", () => ({
  DEV_MANAGER_COOKIE: "blog_dev_manager",
  isDevServer: vi.fn(() => false),
}));
beforeEach(() => vi.mocked(isDevServer).mockReturnValue(false));

const issuer = "https://test.cloudflareaccess.com",
  audience = "blog-aud";
let privateKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  keys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" }],
  });
});
async function token(overrides: Record<string, unknown> = {}) {
  return new SignJWT({
    iss: issuer,
    aud: [audience],
    sub: "person",
    email: "user@example.test",
    type: "app",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
    ...overrides,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(privateKey);
}
const cookieRequest = (cookie: string, assertion?: string) =>
  new Request("https://blog.example/", {
    headers: {
      Cookie: cookie,
      ...(assertion === undefined ? {} : { "Cf-Access-Jwt-Assertion": assertion }),
    },
  });
const config = { ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: audience };
const request = (jwt: string) =>
  new Request("https://blog.example/", { headers: { "Cf-Access-Jwt-Assertion": jwt } });
describe("Access identity", () => {
  it("accepts a signed user token for this application", async () =>
    expect(await verifyAccess(request(await token()), config, keys)).toEqual({
      subject: "person",
    }));
  it.each([
    { aud: "other" },
    { iss: "https://other.cloudflareaccess.com" },
    { exp: 1 },
    { nbf: 9999999999 },
    { type: "service" },
    { email: null },
    { sub: "" },
  ])("rejects invalid claims %j", async (claims) =>
    expect(await verifyAccess(request(await token(claims)), config, keys)).toBeNull(),
  );
  it("rejects missing configuration, missing token, forged email and altered signature", async () => {
    expect(await verifyAccess(request(await token()), {}, keys)).toBeNull();
    expect(
      await verifyAccess(
        new Request("https://blog.example", {
          headers: { "Cf-Access-Authenticated-User-Email": "owner@example.test" },
        }),
        config,
        keys,
      ),
    ).toBeNull();
    const jwt = await token();
    const parts = jwt.split(".");
    parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
    expect(await verifyAccess(request(parts.join(".")), config, keys)).toBeNull();
  });
  it("verifies the application cookie on public routes", async () => {
    const jwt = await token();
    expect(
      await verifyAccess(cookieRequest(`other=1; CF_Authorization=${jwt}; last=2`), config, keys),
    ).toEqual({ subject: "person" });
    expect(await verifyAccess(cookieRequest(`CF_Authorization=${jwt}`), {}, keys)).toBeNull();
    for (const cookie of [
      "CF_Authorization=forged",
      `CF_Authorization=${await token({ exp: 1 })}`,
      `CF_Authorization=${await token({ aud: "other" })}`,
      `CF_Authorization=${await token({ type: "service" })}`,
      `CF_Authorization=${jwt}; CF_Authorization=${jwt}`,
      `Other_CF_Authorization=${jwt}`,
    ])
      expect(await verifyAccess(cookieRequest(cookie), config, keys)).toBeNull();
    expect(
      await verifyAccess(cookieRequest(`CF_Authorization=${jwt}`, "forged"), config, keys),
    ).toBeNull();
  });
  /** サービストークンのクレーム。sub は空文字で、email の代わりに common_name に Client ID が入る。 */
  const serviceClaims = { sub: "", email: undefined, common_name: "client-id" };
  it("accepts a service token by its common name", async () => {
    const jwt = await token(serviceClaims);
    expect(await verifyAccessIdentity(request(jwt), config, keys)).toEqual({
      commonName: "client-id",
    });
    expect(
      await verifyAccessIdentity(cookieRequest(`CF_Authorization=${jwt}`), config, keys),
    ).toEqual({ commonName: "client-id" });
  });
  it("accepts a user by subject and email", async () =>
    expect(await verifyAccessIdentity(request(await token()), config, keys)).toEqual({
      subject: "person",
      email: "user@example.test",
    }));
  it.each([
    { sub: "", email: undefined },
    { email: null },
    { email: "" },
    { sub: "" },
    { ...serviceClaims, common_name: "" },
    { ...serviceClaims, common_name: 12 },
  ])("rejects claims that name neither a user nor a service token %j", async (claims) =>
    expect(await verifyAccessIdentity(request(await token(claims)), config, keys)).toBeNull(),
  );
  it.each([
    { aud: "other" },
    { iss: "https://other.cloudflareaccess.com" },
    { exp: 1 },
    { nbf: 9999999999 },
    { type: "service" },
    { sub: undefined },
  ])("rejects invalid service tokens %j", async (claims) =>
    expect(
      await verifyAccessIdentity(
        request(await token({ ...serviceClaims, ...claims })),
        config,
        keys,
      ),
    ).toBeNull(),
  );
  it("keeps service tokens out of management", async () => {
    expect(await verifyAccess(request(await token(serviceClaims)), config, keys)).toBeNull();
    // common_name を持っても、email と sub がある利用者は従来どおり管理者になれる。
    expect(
      await verifyAccess(request(await token({ common_name: "client-id" })), config, keys),
    ).toEqual({ subject: "person" });
  });
  it("rejects cross-origin mutations even after authentication", async () => {
    vi.mocked(isDevServer).mockReturnValue(true);
    const event = {
      env: { get: () => undefined },
      cookie: { get: () => ({ value: "1" }) },
      request: new Request("https://blog.example/", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      }),
      url: new URL("https://blog.example/"),
      sharedMap: new Map(),
      error: (_status: number, message: string) => new Error(message),
    };
    await expect(requireManager(event)).rejects.toThrow("送信元");
  });
});

it("does not grant production management from the development cookie", async () => {
  const event = {
    request: new Request("https://blog.example/", { headers: { Cookie: "blog_dev_manager=1" } }),
    sharedMap: new Map(),
    env: { get: () => undefined },
    cookie: { get: () => ({ value: "1" }) },
  };
  expect(await canManagePosts(event)).toBe(false);
});

it("uses the development cookie for both granting and removing management", async () => {
  vi.mocked(isDevServer).mockReturnValue(true);
  for (const value of [undefined, "0", "1"]) {
    const event = {
      request: new Request("https://blog.example/"),
      sharedMap: new Map(),
      env: { get: () => undefined },
      cookie: { get: () => (value === undefined ? undefined : { value }) },
    };
    expect(await canManagePosts(event)).toBe(value === "1");
  }
});

it("shares identity only within the same request context", async () => {
  const event = {
    request: new Request("https://blog.example/"),
    env: { get: vi.fn(() => undefined) },
    cookie: { get: () => undefined },
    sharedMap: new Map(),
  };
  const first = accessIdentity(event);
  expect(accessIdentity({ ...event })).toBe(first);
  expect(event.env.get).toHaveBeenCalledTimes(2);
  const other = accessIdentity({ ...event, sharedMap: new Map() });
  expect(other).not.toBe(first);
  expect(await first).toBeNull();
  expect(await other).toBeNull();
});
