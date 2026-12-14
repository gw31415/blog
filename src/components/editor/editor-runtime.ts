import { highlightCode as highlightSource } from "./editor-syntax-highlighting";
import { createInvisibleCharacterMarkers } from "./invisible-character-markers";
import { finalizeWorkingDocument, normalizeDocument } from "../../content/document";
import { DocumentTypingRules } from "./typing-rules";
import { createCommandPalette, paletteExtension } from "./command-palette";
import { Editor, Extension, findChildren } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { replaceCodeLanguage } from "./code-language";
import { createEditorExtensions } from "./editor-extensions";
import type {
  EditorCommand,
  EditorHandle,
  InsertValidatedImage,
  MountArticleEditorOptions,
} from "./editor-controller";
import { serializeArticleMarkdown } from "./markdown";
import { createTableControlsPlugin } from "./table-controls";

interface MathEditRequest {
  kind: "inline" | "block";
  latex: string;
  position: number;
}

type HighlightCode = typeof import("./editor-syntax-highlighting").highlightCode;

function createSyntaxHighlighting(highlightCode: HighlightCode): Extension {
  const decorations = (doc: Parameters<typeof DecorationSet.create>[0]) => {
    const ranges: Decoration[] = [];
    for (const block of findChildren(doc, (node) => node.type.name === "codeBlock")) {
      let from = block.pos + 1;
      const language = String(block.node.attrs.language ?? "");
      for (const span of highlightCode(language, block.node.textContent)) {
        const to = from + span.text.length;
        if (span.classes.length > 0) {
          ranges.push(Decoration.inline(from, to, { class: span.classes.join(" ") }));
        }
        from = to;
      }
    }
    return DecorationSet.create(doc, ranges);
  };

  return Extension.create({
    name: "articleSyntaxHighlighting",
    addProseMirrorPlugins() {
      const key = new PluginKey<DecorationSet>("articleSyntaxHighlighting");

      return [
        new Plugin({
          key,
          state: {
            init: (_, state) => decorations(state.doc),
            apply: (transaction, current) =>
              transaction.docChanged
                ? decorations(transaction.doc)
                : current.map(transaction.mapping, transaction.doc),
          },
          props: { decorations: (state) => key.getState(state) ?? null },
        }),
      ];
    },
  });
}

export function requestMathEditWhenEditable(
  editable: boolean,
  request: MathEditRequest,
  onMathEdit: (request: MathEditRequest) => void,
): void {
  if (editable) onMathEdit(request);
}

export function insertValidatedImage(
  editor: Editor,
  ...[image, validate]: Parameters<InsertValidatedImage>
) {
  // Tiptap dispatches on run() even when a command returns false.
  let approved = false;
  const chain = editor.chain().command(({ commands, tr }) => {
    if (
      !commands.setImage({ src: image.src, alt: image.alt, title: image.caption }) ||
      !tr.docChanged ||
      tr.doc.eq(tr.before)
    )
      return false;
    approved = validate(finalizeWorkingDocument(tr.doc.toJSON()));
    return approved;
  });
  if (!approved || !chain.run()) return false;
  editor.commands.focus();
  return true;
}

