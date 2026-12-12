import type { RequestEventCommon } from "@qwik.dev/router";
import { catalog, failure, toolDescription, ToolError } from "../webmcp/catalog";
import { isRecord } from "../content/record";
import { authorizeMcp, requiredScope } from "./mcp-auth";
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
 * 画面での確認の代わりに publish スコープで守る（mcp-auth の requiredScope）。
 */
export const mcpToolNames: string[] = serverToolNames.filter((name) => name !== "attach_image");
/** 対応するプロトコルの版。新しい順。要求された版が無ければ最新を返す。 */
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** catalog のうち MCP で公開するツール。注釈は標準MCPのreadOnlyHintとdestructiveHintだけを渡す。 */
function serverTools() {
  return catalog.flatMap((entry) =>
    mcpToolNames.includes(entry.name)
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
  try {
    const access = await authorizeMcp(event, name);
    trusted = access.manager;
    // arguments を省いたものと null は、引数なしとして扱う。
    const args =
      params.arguments === undefined || params.arguments === null ? {} : params.arguments;
    const result = await executeServerTool(event, name, args, access);
    // 書き込み以上の操作は、だれが何をしたかを残す（wrangler tail やログの送り先で見る）。
    if (access.clientId && requiredScope(name) !== "read" && requiredScope(name) !== "draft-read")
      console.info(
        JSON.stringify({
          event: "mcp.write",
          tool: name,
          caller: access.clientId,
          identifier:
            isRecord(args) && typeof args.identifier === "string" ? args.identifier : null,
          id: isRecord(result) && typeof result.id === "string" ? result.id : null,
        }),
      );
    const content = [{ type: "text", text: JSON.stringify(result) }];
    return reply(
      id,
      isRecord(result)
        ? { content, structuredContent: result, isError: false }
        : { content, isError: false },
    );
  } catch (error) {
    // 認証・認可の失敗は HTTP 状態でも伝える。実行中の失敗はツールの結果として返す。
    if (error instanceof ToolError && (error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN"))
      return rpcError(id, -32001, error.message, error.code === "UNAUTHORIZED" ? 401 : 403);
    // ToolError の文言は利用者向け。それ以外（D1 の失敗など）は内部の文言を含みうるため、
    // 下書きを扱える呼び出し元にだけそのまま返し、匿名や読み取りだけの呼び出し元には一般的な文言にする。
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
      return reply(id, { tools: serverTools() });
    case "tools/call":
      return callTool(event, id, isRecord(params) ? params : {});
    default:
      return rpcError(id, -32601, "Method not found");
  }
}
