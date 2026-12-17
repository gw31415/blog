import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { TOOLBAR_COMMANDS } from "./mobile-editor-tools";

export interface PaletteCommand {
  id: string;
  label: string;
  aliases: string;
  group: string;
  hint: string;
  block?: boolean;
}
const entry = (
  id: string,
  label: string,
  aliases = "",
  block = false,
  group = "本文",
  hint = "",
): PaletteCommand => ({ id, label, aliases, block, group, hint });
export const COMMANDS: PaletteCommand[] = [
  entry("paragraph", "段落", "text 本文 p"),
  ...([2, 3, 4] as const).map((n) =>
    entry(
      `heading-${n}`,
      `見出し H${n}`,
      `h${n} 見出し${n}`,
      true,
      "本文",
      "#".repeat(n - 1) + " Space",
    ),
  ),
  entry("blockquote", "引用", "quote 引用文", true),
  entry("divider", "区切り線", "hr separator", true),
  entry("bullet-list", "箇条書き", "ul bullet リスト", true, "リスト"),
  entry("ordered-list", "番号付きリスト", "ol number 番号", true, "リスト"),
  entry("task-list", "タスクリスト", "todo checkbox チェック", true, "リスト"),
  ...[
    ["strong", "重要", "strong 重要性"],
    ["bold", "太字", "bold b"],
    ["italic", "イタリック", "italic i 斜体"],
    ["underline", "下線", "underline u"],
    ["em", "強調（傍点）", "emphasis 傍点"],
    ["mark", "ハイライト", "highlight マーカー"],
    ["sub", "下付き", "subscript"],
    ["sup", "上付き", "superscript"],
    ["strike", "打ち消し線", "strikethrough 削除線"],
    ["inline-code", "インラインコード", "code-inline コード文字"],
    ["link", "リンク", "url reference-link autolink"],
    ["hard-break", "強制改行", "br 改行 hardbreak"],
    ["soft-break", "ソフト改行", "softbreak ソース改行"],
    ["literal-text", "文字として挿入", "escape entity 記号"],
  ].map(([id, label, aliases]) => entry(id, label, aliases, false, "書式")),
  entry(
    "code-block",
    "コードブロック",
    "code fence コード 文字図 text-diagram",
    true,
    "コード・数式",
  ),
  entry("math-inline", "インライン数式", "inline-math 文中数式", false, "コード・数式"),
  entry("math-block", "ブロック数式", "display-math 数式ブロック", true, "コード・数式"),
  entry("mermaid", "Mermaid", "diagram フロー図", true, "コード・数式"),
  entry("note", "INFO・補足", "info note 補足", true, "補足・構造"),
  entry("warning", "WARN・警告", "warn warning 注意", true, "補足・構造"),
  entry("dropdown", "トグル", "details toggle 折り畳み", true, "補足・構造"),
  entry("image", "URLから画像", "img 画像 linked-image", false, "画像・表"),
  entry("upload-image", "画像をアップロード", "upload 画像選択", false, "画像・表"),
  entry("figure", "図", "caption キャプション", true, "画像・表"),
  entry("table", "表", "grid table テーブル", true, "画像・表"),
  ...[
    ["edit-element", "選択要素を編集", "edit-image edit-math edit-code"],
    ["unlink", "リンク解除", ""],
    ["clear-inline-formatting", "文字書式を解除", ""],
    ["unwrap", "コンテナを解除", ""],
    ["exit-block", "ブロックの外へ", ""],
    ["indent", "リストを深く", ""],
    ["outdent", "リストを浅く", ""],
    ["list-start", "開始番号", ""],
    ["list-spacing", "リストの間隔", "tight loose"],
    ["list-paragraph", "同じ項目に段落追加", ""],
    ["task-check", "タスクを完了", ""],
    ["task-uncheck", "タスクを未完了", ""],
    ["code-language", "コード言語", ""],
    ["figure-to-image", "図を画像と段落へ", ""],
    ["math-convert", "数式の配置を変換", ""],
    ["mermaid-to-code", "Mermaidを文字図へ", ""],
    ["table-row-before", "前にデータ行を追加", ""],
    ["table-row-after", "後にデータ行を追加", ""],
    ["table-column-before", "前に列を追加", ""],
    ["table-column-after", "後に列を追加", ""],
    ["table-delete-row", "行を削除", ""],
    ["table-delete-column", "列を削除", ""],
    ["table-align", "列の配置", ""],
    ["table-delete", "表を削除", ""],
    ["delete-element", "選択要素を削除", "Undoで戻せます"],
  ].map(([id, label, aliases]) => entry(id, label, aliases, false, "選択要素")),
];
export const toolbarCommand = (control: HTMLButtonElement | null) => {
  const id = control?.dataset.toolbarInsert;
  return id && TOOLBAR_COMMANDS.has(id) ? COMMANDS.find((command) => command.id === id) : undefined;
};
export const canFormatDuringUpload = (id: string) => id === "bold" || id === "italic";

