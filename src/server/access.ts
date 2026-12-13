import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
interface AccessEvent {
  request: Request;
  sharedMap: object;
  env: { get(name: string): string | undefined };
  cookie: { get(name: string): { value: string } | null | undefined };
}

export interface AccessConfig {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}
export interface AccessIdentity {
  subject: string;
}
/** 検証済みトークンの持ち主。利用者は subject と email、サービストークンは commonName だけを持つ。 */
export interface AccessTokenIdentity {
  subject?: string;
  email?: string;
  commonName?: string;
}
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
/** 要求が持つ Access のトークン。ヘッダーを優先し、ヘッダーがなければ単一の Cookie を使う。 */
export function accessToken(
  request: Request,
): { token: string; source: "header" | "cookie" } | null {
  // Access injects the header on protected paths only. Public paths receive
  // the same signed application token through the host-wide cookie.
  const header = request.headers.get("Cf-Access-Jwt-Assertion");
  if (header !== null) return header ? { token: header, source: "header" } : null;
  const cookies = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("CF_Authorization="));
  const token = cookies.length === 1 ? cookies[0].slice("CF_Authorization=".length) : "";
  return token ? { token, source: "cookie" } : null;
}
/** 検証済みトークンの持ち主と、トークンの aud のうち許可したもの。 */
export interface VerifiedAccessToken extends AccessTokenIdentity {
  audiences: string[];
}
/**
 * Access のアプリケーショントークンを、許可する AUD のどれかで一度だけ検証する。
 * 検証に失敗したか持ち主を特定できないときは null。
 */
export async function verifyAccessToken(
  request: Request,
  config: { ACCESS_TEAM_DOMAIN?: string; audiences: (string | undefined)[] },
  getKey?: JWTVerifyGetKey,
): Promise<VerifiedAccessToken | null> {
  const found = accessToken(request);
  const domain = config.ACCESS_TEAM_DOMAIN?.trim();
  const audiences = config.audiences.flatMap((value) => (value?.trim() ? [value.trim()] : []));
  if (!found || !domain || !audiences.length) return null;
  const issuer = domain.startsWith("https://") ? domain.replace(/\/$/, "") : `https://${domain}`;
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) return null;
  try {
    let keys = getKey ?? keySets.get(issuer);
    if (!keys) {
      const remote = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
        timeoutDuration: 5000,
      });
      keySets.set(issuer, remote);
      keys = remote;
    }
    const { payload } = await jwtVerify(found.token, keys, {
      issuer,
      audience: audiences,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub"],
    });
    if (payload.type !== "app") return null;
    // 利用者は email と sub、サービストークンは common_name（Client ID）で特定する。どちらも無ければ認めない。
    const email = typeof payload.email === "string" && payload.email ? payload.email : undefined;
    const commonName =
      typeof payload.common_name === "string" && payload.common_name
        ? payload.common_name
        : undefined;
    const user = email && payload.sub ? { subject: payload.sub, email } : undefined;
    if (!user && !commonName) return null;
    const claimed = typeof payload.aud === "string" ? [payload.aud] : (payload.aud ?? []);
    return {
      ...user,
      ...(commonName ? { commonName } : {}),
      audiences: audiences.filter((audience) => claimed.includes(audience)),
    };
  } catch {
    return null;
  }
}
/**
 * Access のアプリケーショントークンを検証し、持ち主を返す。検証に失敗したか持ち主を特定できないときは null。
 * サービストークンと利用者を区別しないため、管理者権限には利用者だけを返す verifyAccess を使う。
 */
export async function verifyAccessIdentity(
  request: Request,
  config: AccessConfig,
  getKey?: JWTVerifyGetKey,
): Promise<AccessTokenIdentity | null> {
  const verified = await verifyAccessToken(
    request,
    { ACCESS_TEAM_DOMAIN: config.ACCESS_TEAM_DOMAIN, audiences: [config.ACCESS_AUD] },
    getKey,
  );
  if (!verified) return null;
  const { audiences: _audiences, ...identity } = verified;
  return identity;
}
export async function verifyAccess(
  request: Request,
  config: AccessConfig,
  getKey?: JWTVerifyGetKey,
): Promise<AccessIdentity | null> {
  const identity = await verifyAccessIdentity(request, config, getKey);
  // This application grants management to authenticated people, not service tokens.
  if (!identity?.subject || !identity.email) return null;
  return { subject: identity.subject };
}
const identities = new WeakMap<object, Promise<AccessIdentity | null>>();
export function accessIdentity(event: AccessEvent): Promise<AccessIdentity | null> {
  let identity = identities.get(event.sharedMap);
  if (!identity) {
    identity = verifyAccess(event.request, {
      ACCESS_TEAM_DOMAIN: event.env.get("ACCESS_TEAM_DOMAIN"),
      ACCESS_AUD: event.env.get("ACCESS_AUD"),
    });
    identities.set(event.sharedMap, identity);
  }
  return identity;
}
/** Cheap pre-check: a request that carries no credential cannot be a manager's. */
export function presentsCredentials(event: Pick<AccessEvent, "request" | "cookie">) {
  return (
    event.request.headers.has("Cf-Access-Jwt-Assertion") ||
    !!event.cookie.get("CF_Authorization") ||
    (isDevServer() && event.cookie.get(DEV_MANAGER_COOKIE)?.value === "1")
  );
}
export async function canManagePosts(event: AccessEvent) {
  if (isDevServer()) {
    return event.cookie.get(DEV_MANAGER_COOKIE)?.value === "1";
  }
  return !!(await accessIdentity(event));
}
/** 管理操作を拒否する理由。許可するときは null。 */
export async function managerDenial(
  event: AccessEvent & { url: URL },
): Promise<{ code: "AUTH" | "ORIGIN"; message: string } | null> {
  if (!(await canManagePosts(event)))
    return { code: "AUTH", message: "Cloudflare Accessへのログインが必要です" };
  if (
    !["GET", "HEAD", "OPTIONS"].includes(event.request.method) &&
    event.request.headers.get("Origin") !== event.url.origin
  )
    return { code: "ORIGIN", message: "送信元が不正です" };
  return null;
}
export async function requireManager(
  event: AccessEvent & { url: URL; error(status: 403, message: string): unknown },
) {
  const denial = await managerDenial(event);
  if (denial) throw event.error(403, denial.message);
}
