import type { Editor, JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { normalizeDocument } from "../../content/document";
import { formatCommands } from "./inline-format-contract";

const restoredRange = (value: unknown, size: number) => {
  if (
    !value ||
    typeof value !== "object" ||
    !("from" in value) ||
    !("to" in value) ||
    typeof value.from !== "number" ||
    typeof value.to !== "number" ||
    !Number.isSafeInteger(value.from) ||
    !Number.isSafeInteger(value.to) ||
    value.from < 0 ||
    value.from > value.to ||
    value.to > size
  )
    return undefined;
  return { from: value.from, to: value.to };
};

// Validate both positions before changing the selection or starting a command.
export function restoredRanges(selection: unknown, slash: unknown, size: number) {
  const saved = restoredRange(selection, size);
  const trigger = restoredRange(slash, size);
  if ((selection != null && !saved) || (slash != null && !trigger)) return;
  return { selection: saved, slash: trigger };
}

export class PaletteSession {
  readonly editor: Editor;
  readonly dialogHost: Element;
  readonly editingViewport: Element | null;
  saved: Editor["state"]["selection"];
  dialog: HTMLDialogElement | null = null;
  currentCommand: string | undefined;
  choosingSlash = false;
  slash: { from: number; to: number } | null = null;
  suggestions: HTMLDivElement | null = null;
  releaseSuggestions: (() => void) | undefined;
  releasePopover: (() => void) | undefined;
  uploading = false;
  editGeneration = 0;

  constructor(editor: Editor) {
    this.editor = editor;
    this.saved = editor.state.selection;
    this.dialogHost = editor.view.dom.closest("[data-qstyle-boundary]") ?? document.body;
    this.editingViewport = editor.view.dom.closest("[data-virtual-keyboard-viewport]");
  }

  readonly close = () => {
    this.releaseSuggestions?.();
    this.releaseSuggestions = undefined;
    this.suggestions?.remove();
    this.suggestions = null;
    this.releasePopover?.();
    this.releasePopover = undefined;
    const dock = this.dialog?.closest(".editor-dock");
    dock?.classList.remove("editor-dock--source");
    if (this.dialog?.open) this.dialog.close();
    this.dialog?.remove();
    this.dialog = null;
  };
  private readonly restore = () => {
    if (this.editor.state.doc !== this.saved.$from.doc) return false;
    // Dispatching an identical selection still clears ProseMirror's pending typing marks.
    if (!this.editor.state.selection.eq(this.saved))
      this.editor.view.dispatch(this.editor.state.tr.setSelection(this.saved));
    return true;
  };
  readonly commit = (operation: () => boolean) => {
    const original = this.editor.state;
    try {
      if (!this.restore())
        throw new Error("本文が変わりました。入力を控えてからフォームを開き直してください");
      if (!this.choosingSlash) this.editor.view.dispatch(closeHistory(this.editor.state.tr));
      if (this.slash) this.editor.commands.deleteRange(this.slash);
      if (!operation()) throw new Error("この位置では実行できません");
      if (this.currentCommand === "table-row-before" || this.currentCommand === "table-row-after") {
        const tr = this.editor.state.tr;
        tr.doc.descendants((table, pos) => {
          if (table.type.name !== "table") return true;
          let offset = pos + 1;
          table.forEach((row, _, index) => {
            if (index > 0) {
              let cellPos = offset + 1;
              row.forEach((cell) => {
                if (cell.type.name === "tableHeader")
                  tr.setNodeMarkup(cellPos, this.editor.schema.nodes.tableCell, cell.attrs);
                cellPos += cell.nodeSize;
              });
            }
            offset += row.nodeSize;
          });
          return false;
        });
        if (tr.docChanged) this.editor.view.dispatch(tr);
      }
      if (
        [...Object.keys(formatCommands), "inline-code", "link"].includes(this.currentCommand ?? "")
      ) {
        const tr = this.editor.state.tr;
        tr.doc.descendants((node, pos) => {
          if (!node.isInline || node.isText) return;
          for (const mark of node.marks)
            if (
              node.type.name === "inlineMath" ||
              (node.type.name === "image" && mark.type.name !== "link") ||
              (node.type.name.endsWith("Break") && mark.type.name === "code")
            )
              tr.removeMark(pos, pos + node.nodeSize, mark);
        });
        if (tr.docChanged) this.editor.view.dispatch(tr);
      }
      normalizeDocument(this.editor.getJSON(), { editing: true });
      this.editor.view.dispatch(closeHistory(this.editor.state.tr));
      this.slash = null;
      this.close();
      this.editor.view.focus();
    } catch (error) {
      if (this.editor.state !== original) this.editor.view.updateState(original);
      const message = this.dialog?.querySelector("[role=alert]");
      if (message) message.textContent = error instanceof Error ? error.message : String(error);
    }
  };

  readonly insert = (node: JSONContent) => {
    if (!this.editor.schema.nodes[node.type!].isBlock)
      return this.editor.commands.insertContent(node);
    const { $from } = this.editor.state.selection;
    if ($from.depth === 0)
      return this.editor.commands.insertContentAt(this.editor.state.selection.to, node);
    const empty = $from.parent.type.name === "paragraph" && !$from.parent.content.size;
    return this.editor.commands.insertContentAt(
      empty ? { from: $from.before(), to: $from.after() } : $from.after(),
      node,
    );
  };
}
