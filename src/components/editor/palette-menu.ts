import { closeHistory } from "@tiptap/pm/history";
import { EDITOR_PALETTE_OPEN } from "./editor-events";
import {
  type PaletteCommand,
  canFormatDuringUpload,
  searchCommands,
  structuralFormatReason,
  reason,
} from "./palette-catalog";
import type { PaletteSession } from "./palette-session";

export function createPaletteMenu(
  palette: PaletteSession,
  run: (id: string, query?: string) => void,
  uploadStatus: HTMLSpanElement,
) {
  const { editor, editingViewport, dialogHost, close } = palette;
  const open = (
    range?: { from: number; to: number },
    direct?: string,
    initial: Record<string, string> = {},
  ): boolean => {
    if (palette.uploading && (range || !direct || !canFormatDuringUpload(direct))) {
      uploadStatus.textContent = "画像を処理中です。完了後にもう一度お試しください";
      return false;
    }
    palette.slash = range ?? null;
    palette.saved = editor.state.selection;
    close();
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    if (direct) {
      run(direct);
      for (const [name, value] of Object.entries(initial)) {
        const input = palette.dialog?.querySelector(`[name="${name}"]`);
        if (input instanceof HTMLInputElement) {
          if (input.type === "checkbox") input.checked = value === "true";
          else input.value = value;
        } else if (input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement) {
          input.value = value;
        }
        input?.dispatchEvent(new Event("input"));
      }
      return true;
    }
    const panel = document.createElement("div");
    palette.suggestions = panel;
    panel.className = "document-command-suggestions";
    panel.setAttribute("aria-label", "本文コマンド");
    const list = document.createElement("div");
    list.id = "document-command-options";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "本文コマンド");
    const input = range ? null : document.createElement("input");
    if (input) {
      input.setAttribute("aria-label", "コマンド検索");
      input.placeholder = "コマンドを検索";
      panel.appendChild(input);
    }
    panel.appendChild(list);
    dialogHost.appendChild(panel);
    let index = -1;
    let commands: PaletteCommand[] = [];
    let query = "";
    const position = () => {
      const rect = editor.view.coordsAtPos(palette.saved.from);
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = Math.min(
        top + (viewport?.height ?? window.innerHeight),
        dialogHost.querySelector(".editor-dock")?.getBoundingClientRect().top ?? window.innerHeight,
      );
      panel.style.left = `${Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, rect.left))}px`;
      const below = bottom - rect.bottom - 8;
      const above = rect.top - top - 8;
      const useBelow = below >= Math.min(panel.scrollHeight, 200) || below >= above;
      panel.style.maxHeight = `${Math.max(48, Math.min(224, useBelow ? below : above))}px`;
      panel.style.top = `${useBelow ? rect.bottom + 4 : Math.max(top + 4, rect.top - panel.offsetHeight - 4)}px`;
    };
    const choose = (command: PaletteCommand) => {
      if (structuralFormatReason(editor, command.id)) return;
      palette.releaseSuggestions?.();
      palette.releaseSuggestions = undefined;
      panel.remove();
      palette.suggestions = null;
      palette.choosingSlash = !!palette.slash;
      if (palette.slash) {
        editor.view.dispatch(
          closeHistory(editor.state.tr).delete(palette.slash.from, palette.slash.to),
        );
        palette.saved = editor.state.selection;
        palette.slash = null;
      }
      try {
        run(command.id, query);
      } finally {
        palette.choosingSlash = false;
      }
    };
    const render = (resetSelection = false) => {
      commands = searchCommands(query).filter((command) => !reason(editor, command));
      index = resetSelection
        ? commands.length === 1
          ? 0
          : -1
        : Math.min(index, commands.length - 1);
      list.replaceChildren();
      if (!commands.length) {
        const empty = document.createElement("p");
        empty.textContent = "候補なし";
        list.appendChild(empty);
      }
      commands.forEach((command, i) => {
        const button = document.createElement("button");
        button.type = "button";
        button.id = `document-command-option-${i}`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(i === index));
        const label = document.createElement("span");
        label.className = "document-command-label";
        label.textContent = command.label;
        const name = document.createElement("span");
        name.className = "document-command-name";
        name.textContent = `/${command.id}`;
        button.appendChild(label);
        button.appendChild(name);
        button.addEventListener("pointerdown", (event) => event.preventDefault());
        button.addEventListener("click", () => choose(command));
        list.appendChild(button);
      });
      const owner = input ?? editor.view.dom;
      owner.setAttribute("aria-controls", list.id);
      if (index >= 0)
        owner.setAttribute("aria-activedescendant", `document-command-option-${index}`);
      else owner.removeAttribute("aria-activedescendant");
      position();
    };
    const update = () => {
      if (!range) return;
      const selection = editor.state.selection;
      if (!selection.empty || selection.from < range.from + 1) {
        close();
        return;
      }
      const text = editor.state.doc.textBetween(range.from, selection.from, "\n");
      if (!text.startsWith("/") || /\s/.test(text)) {
        close();
        return;
      }
      palette.saved = selection;
      palette.slash = { from: range.from, to: selection.from };
      const nextQuery = text.slice(1);
      const changed = query !== nextQuery;
      query = nextQuery;
      render(changed);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || editor.view.composing) return;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const control = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const next =
        (plain && event.key === "ArrowDown") || (control && event.key.toLowerCase() === "n");
      const previous =
        (plain && event.key === "ArrowUp") || (control && event.key.toLowerCase() === "p");
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        editor.view.focus();
        return;
      }
      if (
        (plain && (event.key === "Enter" || event.key === "Tab")) ||
        (event.key === "Tab" && event.shiftKey)
      ) {
        if (index < 0 || event.shiftKey) {
          close();
          if (input) editor.view.focus();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(commands[index]);
        return;
      }
      if (!next && !previous) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!commands.length) return;
      index =
        index < 0
          ? next
            ? 0
            : commands.length - 1
          : (index + (next ? 1 : -1) + commands.length) % commands.length;
      render();
      list.children[index]?.scrollIntoView({ block: "nearest" });
    };
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !panel.contains(event.target)) close();
    };
    const keyTarget = input ?? editor.view.dom;
    keyTarget.addEventListener("keydown", keydown, true);
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    editor.on("transaction", update);
    palette.releaseSuggestions = () => {
      keyTarget.removeEventListener("keydown", keydown, true);
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      editor.off("transaction", update);
      const owner = input ?? editor.view.dom;
      owner.removeAttribute("aria-controls");
      owner.removeAttribute("aria-activedescendant");
    };
    if (input) {
      input.addEventListener("input", () => {
        query = input.value;
        render(true);
      });
      render(true);
      input.focus();
    } else update();
    return true;
  };
  return open;
}
