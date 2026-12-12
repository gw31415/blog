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
  // ブラウザーは Sec-Fetch-Site を必ず付ける。別のサイト（同じ登録ドメインの別ホストも含む）からの
  // 要求は、Origin を伏せる経路でも /auth/login の Cookie で動かせないように弾く。サーバー間の
  // クライアントはこのヘッダーを送らない。
  const site = event.request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none")
    throw event.error(403, "送信元が不正です");
  // 申告された長さが上限を超えるなら本文を読まずに断る。申告のない要求は読んだ後の長さで確かめる。
  if (Number(event.request.headers.get("Content-Length")) > 560_000)
    throw event.error(400, "入力が長すぎます");
  const text = await event.request.text();
  if (text.length > 560_000) throw event.error(400, "入力が長すぎます");
  const { status, body } = await respondTo(event, text);
  return body === undefined ? event.send(status, "") : event.json(status, body);
};
