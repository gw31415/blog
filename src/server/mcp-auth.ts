import type { RequestEventCommon } from "@qwik.dev/router";
import { canManagePosts } from "./access";
import { catalog, ToolError, type ToolName } from "../webmcp/catalog";
import { isRecord } from "../content/record";

type AuthEvent = Pick<RequestEventCommon, "request" | "env" | "sharedMap" | "cookie">;
interface Client {
  id: string;
  token: string;
  scopes: Scope[];
}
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
/** MCP_CLIENTS（id・token・scopes のJSON配列）の呼び出し元一覧。 */
function clients(event: AuthEvent): Client[] {
  let value: unknown;
  try {
    value = JSON.parse(event.env.get("MCP_CLIENTS") ?? "");
  } catch {
    // 解析できない設定は呼び出し元なしとして扱い、公開ツールだけを残す。
    return [];
  }
  if (!Array.isArray(value)) return [];
  // 形式が不正な要素と未知のスコープだけを無視する。
  return value.flatMap((item: unknown) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.token !== "string" ||
      !item.id ||
      !item.token
    )
      return [];
    const scopes = Array.isArray(item.scopes) ? item.scopes.filter(isScope) : [];
    return [{ id: item.id, token: item.token, scopes }];
  });
}
function presentedToken(request: Request): string | null {
  return request.headers.get("Authorization")?.match(/^Bearer +(\S+)$/i)?.[1] ?? null;
}
const encoder = new TextEncoder();
async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
/** 先頭の違いで打ち切らず、一致した位置を応答時間から推測させない。 */
function sameDigest(a: Uint8Array, b: Uint8Array) {
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index++) difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return difference === 0;
}
/** 提示側・設定側をともにハッシュ化して比べる。どの要素に一致したかも応答時間に映さない。 */
async function matchingClient(configured: Client[], token: string) {
  const presented = await digest(token);
  let matched: Client | undefined;
  for (const client of configured)
    if (sameDigest(await digest(client.token), presented)) matched ??= client;
  return matched;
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
export async function authorizeMcp(event: AuthEvent, name: string): Promise<McpAccess> {
  const required = scopeLevels[requiredScope(name)];
  // Access の管理者（devでは開発用Cookie）はすべてのスコープを持つ。
  if (await canManagePosts(event))
    return { clientId: "access", level: scopeLevels.publish, manager: true };
  const token = presentedToken(event.request);
  const client = token === null ? undefined : await matchingClient(clients(event), token);
  let level: number = scopeLevels.read;
  for (const scope of client?.scopes ?? []) level = Math.max(level, scopeLevels[scope]);
  if (required > scopeLevels.read) {
    if (!client) throw new ToolError("UNAUTHORIZED", "認証が必要です");
    if (level < required) throw new ToolError("FORBIDDEN", "権限が不足しています");
  }
  // 公開ツールは認証なしで許す。有効なトークンなら可視範囲とidに反映する。
  return {
    clientId: client?.id ?? null,
    level,
    manager: level >= scopeLevels["draft-read"],
  };
}
