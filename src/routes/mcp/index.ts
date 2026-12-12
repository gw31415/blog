import type { RequestHandler } from "@qwik.dev/router";
import { accessToken } from "~/server/access";
import { identifyCaller, isDevManager, unverifiedCredential } from "~/server/mcp-auth";
import { respondTo } from "~/server/mcp";
import { ANONYMOUS_BODY_BYTES, MAX_BODY_BYTES, readBody } from "~/server/request-body";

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
  // 要求は、Origin を伏せる経路でも /auth/login の Cookie で動かせないように弾く。
  const site = event.request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") throw event.error(403, "送信元が不正です");
  // Cookie の資格情報はブラウザーが自動で送るため、同一生成元から送られたことを Origin で確かめる。
  // ヘッダーの資格情報（Access の Service Auth）はページから付けられないので、Origin を持たないクライアントも受け付ける。
  if (accessToken(event.request)?.source === "cookie" && origin !== event.url.origin)
    throw event.error(403, "送信元が不正です");
  // フォームで送れる種類の本文を JSON として扱わない。
  const type = event.request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json")
    throw event.error(415, "Content-Type は application/json にしてください");
  // ヘッダーで送った資格情報を検証できなければ、本文を読む前に 401 で断る（大きな本文でも 413 より先）。
  // 検証できない Cookie は匿名として扱う。
  const caller = accessToken(event.request) ? await identifyCaller(event) : null;
  const rejected = unverifiedCredential(event.request, caller);
  if (rejected)
    return event.json(401, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: rejected.message },
    });
  // 大きな本文は、署名を検証できた呼び出し元（dev では管理者 Cookie）にだけ許す（ヘッダーや Cookie があるだけでは広げない）。
  const verified = !!caller || isDevManager(event);
  const text = await readBody(event.request, verified ? MAX_BODY_BYTES : ANONYMOUS_BODY_BYTES);
  if (text === null) throw event.error(413, "入力が長すぎます");
  const { status, body } = await respondTo(event, text);
  return body === undefined ? event.send(status, "") : event.json(status, body);
};
