import type { RequestEventCommon } from "@qwik.dev/router";
import type { JWTVerifyGetKey } from "jose";
import { accessToken, verifyAccessToken } from "./access";
import { catalog, ToolError } from "../webmcp/catalog";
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
 * catalog の定義から必要なスコープを導出する。公開ツールは read、消すと戻せない操作（記事の削除と画像の掃除）は admin、
 * それ以外の取り消しの効かない操作（consequential）は publish、残りは readOnly なら draft-read、書き込みなら draft-write。
 */
export function requiredScope(name: string): Scope {
  const definition = catalog.find((entry) => entry.name === name);
  if (!definition) throw new ToolError("UNKNOWN_TOOL", "未対応のツールです");
  if (definition.scope === "public") return "read";
  if (irreversible.has(name)) return "admin";
  if (definition.annotations.consequentialHint) return "publish";
  return definition.annotations.readOnlyHint ? "draft-read" : "draft-write";
}
/** ブラウザーでは確認ダイアログを挟む、消すと戻せない操作。エージェントには既定で許さない。 */
const irreversible = new Set(["delete_post", "cleanup_unused_images"]);
function isScope(value: unknown): value is Scope {
  return typeof value === "string" && Object.hasOwn(scopeLevels, value);
}
/** /mcp 用アプリで認証したアイデンティティ（email またはサービストークンの Client ID）と、そこで許すスコープの対応付け。 */
interface ScopeGrant {
  identity: string;
  scopes: Scope[];
}
/** email は大文字小文字を区別しないため、比べる前にそろえる。Client ID はそのまま比べる。 */
const normalizeIdentity = (identity: string) =>
  identity.includes("@") ? identity.toLowerCase() : identity;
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
    return [{ identity: normalizeIdentity(item.identity), scopes }];
  });
}
/** トークンの出所。login は /auth/login を保護するアプリのセッション、mcp は /mcp 用アプリのトークン。 */
type TokenOrigin = "login" | "mcp";
interface Caller {
  identity: string;
  origin: TokenOrigin;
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
  if (!token) return null;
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
  if (!verified) return null;
  const order: [TokenOrigin, string | undefined][] =
    token.source === "header"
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
    if (origin === "login") {
      if (verified.email && verified.subject) return { identity: verified.email, origin };
      continue;
    }
    const identity = verified.email ?? verified.commonName;
    if (identity) return { identity, origin };
  }
  return null;
}
export interface McpAccess {
  clientId: string | null;
  /** /auth/login の利用者（サイトの管理者本人）か。内部の失敗の文言はこの呼び出し元にだけ返す。 */
  owner: boolean;
  level: number;
  manager: boolean;
}
/**
 * 呼び出し元ごとに認可する。level は許可した段階、manager は下書きを含む可視範囲を決める。
 * 認証・権限の不足は ToolError の code で伝える。
 */
export async function authorizeMcp(
  event: AuthEvent,
  name: string,
  getKey?: JWTVerifyGetKey,
): Promise<McpAccess> {
  const required = scopeLevels[requiredScope(name)];
  // dev の管理者 Cookie はすべてのスコープを持つ。本番の Access セッションは以下のアイデンティティ解決で扱う。
  if (isDevServer() && event.cookie.get(DEV_MANAGER_COOKIE)?.value === "1")
    return { clientId: "access", owner: true, level: scopeLevels.admin, manager: true };
  const caller = await identifyCaller(event, getKey);
  // サービストークンを送ったのに検証済みのトークンが無いときは、期限切れや取り消しを匿名の読み取りに
  // すり替えず認証の失敗として伝える。Access がヘッダーを取り除く構成では何もしない。
  if (!caller && event.request.headers.has("CF-Access-Client-Id"))
    throw new ToolError("UNAUTHORIZED", "サービストークンを確認できません");
  let level: number = scopeLevels.read;
  if (caller?.origin === "login") {
    // /auth/login の利用者はサイトの管理画面と同じく管理者として扱う。MCP だけを狭めても同じ Cookie で
    // 管理画面を使えるため、対応付けは /mcp 用アプリのトークンにだけ当てる。
    level = scopeLevels.admin;
  } else if (caller) {
    const identity = normalizeIdentity(caller.identity);
    for (const grant of grants(event))
      if (grant.identity === identity)
        for (const scope of grant.scopes) level = Math.max(level, scopeLevels[scope]);
  }
  if (required > scopeLevels.read) {
    if (!caller) throw new ToolError("UNAUTHORIZED", "認証が必要です");
    if (level < required) throw new ToolError("FORBIDDEN", "権限が不足しています");
  }
  // 公開ツールは認証なしで許す。認証済みなら可視範囲とidに反映する。
  return {
    clientId: caller?.identity ?? null,
    owner: caller?.origin === "login",
    level,
    manager: level >= scopeLevels["draft-read"],
  };
}