function runCommand(editor: Editor, command: EditorCommand): boolean {
  if (command.type === "setCodeLanguage") {
    const node = editor.state.doc.nodeAt(command.position);
    if (!node || node.type.name !== "codeBlock") return false;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(command.position, node.type, {
        ...node.attrs,
        language: replaceCodeLanguage(String(node.attrs.language ?? ""), command.language),
      }),
    );
    return true;
  }

  if (command.type === "updateMath") {
    const node = editor.state.doc.nodeAt(command.position);
    const expectedType = command.kind === "inline" ? "inlineMath" : "blockMath";
    if (!node || node.type.name !== expectedType) return false;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(command.position, node.type, {
        ...node.attrs,
        latex: command.latex,
      }),
    );
    return true;
  }

  // A no-op must not steal focus or reopen the software keyboard.
  if (command.type === "undo" && !editor.can().undo()) return false;
  if (command.type === "redo" && !editor.can().redo()) return false;
  const chain = editor.chain().focus(undefined, {
    scrollIntoView: command.type !== "undo" && command.type !== "redo",
  });
  switch (command.type) {
    case "undo":
      return chain.undo().run();
    case "redo":
      return chain.redo().run();
    case "paragraph":
      return chain.setParagraph().run();
    case "bold":
      return chain.toggleMark("b").run();
    case "italic":
      return chain.toggleMark("i").run();
    case "strike":
      return chain.toggleStrike().run();
    case "heading":
      return chain.toggleHeading({ level: command.level }).run();
    case "bulletList":
      return chain.toggleBulletList().run();
    case "orderedList":
      return chain.toggleOrderedList().run();
    case "taskList":
      return chain.toggleTaskList().run();
    case "blockquote":
      return chain.toggleBlockquote().run();
    case "codeBlock":
      return chain.toggleCodeBlock().run();
    case "horizontalRule":
      return chain.setHorizontalRule().run();
    case "table":
      return chain.insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run();
    case "inlineMath":
      return chain.insertContent({ type: "inlineMath", attrs: { latex: "x^2" } }).run();
    case "blockMath":
      return chain.insertContent({ type: "blockMath", attrs: { latex: "y = x + 1" } }).run();
    case "link":
      return chain.extendMarkRange("link").setLink({ href: command.href }).run();
    case "image":
      return chain.setImage({ src: command.src, alt: command.alt, title: command.caption }).run();
    case "callout":
      return chain
        .insertContent({
          type: "callout",
          attrs: { kind: "note", title: command.label || null },
          content: [{ type: "paragraph", content: [{ type: "text", text: "補足を書きます。" }] }],
        })
        .run();
    case "details":
      return chain
        .insertContent({
          type: "details",
          attrs: { title: command.summary },
          content: [
            {
              type: "paragraph",
              content: command.body ? [{ type: "text", text: command.body }] : [],
            },
          ],
        })
        .run();
  }
  return false;
}

