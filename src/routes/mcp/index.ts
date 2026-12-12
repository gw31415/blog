import type { RequestHandler } from "@qwik.dev/router";
import { accessToken } from "~/server/access";
import { identifyCaller } from "~/server/mcp-auth";
import { respondTo } from "~/server/mcp";

/** 本文の上限（バイト）。ツール入力の上限（catalog の validateInput）より少し大きい。 */
export const MAX_BODY_BYTES = 560_000;
/** 検証できる資格情報を持たない要求の上限。公開ツールの入力（検索語やカーソル）は小さいため、大きな本文を解析させない。 */
export const ANONYMOUS_BODY_BYTES = 16_384;

// ステートレスなStreamable HTTP。サーバー開始のストリームは持たないため、POST以外は受け付けない。
const methodNotAllowed: RequestHandler = (event) => {
  throw event.error(405, "MCPエンドポイントはPOSTのみ対応しています");
};
export const onGet = methodNotAllowed;
export const onDelete = methodNotAllowed;

/** 本文を上限まで読む。Content-Length で先に断り、宣言がなくても上限を超えた時点で読むのをやめる。超えたら null。 */
async function readBody(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (!Number.isFinite(declared) || declared > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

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
  // 大きな本文は、署名を検証できた呼び出し元にだけ許す（ヘッダーや Cookie があるだけでは広げない）。
  const caller = accessToken(event.request) ? await identifyCaller(event) : null;
  const text = await readBody(event.request, caller ? MAX_BODY_BYTES : ANONYMOUS_BODY_BYTES);
  if (text === null) throw event.error(413, "入力が長すぎます");
  const { status, body } = await respondTo(event, text);
  return body === undefined ? event.send(status, "") : event.json(status, body);
};
