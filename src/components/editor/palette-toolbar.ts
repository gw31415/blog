import { EDITOR_BODY_COMPOSITION_IDLE, EDITOR_BODY_TOOL_STATUS } from "./editor-events";
import { BODY_TOOL_COMPOSITION_REASON, resumedOrdinaryBodyInput } from "./mobile-editor-tools";
import { formatCommands } from "./inline-format-contract";
import {
  type PaletteCommand,
  reason,
  toolbarCommand,
  canFormatDuringUpload,
} from "./palette-catalog";
import type { createPaletteMenu } from "./palette-menu";
import type { PaletteSession } from "./palette-session";

export function createPaletteToolbar(palette: PaletteSession) {
  const { editor, editingViewport } = palette;
  // These change text marks, not the insertion parent's schema or structure.
  const bodyToolBlock = () =>
    editingViewport?.querySelector(".editor-dock")?.getAttribute("data-body-tool-block");
  const toolbarUnavailable = (command: PaletteCommand) =>
    (editor.view.composing ? BODY_TOOL_COMPOSITION_REASON : "") ||
    bodyToolBlock() ||
    reason(editor, command) ||
    (palette.uploading && !canFormatDuringUpload(command.id)
      ? "画像を処理中です。完了後に使えます"
      : "");
  const updateToolbar = () => {
    const controls = editingViewport?.querySelectorAll<HTMLButtonElement>(
      ".editor-dock [data-toolbar-insert]",
    );
    if (!controls?.length) return;
    const { selection, storedMarks, doc, schema } = editor.state;
    const mark = schema.marks[formatCommands.bold];
    let marked = false;
    let unmarked = false;
    if (selection.empty) {
      marked = !!mark?.isInSet(storedMarks ?? selection.$from.marks());
    } else if (mark) {
      doc.nodesBetween(selection.from, selection.to, (node) => {
        if (!node.isText) return;
        if (mark.isInSet(node.marks)) marked = true;
        else unmarked = true;
      });
    }
    for (const control of controls) {
      const command = toolbarCommand(control);
      if (!command) continue;
      const unavailable = toolbarUnavailable(command);
      control.setAttribute("aria-disabled", String(!!unavailable));
      if (unavailable) control.setAttribute("aria-description", unavailable);
      else control.removeAttribute("aria-description");
      const visibleReason = control.querySelector<HTMLElement>("[data-toolbar-reason]");
      if (visibleReason && visibleReason.textContent !== unavailable) {
        visibleReason.textContent = unavailable;
        visibleReason.hidden = true;
      }
      if (command.id === "bold")
        control.setAttribute("aria-pressed", marked && unmarked ? "mixed" : String(marked));
    }
  };
  const attach = (open: ReturnType<typeof createPaletteMenu>) => {
    const toolbarInsert = (event: Event) => {
      if (!editor.isEditable || !(event.target instanceof Element)) return;
      const control = event.target.closest<HTMLButtonElement>(".editor-dock [data-toolbar-insert]");
      const command = toolbarCommand(control);
      if (!command) return;
      updateToolbar();
      if (toolbarUnavailable(command)) return;
      // Open the file picker within the native click, before any lazy or asynchronous hop.
      open(undefined, command.id);
    };
    const ordinaryBodyInput = (event: Event) => {
      if (
        bodyToolBlock() === BODY_TOOL_COMPOSITION_REASON &&
        event.target === editor.view.dom &&
        event instanceof InputEvent &&
        resumedOrdinaryBodyInput(event, editor.view.composing)
      ) {
        editingViewport?.dispatchEvent(new Event(EDITOR_BODY_COMPOSITION_IDLE));
      }
    };
    // The edit host's ProseMirror listener runs first and may clear its composition
    // without an OS compositionend. Recover the dock only when normal input really returns.
    editor.view.dom.addEventListener("beforeinput", ordinaryBodyInput);
    editingViewport?.addEventListener("click", toolbarInsert);
    editingViewport?.addEventListener(EDITOR_BODY_TOOL_STATUS, updateToolbar);
    editor.on("transaction", updateToolbar);
    updateToolbar();
    return () => {
      editor.view.dom.removeEventListener("beforeinput", ordinaryBodyInput);
      editingViewport?.removeEventListener("click", toolbarInsert);
      editingViewport?.removeEventListener(EDITOR_BODY_TOOL_STATUS, updateToolbar);
      editor.off("transaction", updateToolbar);
    };
  };
  return { attach, updateToolbar };
}