export function searchCommands(query: string) {
  const q = query.toLowerCase().replace(/^\//, "");
  return COMMANDS.filter((c) => `${c.id} ${c.label} ${c.aliases}`.toLowerCase().includes(q));
}
export function ancestor(editor: Editor, names: string[]) {
  const { $from } = editor.state.selection;
  if (
    editor.state.selection instanceof NodeSelection &&
    names.includes(editor.state.selection.node.type.name)
  )
    return { node: editor.state.selection.node, pos: editor.state.selection.from };
  for (let d = $from.depth; d > 0; d--)
    if (names.includes($from.node(d).type.name))
      return { node: $from.node(d), pos: $from.before(d) };
  return null;
}
const structuralFormat = new Set([
  "paragraph",
  "blockquote",
  "bullet-list",
  "ordered-list",
  "task-list",
]);
export function figureBoundaryReason(editor: Editor): string {
  const { selection, doc } = editor.state;
  const { $from, $to, from, to } = selection;
  // A block conversion can lift out of a fixed-content parent even when can() succeeds.
  for (const endpoint of [$from, $to]) {
    for (let depth = endpoint.depth; depth > 0; depth--) {
      const type = endpoint.node(depth).type.name;
      if (type === "figure") return "図の説明は段落のまま編集してください";
    }
  }
  let crossesContainer = false;
  if (from < to)
    doc.nodesBetween(from, to, (node) => {
      if (node.type.name === "figure") crossesContainer = true;
      return !crossesContainer;
    });
  return crossesContainer ? "段落の種類を変える範囲から図を外してください" : "";
}
export function structuralFormatReason(editor: Editor, id: string): string {
  return id.startsWith("heading-") || structuralFormat.has(id) ? figureBoundaryReason(editor) : "";
}
export function reason(editor: Editor, c: PaletteCommand): string {
  const structural = structuralFormatReason(editor, c.id);
  if (structural) return structural;
  const source = editor.isActive("codeBlock");
  const cell = editor.isActive("table");
  if (
    source &&
    !["exit-block", "code-language", "mermaid-to-code", "edit-element", "delete-element"].includes(
      c.id,
    )
  )
    return "ソース内では本文の操作を実行できません";
  if (cell && c.block) return "表セル内にはこのブロックを挿入できません";
  if (c.id === "soft-break" && (cell || !editor.isActive("paragraph")))
    return "ソフト改行は通常段落内のみです";
  if (c.id === "table-delete-row" && editor.isActive("tableHeader"))
    return "先頭ヘッダー行は削除できません";
  if (c.id.startsWith("table-") && !cell) return "表のセルを選択してください";
  if (c.group === "選択要素") {
    const types =
      c.id.startsWith("list-") || ["indent", "outdent"].includes(c.id)
        ? ["listItem", "taskItem"]
        : c.id.startsWith("task-")
          ? ["taskItem"]
          : c.id === "figure-to-image"
            ? ["figure"]
            : c.id === "math-convert"
              ? ["inlineMath", "blockMath"]
              : ["code-language", "mermaid-to-code"].includes(c.id)
                ? ["codeBlock"]
                : c.id === "unwrap"
                  ? ["blockquote", "callout", "details"]
                  : null;
    if (types && !ancestor(editor, types)) return "対象の要素を選択してください";
    if (c.id === "unlink" && !editor.isActive("link")) return "リンクを選択してください";
  }
  return "";
}
