import { history, redo, undo } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { expect, test } from "vite-plus/test";

import { compositionBoldIntent, reconcileCommittedBold } from "./native-bold-composition";

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  marks: { b: {}, i: {} },
});
const b = schema.marks.b.create();
const i = schema.marks.i.create();

function setUp(markedPrefix = false) {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("前", markedPrefix ? [b] : [i]),
      schema.text("後"),
    ]),
    schema.node("paragraph", null, schema.text("別の段落", [b])),
  ]);
  return EditorState.create({
    doc,
    schema,
    plugins: [history()],
    selection: TextSelection.create(doc, 2),
  });
}

function insert(state: EditorState, text = "あ") {
  return state.apply(state.tr.insertText(text).setMeta("composition", 1).setTime(1000));
}

function fix(state: EditorState, baseline: EditorState, on = true, text = "あ") {
  return reconcileCommittedBold(state, { doc: baseline.doc, from: 2, on, composition: 1 }, text);
}

test("reapplies bold only to exactly the committed Kana, keeping surrounding marks and caret", () => {
  const baseline = setUp();
  const state = insert(baseline.apply(baseline.tr.setStoredMarks([])));
  const tr = fix(state, baseline)!;
  const updated = state.apply(tr);
  expect(updated.doc.firstChild!.toJSON().content).toEqual([
    { type: "text", text: "前", marks: [{ type: "i" }] },
    { type: "text", text: "あ", marks: [{ type: "b" }] },
    { type: "text", text: "後" },
  ]);
  expect(updated.doc.lastChild).toBe(baseline.doc.lastChild);
  expect(updated.selection.eq(state.selection)).toBe(true);
});

test("explicit off removes accidental inheritance at the end of a bold run, without touching it", () => {
  const baseline = setUp(true);
  const state = insert(baseline);
  expect(state.doc.firstChild!.firstChild!.text).toBe("前あ");
  const updated = state.apply(fix(state, baseline, false)!);
  expect(updated.doc.firstChild!.toJSON().content).toEqual([
    { type: "text", text: "前", marks: [{ type: "b" }] },
    { type: "text", text: "あ後" },
  ]);
  expect(updated.selection.eq(state.selection)).toBe(true);
});

test("keeps inherited bold when the caret enters a bold run without a toggle", () => {
  const baseline = setUp(true);
  const intent = compositionBoldIntent(baseline)!;
  expect(intent.on).toBe(true);
  const nativePlain = insert(baseline.apply(baseline.tr.setStoredMarks([])));
  const correction = reconcileCommittedBold(nativePlain, { ...intent, composition: 1 }, "あ")!;
  const updated = nativePlain.apply(correction);
  expect(updated.doc.firstChild!.toJSON().content).toEqual([
    { type: "text", text: "前あ", marks: [{ type: "b" }] },
    { type: "text", text: "後" },
  ]);
  expect(compositionBoldIntent(baseline.apply(baseline.tr.setStoredMarks([])))?.on).toBe(false);
  expect(compositionBoldIntent(setUp())).toBeUndefined();
});

test("a cancelled or unmatched composition cannot style a selected replacement or neighbor", () => {
  const baseline = setUp(true);
  const selected = baseline.apply(
    baseline.tr.setSelection(TextSelection.create(baseline.doc, 1, 2)),
  );
  expect(compositionBoldIntent(selected)).toBeUndefined();
  expect(fix(baseline, baseline, true, "")).toBeNull();
  expect(fix(baseline, baseline, true, "前")).toBeNull();
  const state = insert(baseline);
  expect(reconcileCommittedBold(state, { doc: baseline.doc, from: 2, on: true }, "あ")).toBeNull();
});

test("does not change a matching span if the caret moved, the selection changed, or another edit happened", () => {
  const baseline = setUp();
  const state = insert(baseline);
  const moved = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, 3)));
  const edited = state.apply(state.tr.insertText("別", state.doc.content.size - 1));
  expect(fix(moved, baseline)).toBeNull();
  expect(fix(selected, baseline)).toBeNull();
  expect(fix(edited, baseline)).toBeNull();
  expect(fix(state, baseline, true, "か")).toBeNull();
  expect(fix(state, baseline, true, "")).toBeNull();
});

test("leaves correctly marked text and the next typing override alone", () => {
  const baseline = setUp();
  const state = insert(baseline.apply(baseline.tr.setStoredMarks([b])));
  expect(fix(state, baseline)).toBeNull();

  const plain = insert(baseline.apply(baseline.tr.setStoredMarks([])));
  const withNextMark = plain.apply(plain.tr.setStoredMarks([i]));
  const repaired = withNextMark.apply(fix(withNextMark, baseline)!);
  expect(repaired.storedMarks).toEqual([i]);
});

test("groups the native insertion and mark repair as one undo and redo", () => {
  const baseline = setUp();
  const state = insert(baseline.apply(baseline.tr.setStoredMarks([])));
  let current = state.apply(fix(state, baseline)!.setTime(5000));
  const dispatch = (transaction: Transaction) => {
    current = current.apply(transaction);
  };
  expect(undo(current, dispatch)).toBe(true);
  expect(current.doc.eq(baseline.doc)).toBe(true);
  expect(redo(current, dispatch)).toBe(true);
  expect(current.doc.firstChild!.child(1).marks).toEqual([b]);
});
