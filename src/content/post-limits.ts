/**
 * 記事の保存入力の長さの上限（JavaScript の文字列長）。ブラウザーの保存経路（parsePostInput）と
 * WebMCP・MCP の catalog が同じ値を使う。1件の記事を mcp_audit の1行（約1.8MB）に収めるための上限
 * （docs/tiptap-document-spec-v1.md 第2章）。
 */
export const POST_LIMITS = {
  title: 200,
  subtitle: 5000,
  description: 5000,
  tag: 100,
  tags: 1000,
  body: 500_000,
  /** title・subtitle・description・tags・body をまとめた JSON の長さ。 */
  total: 550_000,
} as const;
