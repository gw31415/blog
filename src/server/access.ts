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
/**
 * Access のアプリケーショントークンを検証し、持ち主を返す。検証に失敗したか持ち主を特定できないときは null。
 * サービストークンと利用者を区別しないため、管理者権限には利用者だけを返す verifyAccess を使う。
 */
export async function verifyAccessIdentity(
  request: Request,
  config: AccessConfig,
  getKey?: JWTVerifyGetKey,
): Promise<AccessTokenIdentity | null> {
  // Access injects the header on protected paths only. Public paths receive
  // the same signed application token through the host-wide cookie.
  const cookies = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("CF_Authorization="));
  const token =
    request.headers.get("Cf-Access-Jwt-Assertion") ??
    (cookies.length === 1 ? cookies[0].slice("CF_Authorization=".length) : null);
  const domain = config.ACCESS_TEAM_DOMAIN?.trim();
  const audience = config.ACCESS_AUD?.trim();
  if (!token || !domain || !audience) return null;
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
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience,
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
    return { ...user, ...(commonName ? { commonName } : {}) };
  } catch {
    return null;
  }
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
