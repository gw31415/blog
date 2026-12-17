import { Extension, type Editor } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { ancestor, figureBoundaryReason } from "./palette-catalog";
import { createPaletteRunner } from "./palette-commands";
import { attachPaletteImages } from "./palette-images";
import { createPaletteMenu } from "./palette-menu";
import { PaletteSession } from "./palette-session";
import { createPaletteToolbar } from "./palette-toolbar";

export { COMMANDS, searchCommands, type PaletteCommand } from "./palette-catalog";

const restoredRange = (value: unknown) => {
  if (
    !value ||
    typeof value !== "object" ||
    !("from" in value) ||
    !("to" in value) ||
    typeof value.from !== "number" ||
    typeof value.to !== "number"
  )
    return undefined;
  return { from: value.from, to: value.to };
};

export function createCommandPalette(editor: Editor, postId?: string) {
  const palette = new PaletteSession(editor);
  const { close } = palette;
  const toolbar = createPaletteToolbar(palette);
  const images = attachPaletteImages(palette, toolbar.updateToolbar, postId);
  const run = createPaletteRunner(palette, images.chooseImage);
  const open = createPaletteMenu(palette, run, images.uploadStatus);
  const detachToolbar = toolbar.attach(open);
  return {
    open,
    close,
    isUploading: () => palette.uploading,
    invalidateImagePicker() {
      palette.editGeneration++;
    },
    destroy() {
      detachToolbar();
      close();
      images.destroy();
    },
    documentForSave() {
      return palette.slash && palette.dialog
        ? editor.state.tr.delete(palette.slash.from, palette.slash.to).doc.toJSON()
        : editor.getJSON();
    },
    getState() {
      if (!palette.dialog) return null;
      const values: Record<string, string> = {};
      palette.dialog
        .querySelectorAll("input[name],textarea[name],select[name]")
        .forEach((element) => {
          if (!(
            element instanceof HTMLInputElement ||
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLSelectElement
          ))
            return;
          const input = element;
          if (input.type !== "file")
            values[input.name] =
              input instanceof HTMLInputElement && input.type === "checkbox"
                ? String(input.checked)
                : input.value;
        });
      return {
        command: palette.currentCommand,
        values,
        slash: palette.slash,
        selection: { from: palette.saved.from, to: palette.saved.to },
      };
    },
    resume(state: unknown) {
      if (!state || typeof state !== "object") return;
      const selection = "selection" in state ? state.selection : undefined;
      const savedSlash = "slash" in state ? state.slash : undefined;

      const restored = restoredRange(selection);
      if (restored) editor.commands.setTextSelection(restored);
      const values: Record<string, string> = {};
      if ("values" in state && state.values && typeof state.values === "object") {
        for (const [key, value] of Object.entries(state.values))
          if (typeof value === "string") values[key] = value;
      }
      if ("command" in state && typeof state.command === "string")
        open(restoredRange(savedSlash), state.command, values);
    },
  };
}

