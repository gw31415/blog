import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { IMAGE_ACCEPT } from "../../content/image-policy";
import { EDITOR_PALETTE_OPEN, EDITOR_UPLOAD_POSITION } from "./editor-events";
import { uploadImage } from "./image-upload";
import type { PaletteSession } from "./palette-session";

const dragover = (event: DragEvent) => {
  if (
    Array.from(event.dataTransfer?.items ?? []).some(
      (item) => item.kind === "file" && item.type.startsWith("image/"),
    )
  )
    event.preventDefault();
};

export function attachPaletteImages(
  palette: PaletteSession,
  updateToolbar: () => void,
  postId?: string,
) {
  const { editor, dialogHost, editingViewport, close, insert } = palette;
  const uploadNotice = document.createElement("div");
  uploadNotice.className = "document-upload-status";
  let releaseUploadPosition: (() => void) | undefined;
  const clearUploadNotice = () => {
    releaseUploadPosition?.();
    releaseUploadPosition = undefined;
    uploadNotice.remove();
    editingViewport?.dispatchEvent(new Event(EDITOR_UPLOAD_POSITION));
  };
  const showUploadNotice = () => {
    if (uploadNotice.isConnected) return;
    dialogHost.appendChild(uploadNotice);
    const visual = window.visualViewport;
    const dock = editingViewport?.querySelector(".editor-dock");
    const place = () => {
      const gap = 8;
      const top = (visual?.offsetTop ?? 0) + gap;
      const bottom = top + (visual?.height ?? window.innerHeight) - gap * 2;
      const left = (visual?.offsetLeft ?? 0) + gap;
      const right = left + (visual?.width ?? window.innerWidth) - gap * 2;
      const dockTop = dock?.getBoundingClientRect().top ?? bottom;
      uploadNotice.style.bottom = "auto";
      uploadNotice.style.transform = "none";
      uploadNotice.style.maxHeight = `${Math.max(0, bottom - top)}px`;
      uploadNotice.style.setProperty("--upload-visible-width", `${Math.max(0, right - left)}px`);
      const { height, width } = uploadNotice.getBoundingClientRect();
      const preferredLeft = window.matchMedia("(max-width: 600px)").matches
        ? gap
        : (document.documentElement.clientWidth - width) / 2;
      uploadNotice.style.left = `${Math.max(left, Math.min(right - width, preferredLeft))}px`;
      uploadNotice.style.top = `${Math.max(top, Math.min(bottom, dockTop - gap) - height)}px`;
      editingViewport?.dispatchEvent(new Event(EDITOR_UPLOAD_POSITION));
    };
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(uploadNotice);
    if (dock) resize.observe(dock);
    if (editingViewport) resize.observe(editingViewport);
    visual?.addEventListener("resize", schedule);
    visual?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    releaseUploadPosition = () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visual?.removeEventListener("resize", schedule);
      visual?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
    place();
  };
  const uploadStatus = document.createElement("span");
  uploadNotice.appendChild(uploadStatus);
  const uploadActions = document.createElement("div");
  uploadActions.className = "document-command-actions";
  // As with the editor dock, keep pointer presses from moving focus and the layout
  // between pointerdown and the trusted click that opens the native file picker.
  uploadActions.addEventListener("mousedown", (event) => event.preventDefault());
  uploadNotice.appendChild(uploadActions);
  const retryUpload = document.createElement("button");
  retryUpload.type = "button";
  retryUpload.dataset.uploadPrimary = "";
  retryUpload.textContent = "画像を選び直す";
  let retrySelection: (() => void) | undefined;
  retryUpload.addEventListener("click", () => {
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    retrySelection?.();
  });
  const dismissUpload = document.createElement("button");
  dismissUpload.type = "button";
  dismissUpload.textContent = "閉じる";
  dismissUpload.addEventListener("click", () => {
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    clearUploadNotice();
    editor.view.dom.focus({ preventScroll: true });
  });
  uploadStatus.setAttribute("role", "status");
  const uploadImages = async (
    files: File[],
    position = palette.saved.from,
    replace = false,
    requestedSlash: typeof palette.slash = null,
  ) => {
    if (!editor.isEditable || editor.isDestroyed) return;
    const generation = palette.editGeneration;
    if (palette.uploading) {
      uploadStatus.textContent = "別の画像を処理中です。完了後にもう一度追加してください";
      return;
    }
    showUploadNotice();
    if (position < 0 || position > editor.state.doc.content.size) {
      uploadStatus.textContent = "画像を入れる位置が変わりました。本文で位置を選び直してください";
      uploadActions.appendChild(dismissUpload);
      return;
    }
    if (!postId) {
      uploadStatus.textContent = "記事を作成してから画像を追加してください";
      return;
    }
    // The upload owns only the slash already associated with its picker.
    let uploadSlash = requestedSlash;
    const uploadSlashText = requestedSlash
      ? editor.state.doc.textBetween(requestedSlash.from, requestedSlash.to)
      : null;
    let resumeCursor: import("@tiptap/pm/state").SelectionBookmark | undefined;
    let replacementPosition = position;
    let replacementDeleted = false;
    const originalNode = replace ? editor.state.doc.nodeAt(position) : null;
    // Map the insertion point through edits made while the request is in flight.
    let bookmark: import("@tiptap/pm/state").SelectionBookmark = TextSelection.create(
      editor.state.doc,
      position,
    ).getBookmark();
    const mapPosition = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      bookmark = bookmark.map(transaction.mapping);
      resumeCursor = resumeCursor?.map(transaction.mapping);
      if (uploadSlash && transaction.docChanged) {
        const from = transaction.mapping.mapResult(uploadSlash.from, 1);
        const to = transaction.mapping.mapResult(uploadSlash.to, -1);
        uploadSlash =
          from.deleted || to.deleted || from.pos >= to.pos ? null : { from: from.pos, to: to.pos };
      }
      if (replace) {
        const mapped = transaction.mapping.mapResult(replacementPosition);
        replacementPosition = mapped.pos;
        replacementDeleted ||= mapped.deleted;
      }
    };
    editor.on("transaction", mapPosition);
    palette.uploading = true;
    updateToolbar();
    retryUpload.remove();
    dismissUpload.remove();
    retrySelection = undefined;
    uploadStatus.textContent = "画像をアップロード中…";
    try {
      for (const file of files) {
        const url = await uploadImage(file, postId, (message) => {
          uploadStatus.textContent = message;
        });
        if (editor.isDestroyed) return;
        if (editor.view.composing) {
          uploadStatus.textContent = "入力の確定後に画像を挿入します…";
          const deadline = Date.now() + 15_000;
          while (!editor.isDestroyed && editor.view.composing && Date.now() < deadline)
            await new Promise<void>((resolve) => setTimeout(resolve, 50));
          if (editor.isDestroyed) return;
          if (editor.view.composing) throw new Error("変換を確定してから画像を選び直してください");
        }
        if (!editor.isEditable || generation !== palette.editGeneration)
          throw new Error("編集を終了したため、画像を本文には挿入しませんでした");
        resumeCursor = editor.state.selection.getBookmark();
        const storedMarks = editor.state.storedMarks;
        try {
          editor.view.dispatch(
            closeHistory(editor.state.tr.setSelection(bookmark.resolve(editor.state.doc))),
          );
          if (replace) {
            const node = editor.state.doc.nodeAt(replacementPosition);
            if (
              replacementDeleted ||
              !node ||
              node.type !== originalNode?.type ||
              node.attrs.src !== originalNode.attrs.src
            )
              throw new Error("差し替え対象が変更されました。画像は管理画面から確認できます");
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(
                replacementPosition,
                undefined,
                { ...node.attrs, src: url },
                node.marks,
              ),
            );
            editor.view.dispatch(closeHistory(editor.state.tr));
            continue;
          }
          if (uploadSlash) {
            const chosen = uploadSlash;
            uploadSlash = null;
            if (editor.state.doc.textBetween(chosen.from, chosen.to) === uploadSlashText)
              editor.commands.deleteRange(chosen);
          }
          if (
            !insert({
              type: "figure",
              attrs: { src: url, alt: "" },
              content: [{ type: "paragraph" }],
            })
          )
            throw new Error("この位置には画像を挿入できません");
          editor.view.dispatch(closeHistory(editor.state.tr));
          bookmark = editor.state.selection.getBookmark();
        } finally {
          if (resumeCursor && !editor.isDestroyed) {
            const selection = resumeCursor.resolve(editor.state.doc);
            resumeCursor = undefined;
            if (!selection.eq(editor.state.selection) || editor.state.storedMarks !== storedMarks)
              editor.view.dispatch(
                editor.state.tr.setSelection(selection).setStoredMarks(storedMarks),
              );
          }
        }
      }
      clearUploadNotice();
    } catch (error) {
      uploadStatus.textContent = error instanceof Error ? error.message : String(error);
      if (!replace && editor.isEditable && !editor.isDestroyed) {
        const current = editor.state.doc;
        const failedPosition = bookmark.resolve(current).from;
        retrySelection = () => {
          const next = editor.state.doc === current ? failedPosition : editor.state.selection.from;
          chooseImage(undefined, next);
        };
        uploadActions.appendChild(retryUpload);
      }
      uploadActions.insertBefore(dismissUpload, uploadActions.firstChild);
    } finally {
      palette.uploading = false;
      updateToolbar();
      editor.off("transaction", mapPosition);
    }
  };
  const drop = (event: DragEvent) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const position = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    close();
    palette.slash = null;
    void uploadImages(files, position ?? editor.state.selection.from);
  };

  const paste = (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    palette.slash = null;
    void uploadImages(files, editor.state.selection.from);
  };
  const chooseImage = (
    replacePosition?: number,
    insertionPosition = palette.saved.from,
    requestedSlash: typeof palette.slash = null,
    canAcceptReplacement?: () => boolean,
  ) => {
    const origin = editor.state.doc;
    const generation = palette.editGeneration;
    palette.slash = null;
    if (!canAcceptReplacement) close();
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.multiple = replacePosition === undefined;
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      if (!files.length || editor.isDestroyed || canAcceptReplacement?.() === false) return;
      if (
        !editor.isEditable ||
        generation !== palette.editGeneration ||
        editor.state.doc !== origin
      ) {
        showUploadNotice();
        uploadStatus.textContent =
          !editor.isEditable || generation !== palette.editGeneration
            ? "ファイル選択中に編集を終了しました。編集を開いて位置を決めて選び直してください"
            : "ファイル選択中に本文が変わりました。本文で位置を決めて選び直してください";
        retryUpload.remove();
        uploadActions.appendChild(dismissUpload);
        return;
      }
      if (canAcceptReplacement) close();
      void uploadImages(
        files,
        replacePosition ?? insertionPosition,
        replacePosition !== undefined,
        requestedSlash,
      );
    });
    input.click();
  };
  editor.view.dom.addEventListener("paste", paste, true);
  editor.view.dom.addEventListener("drop", drop, true);
  editor.view.dom.addEventListener("dragover", dragover);
  return {
    chooseImage,
    uploadStatus,
    destroy() {
      clearUploadNotice();
      editor.view.dom.removeEventListener("paste", paste, true);
      editor.view.dom.removeEventListener("drop", drop, true);
      editor.view.dom.removeEventListener("dragover", dragover);
    },
  };
}
