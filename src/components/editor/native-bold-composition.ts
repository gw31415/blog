import type { Node } from "@tiptap/pm/model";
import { type EditorState, Plugin, TextSelection } from "@tiptap/pm/state";

type BoldIntent = {
  doc: Node;
  from: number;
  on: boolean;
  nativeCommit?: string;
  composition?: number;
};

export function compositionBoldIntent(state: EditorState): BoldIntent | undefined {
  const { selection, storedMarks, schema, doc } = state;
  const mark = schema.marks.b;
  if (
    !mark ||
    !(selection instanceof TextSelection) ||
    !selection.empty ||
    !selection.$from.parent.type.allowsMarkType(mark)
  )
    return;

  const inherited = !!mark.isInSet(selection.$from.marks());
  const on = storedMarks ? !!mark.isInSet(storedMarks) : inherited;
  if (on || inherited) return { doc, from: selection.from, on };
}

export function reconcileCommittedBold(state: EditorState, intent: BoldIntent, text: string) {
  const mark = state.schema.marks.b;
  const { doc, selection } = state;
  const { from, on, composition } = intent;
  const to = from + text.length;

  if (
    !mark ||
    !text ||
    composition === undefined ||
    !(selection instanceof TextSelection) ||
    !selection.empty ||
    selection.from !== to ||
    doc.content.size !== intent.doc.content.size + text.length ||
    doc.textBetween(from, to) !== text
  )
    return null;

  const start = doc.resolve(from);
  if (
    !start.sameParent(selection.$from) ||
    !start.parent.type.allowsMarkType(mark) ||
    !doc.cut(0, from).eq(intent.doc.cut(0, from)) ||
    !doc.cut(to).eq(intent.doc.cut(from))
  )
    return null;

  const tr = state.tr;
  if (on) tr.addMark(from, to, mark.create());
  else tr.removeMark(from, to, mark);
  if (!tr.docChanged) return null;

  // Use the composition's history group so one Undo removes the text and its mark.
  if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
  return tr.setMeta("composition", composition);
}

export function nativeBoldComposition() {
  let pending: BoldIntent | undefined;
  const clear = () => {
    pending = undefined;
    return false;
  };

  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionstart(view, event) {
          pending = event.isTrusted ? compositionBoldIntent(view.state) : undefined;
          return false;
        },
        beforeinput(_view, event) {
          if (
            pending &&
            event instanceof InputEvent &&
            event.isTrusted &&
            event.inputType === "insertFromComposition"
          )
            pending.nativeCommit = event.data ?? undefined;
          return false;
        },
        blur: clear,
        pointerdown: clear,
      },
    },
    filterTransaction(transaction) {
      if (!pending || !transaction.docChanged) return true;
      const composition = transaction.getMeta("composition");
      if (
        typeof composition !== "number" ||
        (pending.composition !== undefined && pending.composition !== composition)
      )
        clear();
      else pending.composition = composition;
      return true;
    },
    view(view) {
      const finish = (event: CompositionEvent) => {
        const intent = pending;
        const text = event.data;
        if (!intent || !event.isTrusted || !text || text !== intent.nativeCommit) {
          clear();
          return;
        }
        const reconcile = () => {
          if (pending !== intent || view.isDestroyed || view.composing || !view.hasFocus())
            return false;
          const tr = reconcileCommittedBold(view.state, intent, text);
          if (!tr) return false;
          clear();
          view.dispatch(tr);
          return true;
        };

        // Registered after ProseMirror's native end handler. Most commits are already
        // in its model; if its observer queued a flush, give it one microtask, not a frame.
        if (!reconcile()) {
          queueMicrotask(() => {
            if (pending !== intent) return;
            reconcile();
            if (pending === intent) clear();
          });
        }
      };
      view.dom.addEventListener("compositionend", finish);
      return {
        destroy() {
          clear();
          view.dom.removeEventListener("compositionend", finish);
        },
      };
    },
  });
}
