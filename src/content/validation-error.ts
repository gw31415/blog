/**
 * 保存・公開の入力を検証で断ったときの失敗。文言は利用者向けで、そのまま呼び出し元に返してよい。
 * これ以外の Error（D1・R2 の失敗や実装の不具合）は内部の文言を含みうるため、管理者以外に返さない。
 */
export class ValidationError extends Error {}
