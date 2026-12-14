import { expect, test } from "vite-plus/test";
import { resumedOrdinaryBodyInput } from "./mobile-editor-tools";

const ordinary = { isTrusted: true, isComposing: false, inputType: "insertText" };

test("recovers a dock whose compositionend was missed once the editor accepts ordinary input", () => {
  expect(resumedOrdinaryBodyInput(ordinary, false)).toBe(true);
});

test("does not mistake an ongoing or uncertain conversion for ordinary input", () => {
  expect(resumedOrdinaryBodyInput(ordinary, true)).toBe(false);
  expect(resumedOrdinaryBodyInput({ ...ordinary, isComposing: true }, false)).toBe(false);
  expect(resumedOrdinaryBodyInput({ ...ordinary, isTrusted: false }, false)).toBe(false);
  for (const inputType of [
    "insertCompositionText",
    "deleteCompositionText",
    "insertFromComposition",
    "",
  ]) {
    expect(resumedOrdinaryBodyInput({ ...ordinary, inputType }, false)).toBe(false);
  }
});