export function paletteExtension(
  getPalette: () => ReturnType<typeof createCommandPalette> | undefined,
) {
  return Extension.create({
    name: "documentPalette",
    priority: 2000,
    addKeyboardShortcuts() {
      const editor = this.editor;
      return {
        ...Object.fromEntries(
          [0, 2, 3, 4, 5, 6, "c"].map((key) => [
            `Mod-Alt-${key}`,
            () => !!figureBoundaryReason(editor),
          ]),
        ),
        ...Object.fromEntries(
          ["b", 7, 8, 9].map((key) => [`Mod-Shift-${key}`, () => !!figureBoundaryReason(editor)]),
        ),
        "Mod-/": () => getPalette()?.open() ?? false,
        "Mod-k": () => {
          if (editor.isActive("codeBlock")) return true;
          return getPalette()?.open(undefined, "link") ?? false;
        },
        "Mod-Enter": () => getPalette()?.open(undefined, "exit-block") ?? false,
        Tab: () =>
          editor.isActive("codeBlock") &&
          editor.commands.insertContent({ type: "text", text: "  " }),
        "Mod-b": () => editor.isActive("codeBlock"),
        "Mod-i": () => editor.isActive("codeBlock"),
        "Mod-e": () => editor.isActive("codeBlock"),
        "Alt-Enter": () =>
          editor.isActive("paragraph") &&
          !editor.isActive("table") &&
          editor.commands.insertContent({ type: "softBreak" }),
        Enter: () => {
          if (editor.view.composing || editor.isActive("codeBlock")) return false;
          if (editor.isActive("table"))
            return editor.commands.unsetCode() && editor.commands.setHardBreak();
          const { $from } = editor.state.selection;
          if ($from.parent.type.name !== "paragraph") return false;
          const raw = $from.parent.textContent;
          if (
            ancestor(editor, ["figure"]) &&
            /^(?:---|```[^\s`~]*|\$\$|:::\{(?:note|warning|dropdown|figure)\}(?: .*)?)$/.test(raw)
          )
            return !editor.state.selection.empty || editor.commands.setHardBreak();
          const range = { from: $from.start(), to: $from.end() };
          if (/(?:\\| {2})$/.test(raw))
            return editor
              .chain()
              .deleteRange({ from: range.to - (raw.endsWith("  ") ? 2 : 1), to: range.to })
              .unsetCode()
              .setHardBreak()
              .run();
          if (raw === "---") return editor.chain().deleteRange(range).setHorizontalRule().run();
          const code = /^```([^\s`~]*)$/.exec(raw);
          if (code?.[1] === "mermaid") return getPalette()?.open(range, "mermaid") ?? false;
          if (code)
            return editor
              .chain()
              .deleteRange(range)
              .setCodeBlock(code[1] ? { language: code[1] } : undefined)
              .run();
          if (raw === "$$") return getPalette()?.open(range, "math-block") ?? false;
          const directive = /^:::\{(note|warning|dropdown|figure)\}(?: (.*))?$/.exec(raw);
          if (directive) {
            const command = directive[1],
              arg = directive[2] ?? "";
            if (command === "note" || command === "warning")
              return editor
                .chain()
                .deleteRange(range)
                .wrapIn("callout", { kind: command, title: arg || null })
                .run();
            if (command === "dropdown" && arg)
              return editor.chain().deleteRange(range).wrapIn("details", { title: arg }).run();
            return (
              getPalette()?.open(range, command, {
                [command === "figure" ? "src" : "title"]: arg,
              }) ?? false
            );
          }
          return false;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            handlePaste: (view, event) => {
              const text = event.clipboardData?.getData("text/plain");
              if (text === undefined) return false;
              event.preventDefault();
              if (this.editor.isActive("codeBlock")) {
                view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, "\n")));
                return true;
              }
              if (this.editor.isActive("table") || this.editor.isActive("heading")) {
                const content = text
                  .replace(/\r\n?/g, "\n")
                  .split("\n")
                  .flatMap((line, i) => [
                    ...(i ? [{ type: "hardBreak" }] : []),
                    ...(line ? [{ type: "text", text: line }] : []),
                  ]);
                this.editor.commands.insertContent(content);
                return true;
              }
              const paragraphs = text
                .split(/\r?\n/)
                .map((line) =>
                  view.state.schema.nodes.paragraph.create(
                    null,
                    line ? view.state.schema.text(line) : undefined,
                  ),
                );
              if (paragraphs.length === 1) view.dispatch(view.state.tr.insertText(text));
              else this.editor.commands.insertContent(paragraphs.map((p) => p.toJSON()));
              return true;
            },
            handleTextInput: (view, from, to, text) => {
              if (
                text !== "/" ||
                getPalette()?.isUploading() ||
                view.composing ||
                view.state.selection.$from.parent.type.name !== "paragraph"
              )
                return false;
              const before = view.state.selection.$from.parent.textBetween(
                0,
                view.state.selection.$from.parentOffset,
              );
              if (
                before &&
                !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]$/u.test(
                  before,
                )
              )
                return false;
              view.dispatch(view.state.tr.insertText(text, from, to));
              queueMicrotask(() => getPalette()?.open({ from, to: from + 1 }));
              return true;
            },
          },
        }),
      ];
    },
  });
}
