import type { RequestEventCommon } from "@qwik.dev/router";
import { catalog, failure, toolDescription, ToolError, validateInput } from "../webmcp/catalog";
import { isRecord } from "../content/record";
import {
  checkScope,
  requiredScope,
  resolveMcpAccess,
  scopeLevels,
  scopeName,
  toolScopes,
  type McpAccess,
} from "./mcp-auth";
import {
  beginAudit,
  finishAudit,
  IRREVERSIBLE_TOOLS,
  previousState,
  recordDenied,
  resultPostId,
  type AuditCaller,
  type AuditResult,
} from "./mcp-audit";
import { database } from "./posts";
import { executeServerTool, serverToolNames } from "./webmcp";

export interface McpResponse {
  status: number;
  /** 通知への202など、本文を持たない応答では省く。 */
  body?: unknown;
}
type RpcId = string | number | null;
function reply(id: RpcId, result: unknown): McpResponse {
  return { status: 200, body: { jsonrpc: "2.0", id, result } };
}
function rpcError(id: RpcId, code: number, message: string, status = 200): McpResponse {
  return { status, body: { jsonrpc: "2.0", id, error: { code, message } } };
}
/** id を持たなければ通知。文字列・数値・null 以外は応答の相手が特定できないため null にする。 */
function requestId(message: Record<string, unknown>): RpcId | undefined {
  if (!("id" in message)) return undefined;
  const { id } = message;
  return typeof id === "string" || typeof id === "number" || id === null ? id : null;
}
/**
 * MCP で公開するツール。サーバーで実行できるツールのうち、編集画面への挿入が本体の attach_image を除く
 * （配信画像の URL は list_images の variants から決まる）。delete_post と cleanup_unused_images は
 * 画面での確認の代わりに admin スコープで守る（mcp-auth の toolScopes）。
 */
export const mcpToolNames: string[] = serverToolNames.filter((name) => name !== "attach_image");
/** 対応するプロトコルの版。新しい順。要求された版が無ければ最新を返す。 */
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/**
 * catalog のうち MCP で公開するツールで、呼び出し元の段階で使えるもの。注釈は標準MCPのreadOnlyHintとdestructiveHintだけを渡す。
 * 段階が対応表に無いツールは出さない。
 */
function serverTools(level: number) {
  return catalog.flatMap((entry) =>
    mcpToolNames.includes(entry.name) &&
    Object.hasOwn(toolScopes, entry.name) &&
    scopeLevels[toolScopes[entry.name]] <= level
      ? [
          {
            name: entry.name,
            description: toolDescription(entry, "mcp"),
            inputSchema: entry.inputSchema,
            annotations: {
              readOnlyHint: entry.annotations.readOnlyHint,
              destructiveHint: entry.annotations.consequentialHint,
            },
          },
        ]
      : [],
  );
}
/** 認証の失敗は HTTP 401 と JSON-RPC のエラーで返す（MCP の認可仕様）。 */
function unauthorized(id: RpcId, error: ToolError): McpResponse {
  return rpcError(id, -32001, error.message, 401);
}
async function listTools(event: RequestEventCommon, id: RpcId): Promise<McpResponse> {
  try {
    const access = await resolveMcpAccess(event);
    return reply(id, { tools: serverTools(access.level) });
  } catch (error) {
    if (error instanceof ToolError && error.code === "UNAUTHORIZED") return unauthorized(id, error);
    throw error;
  }
}
/** 記録する呼び出し元。書き込みと拒否の記録は、資格情報を検証できた呼び出し元にだけ足す。 */
function auditCaller(access: McpAccess): AuditCaller {
  return {
    caller: access.clientId ?? "anonymous",
    origin: access.origin,
    scope: scopeName(access.level),
    limited: !access.owner && access.origin !== "dev",
  };
}
const unrecorded = (message: string) => new ToolError("AUDIT_UNAVAILABLE", message);
function toolResult(id: RpcId, result: unknown): McpResponse {
  const content = [{ type: "text", text: JSON.stringify(result) }];
  return reply(
    id,
    isRecord(result)
      ? { content, structuredContent: result, isError: false }
      : { content, isError: false },
  );
}
/**
 * 書き込み以上のツールを、だれが何をしたかを D1 の mcp_audit に残してから実行する。
 * 入力を検証してから前の状態を読み、実行の前に1行（started）を足し、実行の後に結果（ok・failed）を書く。
 * 消す・公開するツールと、内容を置き換える下書きの保存は、置き換わる内容を残せなければ何も変えずに AUDIT_UNAVAILABLE で断る。
 * 何も置き換えない呼び出し（下書きの作成、何も変えない保存など）は記録できなくても実行し、結果に auditRecorded: false を付ける。
 * 前の状態を読めない（D1 の読み取りや記事の解読に失敗した）ときは、記録の失敗とは区別してその失敗をそのまま返す。
 */