export async function mountArticleEditor(
  options: MountArticleEditorOptions,
): Promise<EditorHandle> {
  let editor: Editor;
  let palette: ReturnType<typeof createCommandPalette> | undefined;
  let lastHistory: { undo: boolean; redo: boolean } | undefined;
  const updateHistory = (instance: Editor) => {
    if (!options.onHistoryChange) return;
    const commands = instance.can();
    const undo = commands.undo();
    const redo = commands.redo();
    if (lastHistory?.undo === undo && lastHistory.redo === redo) return;
    lastHistory = { undo, redo };
    options.onHistoryChange(lastHistory);
  };
  editor = new Editor({
    element: null,
    extensions: createEditorExtensions({
      additionalExtensions: [
        createSyntaxHighlighting(highlightSource),
        paletteExtension(() => palette),
        DocumentTypingRules,
        Extension.create({
          name: "articleTableControls",
          addProseMirrorPlugins: () => [createTableControlsPlugin()],
        }),
      ],
      mathHTML: new Map(
        [...options.element.querySelectorAll<HTMLElement>(".tiptap-mathematics-render")].map(
          (el) => [
            `${el.dataset.type}:${el.dataset.latex}`,
            el.querySelector(".block-math-inner")?.innerHTML ?? el.innerHTML,
          ],
        ),
      ),
      mermaidHTML: new Map(
        [...options.element.querySelectorAll<HTMLElement>(".mermaid-diagram")].map((element) => [
          element.dataset.mermaidSource ?? "",
          element.querySelector(".mermaid-preview")?.innerHTML ?? "",
        ]),
      ),
      onMermaidEdit: (position) => {
        if (!editor.isEditable) return;
        editor.commands.setNodeSelection(position);
        palette?.open(undefined, "edit-element");
      },
      onMathEdit: (request) => {
        if (!editor.isEditable) return;
        editor.commands.setNodeSelection(request.position);
        palette?.open(undefined, "edit-element");
      },
    }),
    content:
      options.workingState?.document == null
        ? options.content
        : normalizeDocument(options.workingState.document, { editing: true }),
    editable: false,
    injectCSS: false,
    onTransaction: ({ editor: instance, transaction }) => {
      if (transaction.docChanged) updateHistory(instance);
    },
    // setEditable also emits "update"; only real edits should wake autosave.
    onUpdate: ({ transaction }) => {
      if (transaction.docChanged) options.onUpdate();
    },
  });

  // Disclosure state belongs to the reader, not the article document. Preserve it
  // when the identical document replaces the static markup on the first mount.
  const detailsOpen = [...options.element.querySelectorAll("details")].map(
    (details) => details.open,
  );
  options.element.replaceChildren();
  editor.mount(options.element);
  options.element.querySelectorAll("details").forEach((details, index) => {
    details.open = detailsOpen[index] ?? false;
  });
  palette = createCommandPalette(editor, options.postId);
  const editCalloutLabel = (event: MouseEvent) => {
    if (!editor.isEditable || !(event.target instanceof Element)) return;
    const label = event.target.closest('[data-article-role="callout-label"]');
    const element = label?.closest('[data-article-node="callout"]');
    if (!element || !options.element.contains(element)) return;
    let position: number | undefined;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "callout" && editor.view.nodeDOM(pos) === element) position = pos;
    });
    if (position === undefined) return;
    event.preventDefault();
    editor.commands.setNodeSelection(position);
    palette?.open(undefined, "edit-element");
  };
  options.element.addEventListener("click", editCalloutLabel);
  let pending = options.workingState?.pending;
  let pendingObserver: MutationObserver | undefined;
  const resumePending = () => {
    if (!pending || !editor.isEditable) return;
    const viewport = options.element.closest("[data-virtual-keyboard-viewport]");
    if (!viewport) return;
    if (!viewport.querySelector(".editor-dock")) {
      pendingObserver ??= new MutationObserver(resumePending);
      pendingObserver.observe(viewport, { childList: true, subtree: true });
      return;
    }
    pendingObserver?.disconnect();
    pendingObserver = undefined;
    const state = pending;
    pending = undefined;
    palette?.resume(state);
  };
  const invisibleCharacters = createInvisibleCharacterMarkers(editor, options.element);
  options.element.dataset.editorReady = "";

  return {
    setEditable(editable) {
      if (editor.isEditable !== editable) palette?.invalidateImagePicker();
      editor.setEditable(editable, false);
      invisibleCharacters.update();
      options.element.dataset.editorMode = editable ? "edit" : "view";
      options.element
        .querySelectorAll<HTMLInputElement>('ul[data-type="taskList"] input[type="checkbox"]')
        .forEach((checkbox) => (checkbox.disabled = !editable));
      options.element
        .querySelectorAll<HTMLElement>('[data-article-role="details-title"]')
        .forEach((title) => (title.contentEditable = editable ? "plaintext-only" : "false"));
      options.element
        .querySelectorAll<HTMLElement>(
          '[data-article-role="mermaid-caption"], [data-article-role="table-title"]',
        )
        .forEach((field) => {
          field.contentEditable = editable ? "plaintext-only" : "false";
          field.hidden = !editable && !field.textContent?.trim();
        });
      if (editable) {
        updateHistory(editor);
        resumePending();
      } else {
        pendingObserver?.disconnect();
        pendingObserver = undefined;
      }
    },
    insertValidatedImage(image, validate) {
      return insertValidatedImage(editor, image, validate);
    },
    run(command) {
      if (editor.view.composing) return false;
      if (command.type === "palette") {
        palette?.open(undefined, command.command);
        return true;
      }
      const result = runCommand(editor, command);
      return result;
    },
    isBusy() {
      // 自動保存の判定用。getWorkingState と違い文書全体を書き出さない。
      return (palette?.isUploading() ?? false) || palette?.getState() != null;
    },
    isComposing() {
      return editor.view.composing;
    },
    getWorkingState() {
      return {
        document: editor.getJSON(),
        selection: { from: editor.state.selection.from, to: editor.state.selection.to },
        uploading: palette?.isUploading() ?? false,
        pending: palette?.getState() ?? null,
      };
    },
    replaceDocument(content) {
      const normalized = normalizeDocument(content);
      const next = editor.schema.nodeFromJSON(normalized);
      next.check();
      editor.view.dispatch(
        editor.state.tr.replaceWith(0, editor.state.doc.content.size, next.content),
      );
      return true;
    },
    getJSON() {
      return finalizeWorkingDocument(palette?.documentForSave() ?? editor.getJSON());
    },
    getMarkdown() {
      return serializeArticleMarkdown(editor.getJSON());
    },
    destroy() {
      options.element.removeEventListener("click", editCalloutLabel);
      pendingObserver?.disconnect();
      invisibleCharacters.destroy();
      palette?.destroy();
      editor.destroy();
      delete options.element.dataset.editorReady;
      delete options.element.dataset.editorMode;
    },
  };
}
