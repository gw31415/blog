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
        compositionend(view, event) {
          const intent = pending;
          if (
            !intent ||
            !(event instanceof CompositionEvent) ||
            !event.isTrusted ||
            !event.data ||
            event.data !== intent.nativeCommit
          )
            return clear();

          // WebKit replaces preedit during confirmation and can discard its inline wrapper.
          // Let it finish, then repair only a proven insertion; never manipulate the IME DOM.
          const text = event.data;
          view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (pending !== intent) return;
            clear();
            if (view.isDestroyed || view.composing || !view.hasFocus()) return;
            const tr = reconcileCommittedBold(view.state, intent, text);
            if (tr) view.dispatch(tr);
          });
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
    view() {
      return { destroy: clear };
    },
  });
}
