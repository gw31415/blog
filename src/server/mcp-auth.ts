import type { RequestEventCommon } from "@qwik.dev/router";
import type { JWTVerifyGetKey } from "jose";
import { accessToken, verifyAccessToken, type VerifiedAccessToken } from "./access";
import { ToolError } from "../webmcp/catalog";
import { isRecord } from "../content/record";
import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";

type AuthEvent = Pick<RequestEventCommon, "request" | "env"> & {
  cookie: { get(name: string): { value: string } | null | undefined };
};
/** 弱い順のスコープ。上の段階は下の段階の権限を含む。 */
export const scopeLevels = {
  read: 0,
  "draft-read": 1,
  "draft-write": 2,
  publish: 3,
  admin: 4,
} as const;
export type Scope = keyof typeof scopeLevels;
/**
 * MCP で公開するツールごとに必要なスコープ。catalog の注釈から導かず、ここに明示する。
 * MCP に新しいツールを出すときは、ここに段階を書くまで呼び出せず一覧にも出ない（mcp.test が欠けを検出する）。
 * 消すと戻せない操作（記事の削除と画像の掃除）は、ブラウザーでは確認ダイアログを挟むため、エージェントには既定で許さない admin にする。
 */
export const toolScopes: Readonly<Record<string, Scope>> = {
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
  delete_post: "admin",
  cleanup_unused_images: "admin",
};
/** ツールに必要なスコープ。対応表に無いツールは実行できない。 */
export function requiredScope(name: string): Scope {
  const scope = Object.hasOwn(toolScopes, name) ? toolScopes[name] : undefined;
  if (!scope) throw new ToolError("UNKNOWN_TOOL", "未対応のツールです");
  return scope;
}
function isScope(value: unknown): value is Scope {
  return typeof value === "string" && Object.hasOwn(scopeLevels, value);
}
/** /mcp 用アプリで認証したアイデンティティ（email またはサービストークンの Client ID）と、そこで許すスコープの対応付け。 */
interface ScopeGrant {
  identity: string;
  scopes: Scope[];
}
/** email は大文字小文字を区別しないため、比べる前にそろえる。Client ID はそのまま比べる。 */
const normalizeIdentity = (identity: string, kind: Caller["kind"]) =>
  kind === "email" ? identity.toLowerCase() : identity;
/**
 * MCP_ACCESS_SCOPES（identity・scopes のJSON配列）の対応付け。秘密は含まない。
 * 解析できない設定は対応付けなしとして扱い、/mcp 用トークンには読み取りだけを残す（安全側に倒す）。
 */
