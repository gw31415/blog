import { Extension, InputRule } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { parseArticleMarkdown } from "./markdown";
import { normalizeDocument } from "../../content/document";
export const DocumentTypingRules = Extension.create({
  name: "documentTypingRules",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            // Paragraph text sits in an inner <span class="ink">. When text replaces a
            // selection, Chrome may delete that span and put the new text beside it, so
            // ProseMirror reads the paragraph back as empty and the typed text is lost.
            // Apply the replacement as a transaction instead of letting the browser edit.
            beforeinput: (view, event) => {
              if (
                view.composing ||
                (event.inputType !== "insertText" && event.inputType !== "insertReplacementText")
              )
                return false;
              const text = event.data ?? event.dataTransfer?.getData("text/plain");
              if (!text || /[\r\n]/.test(text)) return false;
              // Read the range from the event: the DOM selection may have changed before
              // ProseMirror's own selection caught up with it.
              const target = event.getTargetRanges()[0];
              if (!target || target.collapsed) return false;
              let from: number;
              let to: number;
              try {
                from = view.posAtDOM(target.startContainer, target.startOffset);
                to = view.posAtDOM(target.endContainer, target.endOffset);
              } catch {
                return false;
              }
              if (from >= to) return false;
              const { doc } = view.state;
              // A range that starts or ends between blocks snaps into the nearest text.
              const range = TextSelection.between(doc.resolve(from), doc.resolve(to));
              if (range.empty) return false;
              event.preventDefault();
              view.dispatch(view.state.tr.setSelection(range).insertText(text).scrollIntoView());
              return true;
            },
          },
        },
      }),
    ];
  },
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![\\[])(\[!\[.*\]\(.*\)\]\(.*\)|!\[.*\]\(.*\)|\[[^\]]+\]\(.*\))$/,
        handler: ({ state, range, match }) => {
          if (this.editor.view.composing || state.selection.$from.parent.type.name === "codeBlock")
            return null;
          try {
            const parsed = normalizeDocument(parseArticleMarkdown(match[1]));
            const paragraph = parsed.content?.[0];
            if (
              parsed.content?.length !== 1 ||
              paragraph?.type !== "paragraph" ||
              !paragraph.content?.every(
                (n) => n.type === "image" || n.marks?.some((m) => m.type === "link"),
              )
            )
              return null;
            state.tr.replaceWith(
              range.from,
              range.to,
              paragraph.content.map((n) => state.schema.nodeFromJSON(n)),
            );
            return undefined;
          } catch {
            return null;
          }
        },
      }),
    ];
  },
});
