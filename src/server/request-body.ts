/**
 * 署名を検証できた呼び出し元の本文の上限（バイト）。入力の実際の上限は catalog の validateInput
 * （JSON にした入力が 550,000 UTF-16 単位まで）で、ここはそれを超えない範囲で必ず受け取れる大きさにする。
 * 1単位は UTF-8 で最大3バイト、\uXXXX のエスケープ（Python の ensure_ascii など）では6バイトになるため、
 * 550,000 × 6 = 3,300,000 に JSON-RPC の外枠の余裕を足す。
 */
export const MAX_BODY_BYTES = 3_400_000;
/** 検証できる資格情報を持たない要求の上限。公開ツールの入力（検索語やカーソル）は小さいため、大きな本文を解析させない。 */
export const ANONYMOUS_BODY_BYTES = 16_384;

/** 本文を上限まで読む。Content-Length で先に断り、宣言がなくても上限を超えた時点で読むのをやめる。超えたら null。 */
export async function readBody(request: Request, limit: number): Promise<string | null> {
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