function grants(event: AuthEvent): ScopeGrant[] {
  let value: unknown;
  try {
    value = JSON.parse(event.env.get("MCP_ACCESS_SCOPES") ?? "");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  // 形式が不正な要素と未知のスコープだけを無視する。
  return value.flatMap((item: unknown) => {
    if (!isRecord(item) || typeof item.identity !== "string" || !item.identity) return [];
    const scopes = Array.isArray(item.scopes) ? item.scopes.filter(isScope) : [];
    return [{ identity: item.identity, scopes }];
  });
}
/** トークンの出所。login は /auth/login を保護するアプリのセッション、mcp は /mcp 用アプリのトークン。 */
type TokenOrigin = "login" | "mcp";
export interface Caller {
  identity: string;
  origin: TokenOrigin;
  source: "header" | "cookie";
  kind: "email" | "service";
}
/**
 * Access のトークンから呼び出し元を特定する。トークンはヘッダーを優先し、ヘッダーがなければ Cookie を使う（フォールバックしない）。
 * 署名は両方の AUD を許して一度だけ検証し、出所は aud で決める。両方に当てはまるときはヘッダーなら mcp、Cookie なら login。
 * login はサイトの管理画面と同じく利用者（email と sub）だけを認め、サービストークンは mcp からだけ認める。
 */
const identified = new WeakMap<Request, Promise<Caller | null>>();
/** 同じ要求のトークンは一度だけ検証する（本文の上限を決めるときと、ツールを認可するときで共有する）。 */
export function identifyCaller(event: AuthEvent, getKey?: JWTVerifyGetKey): Promise<Caller | null> {
  let found = identified.get(event.request);
  if (!found) {
    found = identify(event, getKey);
    identified.set(event.request, found);
  }
  return found;
}
async function identify(event: AuthEvent, getKey?: JWTVerifyGetKey): Promise<Caller | null> {
  const token = accessToken(event.request);
  if (!token || (token.source === "cookie" && event.request.headers.has("CF-Access-Client-Id")))
    return null;
  const loginAudience = event.env.get("ACCESS_AUD")?.trim() || undefined;
  const mcpAudience = event.env.get("MCP_ACCESS_AUD")?.trim() || undefined;
  const verified = await verifyAccessToken(
    event.request,
    {
      ACCESS_TEAM_DOMAIN: event.env.get("ACCESS_TEAM_DOMAIN"),
      audiences: [loginAudience, mcpAudience],
    },
    getKey,
  );
  return verified && verifiedCaller(verified, token.source, loginAudience, mcpAudience);
}
export function verifiedCaller(
  verified: VerifiedAccessToken,
  source: Caller["source"],
  loginAudience: string | undefined,
  mcpAudience: string | undefined,
): Caller | null {
  const order: [TokenOrigin, string | undefined][] =
    source === "header"
      ? [
          ["mcp", mcpAudience],
          ["login", loginAudience],
        ]
      : [
          ["login", loginAudience],
          ["mcp", mcpAudience],
        ];
  for (const [origin, audience] of order) {
    if (!audience || !verified.audiences.includes(audience)) continue;
    if (verified.email && verified.subject)
      return {
        identity: normalizeIdentity(verified.email, "email"),
        kind: "email",
        origin,
        source,
      };
    if (origin === "mcp" && verified.commonName)
      return { identity: verified.commonName, kind: "service", origin, source };
  }
  return null;
}
export interface McpAccess {
  clientId: string | null;
  /** 資格情報の出所。dev は開発サーバーの管理者 Cookie、null は匿名。mcp_audit に残す。 */
  origin: TokenOrigin | "dev" | null;
  /** /auth/login の利用者（サイトの管理者本人）か。内部の失敗の文言はこの呼び出し元にだけ返す。 */
  owner: boolean;
  level: number;
  manager: boolean;
}
/**
 * ヘッダーで資格情報を送ったのに検証できない要求の失敗。期限切れ・取り消し・偽造を匿名の読み取りにすり替えず、
 * 認証の失敗として伝える。Cookie はブラウザーが自動で送るため、検証できなくても匿名として扱う（null）。
 * サービストークンの Client ID だけが届く場合（Access が受け付けず JWT を付けなかった）も同じ。
 */
export function unverifiedCredential(request: Request, caller: Caller | null): ToolError | null {
  if (caller?.source === "header") return null;
  if (request.headers.has("Cf-Access-Jwt-Assertion"))
    return new ToolError("UNAUTHORIZED", "Access のトークンを確認できません");
  if (request.headers.has("CF-Access-Client-Id"))
    return new ToolError("UNAUTHORIZED", "サービストークンを確認できません");
  return null;
}
/** dev の管理者 Cookie を持つか（開発サーバーでだけ有効）。 */
export function isDevManager(event: Pick<AuthEvent, "cookie">): boolean {
  return isDevServer() && event.cookie.get(DEV_MANAGER_COOKIE)?.value === "1";
}
/**
 * 呼び出し元と、そこに許した段階を決める。level は許可した段階、manager は下書きを含む可視範囲を決める。
 * ヘッダーの資格情報を検証できなければ UNAUTHORIZED の ToolError を投げる。
 */
export async function resolveMcpAccess(
  event: AuthEvent,
  getKey?: JWTVerifyGetKey,
): Promise<McpAccess> {
  const caller = await identifyCaller(event, getKey);
  const rejected = unverifiedCredential(event.request, caller);
  if (rejected) throw rejected;
  // dev の管理者 Cookie はすべてのスコープを持つ。本番の Access セッションは以下のアイデンティティ解決で扱う。
  if (isDevManager(event) && caller?.source !== "header")
    return {
      clientId: "access",
      origin: "dev",
      owner: true,
      level: scopeLevels.admin,
      manager: true,
    };
  let level: number = scopeLevels.read;
  if (caller?.origin === "login") {
    // /auth/login の利用者はサイトの管理画面と同じく管理者として扱う。MCP だけを狭めても同じ Cookie で
    // 管理画面を使えるため、対応付けは /mcp 用アプリのトークンにだけ当てる。
    level = scopeLevels.admin;
  } else if (caller) {
    for (const grant of grants(event))
      if (normalizeIdentity(grant.identity, caller.kind) === caller.identity)
        for (const scope of grant.scopes) level = Math.max(level, scopeLevels[scope]);
  }
  return {
    clientId: caller?.identity ?? null,
    origin: caller?.origin ?? null,
    owner: caller?.origin === "login",
    level,
    manager: level >= scopeLevels["draft-read"],
  };
}
/**
 * ツールの呼び出しを認可する。認証の不足は UNAUTHORIZED、段階の不足は FORBIDDEN の ToolError で伝える。
 * 公開ツールは認証なしで許し、認証済みなら可視範囲とidに反映する。
 */
export async function authorizeMcp(
  event: AuthEvent,
  name: string,
  getKey?: JWTVerifyGetKey,
): Promise<McpAccess> {
  requiredScope(name);
  const access = await resolveMcpAccess(event, getKey);
  checkScope(access, name);
  return access;
}
/** 解決済みの呼び出し元がツールを使えるかを確かめる。認証の不足は UNAUTHORIZED、段階の不足は FORBIDDEN。 */
export function checkScope(access: McpAccess, name: string) {
  const required = scopeLevels[requiredScope(name)];
  if (required > scopeLevels.read) {
    if (!access.clientId) throw new ToolError("UNAUTHORIZED", "認証が必要です");
    if (access.level < required) throw new ToolError("FORBIDDEN", "権限が不足しています");
  }
}
/** 段階の数値に対応するスコープ名（記録用）。 */
export function scopeName(level: number): Scope {
  const found = Object.entries(scopeLevels).find(([, value]) => value === level);
  return found && isScope(found[0]) ? found[0] : "read";
}
