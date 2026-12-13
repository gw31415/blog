import { readArticleMetadata } from "../components/editor/article-metadata";
import type { SaveIntent } from "../server/posts";
import type { JSONContent } from "@tiptap/core";
import type { EditorController } from "../components/editor/editor-controller";
import { validatePostContent } from "../content/post-validation";
import { ValidationError } from "../content/validation-error";
import { formatShortDate, normalizeSingleLine } from "../content/article";
import { catalog, ToolError, inputText, type Input } from "./catalog";
import { confirmAction, registerTools, remote, responseText, setEditorBridge } from "./browser";
export interface EditorState {
  mode: "view" | "loading" | "edit";
  saving: boolean;
  error: string;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  publishedAt: string;
  alias: string;
  status: "draft" | "published";
}
export interface EditorBinding {
  id: string;
  ui: EditorState;
  initialBody: JSONContent;
  controller(): EditorController | undefined;
  enter(): Promise<void>;
  save(intent?: SaveIntent): Promise<void>;
  dirty?(): boolean;
  version(): string;
}
async function token(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function registerEditorTools(binding: EditorBinding) {
  const { ui } = binding;
  // Browser-owned header fields may have an input handler still queued by Qwik.
  const read = (body = binding.controller()?.getJSON() ?? binding.initialBody) => {
    return {
      ...readArticleMetadata(ui),
      publishedAt: ui.publishedAt,
      alias: ui.alias,
      status: ui.status,
      body,
    };
  };
  let saved = JSON.stringify(read());
  const dirty = () => {
    const working = binding.controller()?.getWorkingState();
    return (
      !!working?.pending ||
      !!working?.uploading ||
      (binding.dirty ? binding.dirty() : JSON.stringify(read()) !== saved)
    );
  };
  const disconnect = setEditorBridge({
    dirty,
    editing: () => ui.mode !== "view",
    postId: () => binding.id,
  });
  const ensureIdle = () => {
    const working = binding.controller()?.getWorkingState();
    if (ui.mode === "loading" || ui.saving || working?.pending || working?.uploading)
      throw new ToolError("BUSY", "未確定入力や画像アップロードを完了してから実行してください");
  };
  const revision = () => ({ id: binding.id, version: binding.version(), ...read() });
  const snapshot = () => ({
    ...revision(),
    selection: binding.controller()?.getWorkingState()?.selection ?? null,
  });
  const checkState = async (input: Input) => {
    const before = JSON.stringify(snapshot());
    const currentToken = await token(before);
    if (input.expectedState !== currentToken || JSON.stringify(snapshot()) !== before)
      throw new ToolError(
        "CONFLICT",
        "編集内容または選択範囲が変わりました。get_editor_stateで再取得してください",
      );
  };
  const validateContent = (
    data: Omit<ReturnType<typeof read>, "body" | "tags"> & { body: unknown; tags: unknown },
    publication: boolean,
  ) => {
    let content: ReturnType<typeof validatePostContent>;
    try {
      content = validatePostContent(data, publication);
    } catch (error) {
      if (error instanceof ValidationError) throw new ToolError("INVALID_INPUT", error.message);
      throw error;
    }
    if (data.publishedAt) formatShortDate(data.publishedAt);
    if (
      data.alias &&
      (data.alias.length > 80 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.alias) ||
        /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(data.alias))
    )
      throw new ToolError("INVALID_INPUT", "URL別名には英小文字・数字・ハイフンを使用してください");
    return content;
  };
  const validate = async (data: Parameters<typeof validateContent>[0], publication: boolean) => {
    const content = validateContent(data, publication);
    if (publication) {
      const [{ validatePublication }, { validateMermaidDocument }] = await Promise.all([
        import("../content/validate-publication"),
        import("../components/editor/mermaid-renderer"),
      ]);
      await validatePublication(content.body);
      await validateMermaidDocument(content.body);
    }
    return content;
  };
  const applyMetadata = (data: ReturnType<typeof read>) => {
    Object.assign(ui, data);
    for (const key of ["title", "subtitle", "description"] as const) {
      const element = document.querySelector<HTMLElement>(`[data-article-field="${key}"]`);
      if (element && element.textContent !== data[key]) element.textContent = data[key];
      if (key === "subtitle") element?.toggleAttribute("data-empty", !data[key].trim());
    }
    const tags = document.querySelector('[data-article-field="tags"]');
    if (tags)
      tags.replaceChildren(
        ...data.tags.map((tag) => {
          const chip = document.createElement("span");
          chip.className = "meta-tag";
          chip.contentEditable = "false";
          chip.textContent = tag;
          return chip;
        }),
      );
  };
  const unregister = registerTools(
    catalog.filter((tool) => tool.scope === "editor"),
    async (name, input, signal) => {
      if (name === "get_editor_state") {
        const current = snapshot();
        return {
          ...current,
          stateToken: await token(JSON.stringify(current)),
          dirty: dirty(),
          mode: ui.mode,
          workingState: binding.controller()?.getWorkingState() ?? null,
        };
      }
      ensureIdle();
      if (name === "validate_post") {
        await validate(read(), true);
        return { valid: true, saved: false };
      }
      await checkState(input);
      signal?.throwIfAborted();
      if (name === "update_draft") {
        const data = read();
        for (const key of ["title", "subtitle", "description"] as const)
          if (input[key] !== undefined) data[key] = normalizeSingleLine(inputText(input, key));
        if (input.alias !== undefined) data.alias = inputText(input, "alias").trim();
        if (input.publishedAt !== undefined) data.publishedAt = inputText(input, "publishedAt");
        if (
          input.body &&
          (input.blocks || input.startBlock !== undefined || input.deleteCount !== undefined)
        )
          throw new ToolError("INVALID_INPUT", "本文全体と部分置換を同時に指定できません");
        let rawBody: unknown = input.body ?? data.body;
        if (
          input.blocks !== undefined ||
          input.startBlock !== undefined ||
          input.deleteCount !== undefined
        ) {
          if (!input.blocks || input.startBlock === undefined || input.deleteCount === undefined)
            throw new ToolError(
              "INVALID_INPUT",
              "部分置換にはstartBlock/deleteCount/blocksが必要です",
            );
          const content: unknown[] = [...(data.body.content ?? [])],
            start = Number(input.startBlock),
            count = Number(input.deleteCount);
          if (start > content.length || start + count > content.length)
            throw new ToolError("INVALID_INPUT", "ブロック範囲が不正です");
          if (!Array.isArray(input.blocks))
            throw new ToolError("INVALID_INPUT", "blocksは配列です");
          content.splice(start, count, ...input.blocks);
          rawBody = { type: "doc", content };
        }
        const normalized = await validate(
          { ...data, body: rawBody, tags: input.tags ?? data.tags },
          false,
        );
        if (input.tags) data.tags = normalized.tags;
        if (input.body || input.blocks) data.body = normalized.body;
        await checkState(input);
        const beforeEnter = JSON.stringify(revision());
        await binding.enter();
        if (JSON.stringify(revision()) !== beforeEnter)
          throw new ToolError("CONFLICT", "編集開始中に内容が変わりました。再取得してください");
        ensureIdle();
        if (ui.mode !== "edit")
          throw new ToolError("FAILED", ui.error || "編集を開始できませんでした");
        signal?.throwIfAborted();
        if (input.body || input.blocks) {
          if (!binding.controller()?.replaceDocument(data.body))
            throw new ToolError("FAILED", "本文を適用できませんでした");
        }
        applyMetadata(data);
        return { saved: false, stateToken: await token(JSON.stringify(snapshot())) };
      }
      if (name === "attach_image") {
        // Resolve existence server-side instead of accepting an arbitrary resource URL.
        const image = await remote("attach_image", input, signal);
        await checkState(input);
        // A first mount establishes a selection. Preserve any existing selection across enter().
        const current = binding.controller()?.isReady() ? snapshot : revision;
        const beforeEnter = JSON.stringify(current());
        await binding.enter();
        if (JSON.stringify(current()) !== beforeEnter)
          throw new ToolError("CONFLICT", "編集開始中に内容が変わりました。再取得してください");
        ensureIdle();
        signal?.throwIfAborted();
        if (
          ui.mode !== "edit" ||
          !binding.controller()?.insertValidatedImage?.(
            {
              type: "image",
              src: responseText(image, "url"),
              alt: inputText(input, "alt"),
              caption: inputText(input, "caption"),
            },
            (body) => {
              validateContent(read(body), false);
              return true;
            },
          )
        )
          throw new ToolError("FAILED", "画像を挿入できませんでした");
        return { saved: false, stateToken: await token(JSON.stringify(snapshot())) };
      }
      const nextStatus =
        name === "publish_post" ? "published" : name === "unpublish_post" ? "draft" : ui.status;
      const data = { ...read(), status: nextStatus };
      await validate(data, name === "publish_post");
      await checkState(input);
      if (name !== "save_post")
        confirmAction(
          `「${data.title || "無題"}」の現在の編集内容を${nextStatus === "published" ? "公開状態で" : "非公開にして"}保存します。よろしいですか？`,
          signal,
        );
      signal?.throwIfAborted();
      await binding.save(
        name === "publish_post" ? "publish" : name === "unpublish_post" ? "unpublish" : "save",
      );
      if (ui.error)
        throw new ToolError(ui.error.startsWith("CONFLICT:") ? "CONFLICT" : "FAILED", ui.error);
      saved = JSON.stringify(read());
      return {
        saved: true,
        status: ui.status,
        version: binding.version(),
        url: window.location.pathname,
      };
    },
  );
  // Normal UI saves also establish a new clean baseline.
  const onSaved = () => {
    saved = JSON.stringify(read());
  };
  document.addEventListener("blog:article-saved", onSaved);
  return () => {
    unregister();
    disconnect();
    document.removeEventListener("blog:article-saved", onSaved);
  };
}
