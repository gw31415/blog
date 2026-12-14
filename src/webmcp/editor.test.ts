import { Editor } from "@tiptap/core";
import { createEditorController } from "../components/editor/editor-controller";
import { createEditorExtensions } from "../components/editor/editor-extensions";
import { insertValidatedImage } from "../components/editor/editor-runtime";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { isRecord } from "../content/record";
import { EMPTY_DOCUMENT } from "../content/document";
import { validatePostContent } from "../content/post-validation";
import { POST_LIMITS } from "../content/post-limits";
import type { RegisteredTool } from "./browser";
import { registerEditorTools, type EditorBinding } from "./editor";

let disconnect: () => void;
afterEach(() => {
  disconnect?.();
  vi.unstubAllGlobals();
});
function editor() {
  const tools = new Map<string, RegisteredTool>();
  vi.stubGlobal("document", {
    modelContext: {
      registerTool(tool: RegisteredTool) {
        tools.set(tool.name, tool);
      },
    },
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("window", { location: { pathname: "/article" } });
  let version = "v1";
  const save = vi.fn<EditorBinding["save"]>(async (intent = "save") => {
    version = "v2";
    if (intent === "save") binding.ui.mode = "view";
  });
  const binding: EditorBinding = {
    id: "ARTICLE",
    initialBody: EMPTY_DOCUMENT,
    controller: () => undefined,
    ui: {
      mode: "edit",
      saving: false,
      error: "",
      title: "題",
      subtitle: "",
      description: "",
      tags: [],
      publishedAt: "",
      alias: "",
      status: "draft",
    },
    version: () => version,
    enter: async () => {
      binding.ui.mode = "edit";
    },
    save,
  };
  disconnect = registerEditorTools(binding);
  const execute = (name: string, input = {}) => tools.get(name)!.execute(input);
  const state = async () => {
    const result = await execute("get_editor_state");
    if (!isRecord(result) || !isRecord(result.data) || typeof result.data.stateToken !== "string")
      throw new Error("state");
    return { stateToken: result.data.stateToken };
  };
  return { binding, execute, save, state };
}
it("binds otherwise identical editor content to the article and its saved revision", async () => {
  const { binding, execute, state } = editor();
  const first = await state();
  expect(await execute("save_post", { expectedState: first.stateToken })).toMatchObject({
    ok: true,
  });
  const saved = await state();
  expect(saved.stateToken).not.toBe(first.stateToken);
  binding.id = "OTHER";
  expect((await state()).stateToken).not.toBe(saved.stateToken);
});

it("does not report save completion while artifact reconciliation leaves the editor open", async () => {
  const { binding, execute, save, state } = editor();
  save.mockImplementationOnce(async () => {});
  const first = await state();
  const incomplete = await execute("save_post", { expectedState: first.stateToken });
  expect(incomplete).toMatchObject({ ok: false, error: { code: "BUSY" } });
  expect(binding.ui.mode).toBe("edit");
  expect(await execute("save_post", { expectedState: (await state()).stateToken })).toMatchObject({
    ok: true,
  });
  expect(binding.ui.mode).toBe("view");
});

it("notifies the autosaver immediately after a metadata-only change", async () => {
  const { binding, execute, state } = editor();
  let dirty = false;
  const observed = vi.fn(() => {
    expect(binding.ui.title).toBe("次の題");
    dirty = true;
  });
  binding.dirty = () => dirty;
  binding.metadataChanged = observed;
  const first = await state();
  expect(
    await execute("update_draft", { expectedState: first.stateToken, title: "次の題" }),
  ).toMatchObject({ ok: true });
  expect(observed).toHaveBeenCalledTimes(1);
  expect(await execute("get_editor_state")).toMatchObject({ ok: true, data: { dirty: true } });
});

it.each([
  { title: "題".repeat(POST_LIMITS.title + 1) },
  { subtitle: "副".repeat(POST_LIMITS.subtitle + 1) },
  { description: "説".repeat(POST_LIMITS.description + 1) },
  { tags: ["字".repeat(POST_LIMITS.tag + 1)] },
  { tags: Array.from({ length: POST_LIMITS.tags + 1 }, (_, i) => String(i)) },
])("keeps existing over-limit metadata editable until a valid re-save ($#)", async (fields) => {
  const { binding, execute, save, state } = editor();
  Object.assign(binding.ui, fields);
  const expectedState = (await state()).stateToken;
  for (const name of ["validate_post", "update_draft", "save_post"])
    expect(await execute(name, name === "validate_post" ? {} : { expectedState })).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
  expect(binding.ui).toMatchObject(fields);
  expect(save).not.toHaveBeenCalled();
  expect(
    await execute("update_draft", {
      expectedState,
      title: "題",
      subtitle: "副",
      description: "説",
      tags: ["版"],
    }),
  ).toMatchObject({ ok: true });
  expect(await execute("save_post", { expectedState: (await state()).stateToken })).toMatchObject({
    ok: true,
  });
  expect(save).toHaveBeenCalledTimes(1);
});

it("validates the serialized aggregate after merging a partial edit with the existing body", async () => {
  const { binding, execute, state } = editor();
  binding.initialBody = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "文".repeat(490000) }] }],
  };
  const tags = Array.from({ length: 800 }, (_, i) => String(i).padEnd(90, "x"));
  const expectedState = (await state()).stateToken;
  expect(await execute("update_draft", { expectedState, tags })).toMatchObject({
    ok: false,
    error: { code: "INVALID_INPUT", message: "入力が長すぎます" },
  });
  expect(binding.ui.tags).toEqual([]);
  expect(await execute("update_draft", { expectedState, tags: ["版"] })).toMatchObject({
    ok: true,
  });
});

it("commits the selected image insertion only when the prospective article fits", async () => {
  const tiptap = new Editor({
    element: null,
    extensions: createEditorExtensions(),
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "文".repeat(490000) }] }],
    },
  });
  const controller = createEditorController<{ innerHTML: string }>(async () => ({
    mountArticleEditor: () => ({
      setEditable() {},
      run: () => false,
      insertValidatedImage: (image, validate) => insertValidatedImage(tiptap, image, validate),
      getWorkingState: () => ({ selection: tiptap.state.selection.toJSON() }),
      getJSON: () => tiptap.getJSON(),
      getMarkdown: () => "",
      destroy: () => tiptap.destroy(),
    }),
  }));
  await controller.enterEdit({ innerHTML: "" });
  const { binding, execute, state } = editor();
  binding.controller = () => controller;
  const url = "/images/variants/example";
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, data: { url } }));
  const transaction = vi.fn();
  tiptap.on("transaction", transaction);
  const before = tiptap.state;
  const attach = async () =>
    execute("attach_image", {
      expectedState: (await state()).stateToken,
      variantId: "example",
      alt: "図".repeat(1000),
    });
  binding.ui.tags = Array.from({ length: 640 }, (_, i) => String(i).padEnd(90, "x"));
  expect(() =>
    validatePostContent({ ...binding.ui, body: controller.getJSON() }, false),
  ).not.toThrow();
  expect(await attach()).toMatchObject({
    error: { code: "INVALID_INPUT", message: "入力が長すぎます" },
  });
  expect(transaction).not.toHaveBeenCalled();
  expect(tiptap.state.doc).toBe(before.doc);
  expect(tiptap.state.selection.eq(before.selection)).toBe(true);
  binding.ui.tags = ["版"];
  expect(await attach()).toMatchObject({ ok: true, data: { saved: false } });
  expect(tiptap.state.doc.firstChild?.firstChild?.attrs.src).toBe(url);
  controller.destroy();
});
