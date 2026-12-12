import type { RequestHandler } from "@qwik.dev/router";
import { respondTo } from "~/server/mcp";

// ステートレスなStreamable HTTP。サーバー開始のストリームは持たないため、POST以外は受け付けない。
const methodNotAllowed: RequestHandler = (event) => {
  throw event.error(405, "MCPエンドポイントはPOSTのみ対応しています");
};
export const onGet = methodNotAllowed;
export const onDelete = methodNotAllowed;

export const onPost: RequestHandler = async (event) => {
  event.headers.set("Cache-Control", "private, no-store");
  const origin = event.request.headers.get("Origin");
  if (origin && origin !== event.url.origin) throw event.error(403, "送信元が不正です");
  const text = await event.request.text();
  if (text.length > 560_000) throw event.error(400, "入力が長すぎます");
  const { status, body } = await respondTo(event, text);
  return body === undefined ? event.send(status, "") : event.json(status, body);
};
