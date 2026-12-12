import type { RequestHandler } from "@qwik.dev/router";
import { canManagePosts, presentsCredentials } from "~/server/access";
import { ANONYMOUS_BODY_BYTES, MAX_BODY_BYTES, readBody } from "~/server/request-body";
import { executeServerTool } from "~/server/webmcp";
import { failure, ToolError } from "~/webmcp/catalog";

export const onPost: RequestHandler = async (event) => {
  event.headers.set("Cache-Control", "private, no-store");
  if (event.request.headers.get("Origin") !== event.url.origin)
    throw event.error(403, "送信元が不正です");
  // 大きな本文は、管理者と確かめられた呼び出し元（署名を検証できた Access のセッション、dev では管理者 Cookie）にだけ許す。
  // 入力の実際の上限は catalog の validateInput が決める。
  const manager = presentsCredentials(event) && (await canManagePosts(event));
  try {
    const text = await readBody(event.request, manager ? MAX_BODY_BYTES : ANONYMOUS_BODY_BYTES);
    if (text === null) {
      event.json(413, failure(new ToolError("INVALID_INPUT", "入力が長すぎます")));
      return;
    }
    const { name, input } = JSON.parse(text);
    event.json(200, { ok: true, data: await executeServerTool(event, String(name), input) });
  } catch (error) {
    // Framework authorization failures must retain their HTTP status.
    if (error && typeof error === "object" && "status" in error) throw error;
    // ToolError の文言は利用者向け。それ以外（D1 の失敗など）は内部の文言を含みうるため、管理者にだけ返す。
    if (!(error instanceof ToolError) && !manager) {
      console.error("WebMCP tool failed", error);
      event.json(400, failure(new ToolError("FAILED", "処理できませんでした")));
      return;
    }
    event.json(400, failure(error));
  }
};
