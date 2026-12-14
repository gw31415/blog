/**
 * 保存・公開の入力を検証で断ったときの失敗。文言は利用者向けで、そのまま呼び出し元に返してよい。
 * これ以外の Error（D1・R2 の失敗や実装の不具合）は内部の文言を含みうるため、管理者以外に返さない。
 */
export class ValidationError extends Error {}

/** Shared content-size limits map to HTTP 413 without widening the MCP error disclosure. */
export class PayloadLimitError extends ValidationError {}

/** Only use for incoming JSON fields, not for decoding persisted rows. */
export function parseJsonInput(text: string, message: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new ValidationError(message);
    throw error;
  }
}
