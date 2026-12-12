import type { RequestEventCommon } from "@qwik.dev/router";
import type { JWTVerifyGetKey } from "jose";
import { verifyAccessIdentity } from "./access";
import { catalog, ToolError, type ToolName } from "../webmcp/catalog";
import { isRecord } from "../content/record";
import { DEV_MANAGER_COOKIE, isDevServer } from "~/dev/manager";

type AuthEvent = Pick<RequestEventCommon, "request" | "env"> & {
  cookie: { get(name: string): { value: string } | null | undefined };
};
/** 弱い順のスコープ。上の段階は下の段階の権限を含む。 */
export const scopeLevels = { read: 0, "draft-read": 1, "draft-write": 2, publish: 3 } as const;
export type Scope = keyof typeof scopeLevels;
/** 注釈からは決まらない必要スコープ。破壊的な操作は公開と同格にする。 */
const scopeOverrides: Partial<Record<ToolName, Scope>> = {
  publish_saved_post: "publish",
  delete_post: "publish",
};
/** catalog の定義から必要なスコープを導出する。 */
export function requiredScope(name: string): Scope {
  const definition = catalog.find((entry) => entry.name === name);
  if (!definition) throw new ToolError("UNKNOWN_TOOL", "未対応のツールです");
  return (
    scopeOverrides[definition.name] ??
    (definition.scope === "public"
      ? "read"
      : definition.annotations.readOnlyHint
        ? "draft-read"
        : "draft-write")
  );
}
function isScope(value: unknown): value is Scope {
  return typeof value === "string" && Object.hasOwn(scopeLevels, value);
}
/** 認証済みアイデンティティ（email またはサービストークンの Client ID）と、そこで許すスコープの対応付け。 */
interface ScopeGrant {
  identity: string;
  scopes: Scope[];
}
/** MCP_ACCESS_SCOPES（identity・scopes のJSON配列）の対応付け。秘密は含まない。 */
function grants(event: AuthEvent): ScopeGrant[] {
  let value: unknown;
  try {
    value = JSON.parse(event.env.get("MCP_ACCESS_SCOPES") ?? "");
  } catch {
    // 解析できない設定は対応付けなしとして扱い、認証済みの既定の扱いだけを残す。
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
interface Caller {
  identity: string;
  origin: TokenOrigin;
}
/**
 * Access のトークンから呼び出し元を特定する。ヘッダーは /mcp 用アプリから、ヘッダーがなければ Cookie は
 * /auth/login のアプリから検証し、成立しなければもう一方の AUD でも確かめる。ヘッダーがあるときは Cookie にフォールバックしない。
 */
async function identify(event: AuthEvent, getKey?: JWTVerifyGetKey): Promise<Caller | null> {
  const ACCESS_TEAM_DOMAIN = event.env.get("ACCESS_TEAM_DOMAIN");
  const audiences: [TokenOrigin, string | undefined][] = event.request.headers.has(
    "Cf-Access-Jwt-Assertion",
  )
    ? [
        ["mcp", event.env.get("MCP_ACCESS_AUD")],
        ["login", event.env.get("ACCESS_AUD")],
      ]
    : [
        ["login", event.env.get("ACCESS_AUD")],
        ["mcp", event.env.get("MCP_ACCESS_AUD")],
      ];
  for (const [origin, ACCESS_AUD] of audiences) {
    // AUD が空・未設定の経路は検証しない。
    if (!ACCESS_AUD?.trim()) continue;
    const verified = await verifyAccessIdentity(
      event.request,
      { ACCESS_TEAM_DOMAIN, ACCESS_AUD },
      getKey,
    );
    // /auth/login のセッションは利用者（email と sub）だけを認める。common_name だけのトークンは
    // サービストークンなので、/mcp 用アプリのトークンとしてだけ受け付ける。
    const identity =
      origin === "login" ? verified?.email : (verified?.email ?? verified?.commonName);
    if (identity) return { identity, origin };
  }
  return null;
}
export interface McpAccess {
  clientId: string | null;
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
    return { clientId: "access", level: scopeLevels.publish, manager: true };
  const caller = await identify(event, getKey);
  // サービストークンを送ったのに検証済みのトークンが無いときは、期限切れや取り消しを匿名の読み取りに
  // すり替えず認証の失敗として伝える。Access がヘッダーを取り除く構成では何もしない。
  if (!caller && event.request.headers.has("CF-Access-Client-Id"))
    throw new ToolError("UNAUTHORIZED", "サービストークンを確認できません");
  let level: number = scopeLevels.read;
  if (caller) {
    const granted = grants(event).filter((grant) => grant.identity === caller.identity);
    for (const grant of granted)
      for (const scope of grant.scopes) level = Math.max(level, scopeLevels[scope]);
    // 対応付けのない /auth/login セッションは管理者として全スコープを、/mcp 用トークンは読み取りだけを許す。
    if (!granted.length && caller.origin === "login") level = scopeLevels.publish;
  }
  if (required > scopeLevels.read) {
    if (!caller) throw new ToolError("UNAUTHORIZED", "認証が必要です");
    if (level < required) throw new ToolError("FORBIDDEN", "権限が不足しています");
  }
  // 公開ツールは認証なしで許す。認証済みなら可視範囲とidに反映する。
  return {
    clientId: caller?.identity ?? null,
    level,
    manager: level >= scopeLevels["draft-read"],
  };
}
