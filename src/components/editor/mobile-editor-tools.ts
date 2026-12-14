export const MOBILE_FORMAT_TOOLS = [
  { command: "paragraph", label: "本文" },
  { command: "heading-2", label: "見出し H2" },
  { command: "heading-3", label: "見出し H3" },
  { command: "heading-4", label: "見出し H4" },
  { command: "bullet-list", label: "箇条書き" },
  { command: "ordered-list", label: "番号付きリスト" },
  { command: "italic", label: "斜体" },
  { command: "blockquote", label: "引用" },
] as const;

export const MOBILE_INSERT_TOOLS = [
  { command: "figure", label: "図" },
  { command: "code-block", label: "コード" },
  { command: "divider", label: "区切り線" },
] as const;

export const TOOLBAR_COMMANDS = new Set<string>([
  "table",
  "upload-image",
  "link",
  "bold",
  ...MOBILE_FORMAT_TOOLS.map(({ command }) => command),
  ...MOBILE_INSERT_TOOLS.map(({ command }) => command),
]);

export const BODY_TOOL_CONTEXT_REASON = "本文に戻ると使えます";

export const BODY_TOOL_COMPOSITION_REASON = "変換を確定してから使えます";

const ORDINARY_BODY_INPUTS = new Set([
  "insertText",
  "insertParagraph",
  "insertLineBreak",
  "deleteContentBackward",
  "deleteContentForward",
]);

export function resumedOrdinaryBodyInput(
  event: Pick<InputEvent, "inputType" | "isComposing" | "isTrusted">,
  editorComposing: boolean,
): boolean {
  // WebKit's composition commit sends beforeinput too; unknown types cannot prove a new edit.
  return (
    event.isTrusted &&
    !event.isComposing &&
    !editorComposing &&
    ORDINARY_BODY_INPUTS.has(event.inputType)
  );
}