async function auditedCall(
  event: RequestEventCommon,
  name: string,
  args: unknown,
  access: McpAccess,
): Promise<unknown> {
  const input = validateInput(name, args);
  const db = database(event);
  const previous = await previousState(db, name, input);
  // 記事が無い・版が違う呼び出しは、記録も実行もせずに断る（ツールも同じ理由で何も変えずに失敗する）。
  // 実行の前に別の保存が版を合わせても、前の状態を残さずに実行されることはない。
  const skipped = previous.snapshots.length === 1 ? previous.snapshots[0].note : null;
  if (skipped === "not found") throw new ToolError("NOT_FOUND", "記事が見つかりません");
  if (skipped === "version mismatch")
    throw new ToolError("CONFLICT", "記事が変更されています。再取得してください");
  if (previous.incomplete)
    throw unrecorded(
      "置き換わる内容が大きすぎて記録できないため実行しませんでした。ブラウザーの編集画面から操作してください",
    );
  // 前の状態を残す行があれば、その行を足せないときは実行しない。
  const required =
    IRREVERSIBLE_TOOLS.includes(name) || previous.snapshots.some((item) => item.json !== null);
  let rows: number[] | null = null;
  try {
    rows = await beginAudit(db, auditCaller(access), name, previous);
  } catch (error) {
    // 呼び出し元の記録の上限は、そのまま理由を返す。
    if (error instanceof ToolError) throw error;
    console.error("MCP audit failed", name, error);
    if (required)
      throw unrecorded("操作を記録できないため実行しませんでした。時間をおいて再試行してください");
  }
  const finish = async (result: AuditResult) => {
    if (!rows) return;
    try {
      await finishAudit(db, rows, result);
    } catch (error) {
      console.error("MCP audit failed", name, error);
    }
  };
  let result: unknown;
  try {
    result = await executeServerTool(event, name, input, access);
  } catch (error) {
    // ToolError（版の競合・検証・見つからないなど）は何も変えずに失敗している。それ以外は途中まで進んだ可能性があるため前の状態を残す。
    await finish({
      outcome: "failed",
      note: failure(error).error.code,
      dropSnapshot: error instanceof ToolError,
    });
    throw error;
  }
  await finish({
    outcome: "ok",
    postId: resultPostId(result),
    version: isRecord(result) && typeof result.version === "string" ? result.version : null,
    note: isRecord(result) && typeof result.warning === "string" ? "warning" : null,
  });
  // wrangler tail でも追えるように1行のログも出す（Workers Logs は切っているため、記録の正本は mcp_audit）。
  console.info(
    JSON.stringify({
      event: "mcp.write",
      tool: name,
      caller: access.clientId,
      id: resultPostId(result),
    }),
  );
  return rows || !isRecord(result) ? result : { ...result, auditRecorded: false };
}
/** 段階の不足で断った書き込みの試みを記録する。記録できなくても応答は変えない。 */
async function auditDenied(event: RequestEventCommon, name: string, access: McpAccess) {
  try {
    await recordDenied(database(event), auditCaller(access), name, "FORBIDDEN");
  } catch (error) {
    console.error("MCP audit failed", name, error);
  }
}
async function callTool(
  event: RequestEventCommon,
  id: RpcId,
  params: Record<string, unknown>,
): Promise<McpResponse> {
  const name = params.name;
  // catalog に無い名前と、エディターの状態を前提にするツールは実行できない。
  if (typeof name !== "string" || !mcpToolNames.includes(name))
    return rpcError(id, -32602, "Invalid params");
  let trusted = false;
  let access: McpAccess | null = null;
  // 書き込み以上の操作は D1 の mcp_audit に残す。断った試みは、資格情報を検証できた呼び出し元の段階の不足（FORBIDDEN）だけを残す。
  // 匿名・検証できない呼び出し元の試みは残さない（だれでも D1 への書き込みを起こせないようにする）。
  let write = false;
  try {
    write = scopeLevels[requiredScope(name)] >= scopeLevels["draft-write"];
    access = await resolveMcpAccess(event);
    trusted = access.owner;
    checkScope(access, name);
    // arguments を省いたものと null は、引数なしとして扱う。
    const args =
      params.arguments === undefined || params.arguments === null ? {} : params.arguments;
    return toolResult(
      id,
      write
        ? await auditedCall(event, name, args, access)
        : await executeServerTool(event, name, args, access),
    );
  } catch (error) {
    if (write && error instanceof ToolError && error.code === "FORBIDDEN" && access?.clientId)
      await auditDenied(event, name, access);
    // 資格情報の不足・不正だけを HTTP 401 で伝える。段階の不足（FORBIDDEN）や実行中の失敗はツールの結果として返し、
    // MCP クライアントがツールのエラーとして表示できるようにする。
    if (error instanceof ToolError && error.code === "UNAUTHORIZED") return unauthorized(id, error);
    // ToolError の文言は利用者向け。それ以外（D1 の失敗など）は内部の文言を含みうるため、
    // サイトの管理者本人にだけそのまま返し、サービストークンや匿名の呼び出し元には一般的な文言にする。
    const { code, message } = failure(error).error;
    if (!(error instanceof ToolError) && !trusted) {
      console.error("MCP tool failed", name, error);
      return reply(id, {
        content: [{ type: "text", text: "FAILED: 処理できませんでした" }],
        isError: true,
      });
    }
    return reply(id, { content: [{ type: "text", text: `${code}: ${message}` }], isError: true });
  }
}
/** Streamable HTTP のステートレスな応答。JSON-RPC 2.0 の単一オブジェクトだけを受け付ける。 */
export async function respondTo(event: RequestEventCommon, text: string): Promise<McpResponse> {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string")
    return rpcError(
      isRecord(message) ? (requestId(message) ?? null) : null,
      -32600,
      "Invalid Request",
    );
  const id = requestId(message);
  // 通知には応答しない。
  if (id === undefined) return { status: 202 };
  const params: unknown = message.params;
  switch (message.method) {
    case "initialize":
      return reply(id, {
        protocolVersion:
          isRecord(params) &&
          typeof params.protocolVersion === "string" &&
          protocolVersions.includes(params.protocolVersion)
            ? params.protocolVersion
            : protocolVersions[0],
        capabilities: { tools: {} },
        serverInfo: { name: "amas-blog", version: "1.0.0" },
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return listTools(event, id);
    case "tools/call":
      return callTool(event, id, isRecord(params) ? params : {});
    default:
      return rpcError(id, -32601, "Method not found");
  }
}
