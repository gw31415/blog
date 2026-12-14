import { readArticleMetadata, writeArticleMetadata } from "../editor/article-metadata";
import { useNavigate } from "@qwik.dev/router";
import { observeArticleImages } from "../editor/article-image";
import { observeArticleAnnotations } from "../editor/article-annotations";
import { ArticleEditControls } from "~/components/molecules/article-edit-controls";
import {
  createDraftAutosaver,
  createSaveIdentifier,
  sameDraft,
  type DraftAutosaver,
  type DraftSnapshot,
  type SaveRequest,
  type SaveResult,
  type AutosaveState,
} from "../editor/draft-autosave";
import {
  clearDraftBackup,
  readDraftBackup,
  writeDraftBackup,
  type RecoverableDraft,
} from "../editor/draft-backup";
import type { SaveIntent } from "~/server/posts";
import { StickyHeader } from "~/components/molecules/sticky-header";
import { BlogTopbar } from "~/components/molecules/topbar";
import { ConfirmationDialog } from "~/components/molecules/confirmation-dialog";
import { ReaderFigureViewer } from "~/components/organisms/reader-figure-viewer";
import { EditorDock } from "~/components/molecules/editor-dock";
import {
  $,
  component$,
  noSerialize,
  RenderOnce,
  useConstant,
  useSignal,
  useStore,
  useVisibleTask$,
  type NoSerialize,
  type QRL,
  type Signal,
} from "@qwik.dev/core";
import type { JSONContent } from "@tiptap/core";

import { BlogFooter, BlogFooterContainer } from "~/components/molecules/footer";
import { BlogHeader } from "~/components/organisms/article-header";
import { BlogPaper } from "~/components/templates/blog-paper";
import { VirtualKeyboardViewport } from "~/components/templates/virtual-keyboard-viewport";
import {
  BLOG_NAME,
  formatJapaneseDate,
  formatJapaneseEraYear,
  formatShortDate,
  type ArticleDraft,
} from "~/content/article";

import {
  createEditorController,
  type EditorCommand,
  type EditorController,
} from "../editor/editor-controller";
import { ArticleStyleBoundary } from "../editor/article-styles";

const EMPTY_DOCUMENT: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

let editorRuntimePromise: Promise<typeof import("../editor/editor-runtime")> | undefined;

export function loadEditorRuntime() {
  editorRuntimePromise ??= import("../editor/editor-runtime");
  return editorRuntimePromise;
}

export function createArticlePresentation(article: Pick<ArticleDraft, "publishedAt">) {
  if (article.publishedAt === "") {
    return { dateLabel: "公開日未設定", shortDate: "日付未設定", footerRight: "年未設定" };
  }
  return {
    dateLabel: formatJapaneseDate(article.publishedAt),
    shortDate: formatShortDate(article.publishedAt),
    footerRight: formatJapaneseEraYear(article.publishedAt),
  };
}

export function canSwitchToView(mode: EditorUiState["mode"]): boolean {
  return mode !== "loading";
}

function focusedRetry(viewport: HTMLElement | null) {
  const active = viewport?.ownerDocument.activeElement;
  return active?.matches('[data-scroll-action="retry"]') && viewport?.contains(active)
    ? active
    : null;
}

function handOffRetryFocus(viewport: HTMLElement | null) {
  const active = focusedRetry(viewport);
  if (!active) return;
  const next = active
    .closest("[data-scroll-actions]")
    ?.querySelector<HTMLButtonElement>('[data-scroll-action="edit"]:not(:disabled)');
  (next ?? viewport)?.focus({ preventScroll: true });
}

interface EditorUiState {
  mode: "view" | "loading" | "edit";
  saving: boolean;
  publishing: boolean;
  saveState: AutosaveState;
  retrying: boolean;
  retainedRetry: boolean;
  hasDraft: boolean;
  error: string;
  publishedAt: string;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  status: "draft" | "published";
  alias: string;
  /** 端末に、サーバーの内容と異なる未保存の写しがある。編集はその扱いを選ぶまで始めない。 */
  restorable: boolean;
  /** 写しを書いた日時（表示用）。 */
  restoreSavedAt: string;
  /** 写しの基準の版より後に、サーバーの記事が更新されている。 */
  restoreStale: boolean;
  /** 利用者が閉じたエラー通知の文。同じ文は再表示しない。 */
  dismissedError: string;
}

/** 端末の写しの復元・破棄。編集ランタイムの外で動く。 */
interface BackupActions {
  restore(): Promise<void>;
  discard(): void;
}

interface ArticleShellProps {
  postId?: string;
  version?: string;
  article: Omit<ArticleDraft, "body">;
  initialHtml: string;
  hasReaderFigureViewer?: boolean;
  /** Present only for managers. */
  initialContent?: JSONContent;
  publicationStatus?: "draft" | "published";
  canonicalAlias?: string | null;
  hasDraft?: boolean;
  autoEditFromQuery?: boolean;
  canEdit?: boolean;
  onSave$?: QRL<(request: SaveRequest) => Promise<SaveResult>>;
}

// Mount editor effects only for managers, so readers do not resume editor state
// or fetch its event-handler graph just to discover that editing is disabled.
const ArticleEditorLifecycle = component$(
  (props: {
    ui: EditorUiState;
    controller: Signal<NoSerialize<EditorController> | undefined>;
    formattingToolbar: Signal<HTMLElement | undefined>;
    editorMount: Signal<HTMLElement | undefined>;
    autosaver: Signal<NoSerialize<DraftAutosaver> | undefined>;
    backupActions: Signal<NoSerialize<BackupActions> | undefined>;
    postId?: string;
    version?: string;
    initialContent: JSONContent;
    autoEditFromQuery?: boolean;
    enterEdit$: QRL<() => Promise<void>>;
    enterView$: QRL<(beforeCapture?: () => void) => Promise<void>>;
    saveDraft$: QRL<(intent?: SaveIntent, beforeCapture?: () => void) => Promise<void>>;
    onSave$?: ArticleShellProps["onSave$"];
  }) => {
    const { ui, controller, formattingToolbar, editorMount } = props;
    /** 最後に見たメタデータ。保存の応答で変わった値はここを先に更新し、変更として数えない。 */
    const metadataSnapshot = useSignal<string>();
    // Native listeners must run in the same trusted gesture as an iOS toolbar tap;
    // a resumable handler can refocus too late after Safari starts hiding the keyboard.
    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      ({ cleanup, track }) => {
        const mode = track(() => ui.mode);
        const toolbar = formattingToolbar.value;
        if (mode !== "edit" || !toolbar) return;

        let touchStart: { identifier: number; x: number; y: number } | undefined;
        const onTouchStart = (event: TouchEvent) => {
          const touch = event.touches[0];
          touchStart = touch
            ? { identifier: touch.identifier, x: touch.clientX, y: touch.clientY }
            : undefined;
        };
        const onTouchEnd = (event: TouchEvent) => {
          const start = touchStart;
          touchStart = undefined;
          const touch = start
            ? [...event.changedTouches].find(
                (candidate) => candidate.identifier === start.identifier,
              )
            : undefined;
          const target =
            event.target instanceof Element
              ? event.target.closest<HTMLButtonElement>("button")
              : null;
          if (
            !start ||
            !touch ||
            !target ||
            target.getAttribute("aria-disabled") === "true" ||
            Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 8
          ) {
            return;
          }

          event.preventDefault();
          editorMount.value
            ?.querySelector<HTMLElement>(".ProseMirror")
            ?.focus({ preventScroll: true });
          target.click();
        };
        const onTouchCancel = () => {
          touchStart = undefined;
        };

        toolbar.addEventListener("touchstart", onTouchStart, { passive: true });
        toolbar.addEventListener("touchend", onTouchEnd, { passive: false });
        toolbar.addEventListener("touchcancel", onTouchCancel);
        cleanup(() => {
          toolbar.removeEventListener("touchstart", onTouchStart);
          toolbar.removeEventListener("touchend", onTouchEnd);
          toolbar.removeEventListener("touchcancel", onTouchCancel);
        });
      },
      { strategy: "document-ready" },
    );

    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      () => {
        // Readers cannot open the editor. Keep its large dynamic chunk off their
        // initial network path, while preserving prompt editing for managers.
        void loadEditorRuntime();
        if (props.autoEditFromQuery && new URLSearchParams(window.location.search).has("edit")) {
          void props.enterEdit$();
        }
      },
      { strategy: "document-ready" },
    );

    // Autosave does not change mode, navigation, or the public revision.
    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      ({ cleanup }) => {
        if (!props.onSave$) {
          cleanup(() => controller.value?.destroy());
          return;
        }
        const postId = props.postId;
        const backupWriter = createSaveIdentifier();
        let restored: RecoverableDraft | null = null;
        // Retain this article root: a queued unload save must not read the next route.
        const metadataRoot =
          (editorMount.value ?? document.querySelector("[data-editor-mount]"))?.closest(
            "main.paper",
          ) ?? null;
        const viewport =
          metadataRoot?.closest<HTMLElement>("[data-virtual-keyboard-viewport]") ?? null;
        const read = (): DraftSnapshot => ({
          ...readArticleMetadata(ui, metadataRoot),
          publishedAt: ui.publishedAt,
          body: controller.value?.getJSON() ?? props.initialContent,
          editingState: null,
          alias: ui.alias.trim(),
        });
        // IMEの変換中は送らない。compositionend が届かない場合に備え、更新の途絶えた変換は終わったとみなす。
        let composingSince = 0;
        // view.composing は変換を放置すると立ったままになるので使わず、最後の変換イベントからの時間で判定する。
        const composing = () => composingSince > 0 && Date.now() - composingSince < 15_000;
        const writeLocalCopy = (draft: DraftSnapshot) => {
          if (postId && writeDraftBackup(postId, props.version ?? "", draft, backupWriter)) {
            restored?.discard();
            restored = null;
          }
        };
        const saver = createDraftAutosaver({
          initial: read(),
          read,
          busy: () => !!controller.value?.isBusy(),
          composing,
          online: () => navigator.onLine,
          save: (request) => props.onSave$!(request),
          state: (state, message) => {
            if (state === "saving" || state === "pending") {
              ui.retainedRetry ||= !!focusedRetry(viewport);
            } else {
              if (state === "saved" || state === "blocked") handOffRetryFocus(viewport);
              ui.retainedRetry = false;
            }
            ui.saveState = state;
            ui.saving = state === "saving";
            ui.error = message ?? "";
            // 解消したら、次に同じ失敗が起きたときに通知を出し直す。
            if (!ui.error) ui.dismissedError = "";
            if (state === "error" || state === "auth") ui.publishing = false;
          },
          saved: (result, intent) => {
            if (intent !== "save") ui.publishing = false;
            ui.status = result.status;
            if (!ui.publishedAt && result.publishedAt) {
              ui.publishedAt = result.publishedAt.slice(0, 10);
              // サーバーが決めた公開日は保存済みの内容。メタデータの変更として数えない。
              metadataSnapshot.value = JSON.stringify([
                ui.title,
                ui.subtitle,
                ui.description,
                ui.tags,
                ui.publishedAt,
                ui.alias,
              ]);
            }
            ui.hasDraft = result.hasDraft;
            document.dispatchEvent(new Event("blog:article-saved"));
          },
          backup: postId
            ? (draft) => {
                // 復元か破棄を選ぶまでは編集を始めないので、ここに来るのは選んだ後だけ。
                // 念のため、選ぶ前の写しは上書きも削除もしない。
                if (ui.restorable) return;
                if (draft) writeLocalCopy(draft);
                else clearDraftBackup(postId, backupWriter);
              }
            : undefined,
        });
        props.autosaver.value = noSerialize(saver);

        let candidate: RecoverableDraft | null = null;
        const findCandidate = () => {
          if (!postId) return;
          const current = read();
          // A lost acknowledgement may leave an already-saved snapshot behind.
          candidate = readDraftBackup(postId, Date.now(), (draft) => sameDraft(draft, current));
          ui.restorable = !!candidate;
          if (!candidate) return;
          ui.restoreSavedAt = new Date(candidate.savedAt).toLocaleString("ja-JP", {
            dateStyle: "medium",
            timeStyle: "short",
          });
          ui.restoreStale = !!candidate.baseVersion && candidate.baseVersion !== props.version;
        };
        findCandidate();
        props.backupActions.value = noSerialize({
          async restore() {
            const backup = candidate;
            if (!backup || !postId) return;
            // 選んだので編集を始められる。編集に入れなければ、写しの選択に戻す。
            ui.restorable = false;
            if (ui.mode !== "edit") await props.enterEdit$();
            if (ui.mode !== "edit") {
              ui.restorable = true;
              return;
            }
            let replaced = false;
            try {
              replaced = !!controller.value?.replaceDocument(backup.draft.body);
            } catch {
              replaced = false;
            }
            if (!replaced) {
              ui.error =
                "端末の写しの本文は形式が合わず復元できませんでした。保存済みの内容で編集しています。";
              candidate = null;
              return;
            }
            writeArticleMetadata(backup.draft, metadataRoot);
            Object.assign(ui, {
              title: backup.draft.title,
              subtitle: backup.draft.subtitle,
              description: backup.draft.description,
              tags: backup.draft.tags,
              alias: backup.draft.alias ?? ui.alias,
              publishedAt: backup.draft.publishedAt || ui.publishedAt,
            });
            restored = backup;
            candidate = null;
            ui.restorable = false;
            writeLocalCopy(read());
            saver.touch();
          },
          discard() {
            candidate?.discard();
            candidate = null;
            ui.restorable = false;
            findCandidate();
          },
        });

        const beforeUnload = (event: BeforeUnloadEvent) => {
          if (saver.dirty() || controller.value?.isBusy()) {
            event.preventDefault();
            event.returnValue = "";
          }
        };
        const leaving = () => saver.leave("unload");
        const hidden = () => {
          if (document.visibilityState === "hidden") saver.leave("hidden");
        };
        const online = () => saver.resume(true);
        const compositionStart = () => {
          composingSince = Date.now();
        };
        const compositionEnd = () => {
          composingSince = 0;
          saver.resume();
        };
        // ヘッダーのブラウザー所有の欄は、Qwikの入力ハンドラーを待たずに変更として数える。
        const input = (event: Event) => {
          if (
            ui.mode === "edit" &&
            event.target instanceof Element &&
            event.target.closest("[data-article-field]")
          )
            saver.touch();
        };
        window.addEventListener("beforeunload", beforeUnload);
        window.addEventListener("pagehide", leaving);
        window.addEventListener("online", online);
        document.addEventListener("visibilitychange", hidden);
        document.addEventListener("compositionstart", compositionStart, true);
        document.addEventListener("compositionupdate", compositionStart, true);
        document.addEventListener("compositionend", compositionEnd, true);
        metadataRoot?.addEventListener("input", input, true);
        cleanup(() => {
          saver.leave("unload");
          saver.dispose();
          controller.value?.destroy();
          props.autosaver.value = undefined;
          props.backupActions.value = undefined;
          window.removeEventListener("beforeunload", beforeUnload);
          window.removeEventListener("pagehide", leaving);
          window.removeEventListener("online", online);
          document.removeEventListener("visibilitychange", hidden);
          document.removeEventListener("compositionstart", compositionStart, true);
          document.removeEventListener("compositionupdate", compositionStart, true);
          document.removeEventListener("compositionend", compositionEnd, true);
          metadataRoot?.removeEventListener("input", input, true);
        });
      },
      { strategy: "document-ready" },
    );

    // Qwikの状態を通るメタデータの変更（日付・タグ・WebMCP・復元）も同じ予定にまとめる。
    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      ({ track }) => {
        const current = track(() =>
          JSON.stringify([
            ui.title,
            ui.subtitle,
            ui.description,
            ui.tags,
            ui.publishedAt,
            ui.alias,
          ]),
        );
        const previous = metadataSnapshot.value;
        metadataSnapshot.value = current;
        if (previous !== undefined && previous !== current && ui.mode === "edit")
          props.autosaver.value?.touch();
      },
      { strategy: "document-ready" },
    );

    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      async ({ cleanup }) => {
        if (!props.postId || (!("modelContext" in document) && !("modelContext" in navigator)))
          return;
        let disposed = false,
          unregister: (() => void) | undefined;
        cleanup(() => {
          disposed = true;
          unregister?.();
        });
        const { registerEditorTools } = await import("~/webmcp/editor");
        if (!disposed)
          unregister = registerEditorTools({
            id: props.postId,
            ui,
            initialBody: props.initialContent,
            controller: () => controller.value,
            enter: props.enterEdit$,
            async save(intent = "save", beforeCapture) {
              if (intent === "save") await props.enterView$(beforeCapture);
              else await props.saveDraft$(intent, beforeCapture);
            },
            dirty: () => props.autosaver.value?.dirty() ?? false,
            metadataChanged: () => {
              metadataSnapshot.value = JSON.stringify([
                ui.title,
                ui.subtitle,
                ui.description,
                ui.tags,
                ui.publishedAt,
                ui.alias,
              ]);
              props.autosaver.value?.touch();
            },
            version: () => props.version ?? "",
          });
      },
      { strategy: "document-ready" },
    );

    return null;
  },
);

// Kept apart from ArticleBody: a task there would make Qwik serialize the article
// HTML a second time, as resumable state next to the markup it already rendered.
const ArticleBodyObservers = component$((props: { target: Signal<HTMLElement | undefined> }) => {
  const target = props.target;
  // Browser-owned article DOM needs observers installed once after resume, with cleanup.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(
    ({ cleanup }) => {
      if (target.value) {
        cleanup(observeArticleImages(target.value));
        cleanup(observeArticleAnnotations(target.value));
      }
    },
    { strategy: "document-ready" },
  );
  return null;
});

const articleBody = (
  html: string,
  elementRef: Signal<HTMLElement | undefined>,
  postId?: string,
) => (
  <RenderOnce>
    <article
      class="article-content"
      data-layout-key="article"
      data-editor-mount
      data-webmcp-article-id={postId}
      ref={elementRef}
      dangerouslySetInnerHTML={html}
    ></article>
  </RenderOnce>
);

type ArticleBodyProps = { html: string; elementRef: Signal<HTMLElement | undefined> };

const ArticleBody = component$((props: ArticleBodyProps & { postId?: string }) => {
  // After mounting, Tiptap owns this DOM; a re-render must not restore the SSR HTML.
  const html = useConstant(() => props.html);
  return articleBody(html, props.elementRef, props.postId);
});

// Readers never mount the editor, so they need no pinned copy of the HTML: the
// constant above would be serialized into the page next to the markup itself.
const ReaderArticleBody = component$((props: ArticleBodyProps) =>
  articleBody(props.html, props.elementRef),
);

export const ArticleShell = component$((props: ArticleShellProps) => {
  const article = props.article;
  const navigate = useNavigate();
  const initialHeader = useConstant(() => ({
    title: article.title,
    subtitle: article.subtitle,
    description: article.description,
    tags: article.tags,
  }));
  const editorMount = useSignal<HTMLElement>();
  const formattingToolbar = useSignal<HTMLElement>();
  const history = useSignal({ undo: false, redo: false });
  const publishDialog = useSignal<HTMLDialogElement>();
  const publishError = useSignal("");
  const publishBusy = useSignal(false);
  const publishSession = useSignal(0);
  const publishFingerprint = useSignal<string>();
  const publishIntent = useSignal<"draft" | "published">();
  const unpublishDialog = useSignal<HTMLDialogElement>();
  const unpublishError = useSignal("");
  const restoreDialog = useSignal<HTMLDialogElement>();
  const controller = useSignal<NoSerialize<EditorController>>();
  const autosaver = useSignal<NoSerialize<DraftAutosaver>>();
  const backupActions = useSignal<NoSerialize<BackupActions>>();
  const ui = useStore<EditorUiState>({
    mode: "view",
    saving: false,
    publishing: false,
    saveState: "saved",
    retrying: false,
    retainedRetry: false,
    hasDraft: props.hasDraft ?? false,
    error: "",
    publishedAt: article.publishedAt,
    title: article.title,
    subtitle: article.subtitle,
    description: article.description,
    tags: article.tags,
    status: props.publicationStatus ?? "published",
    alias: props.canonicalAlias ?? "",
    restorable: false,
    restoreSavedAt: "",
    restoreStale: false,
    dismissedError: "",
  });
  const presentation = createArticlePresentation(ui);

  const command$ = $((command: EditorCommand) => controller.value?.run(command));
  const preloadEditor$ = $(() => {
    void loadEditorRuntime();
  });

  const enterEdit$ = $(async () => {
    const mount = editorMount.value ?? document.querySelector<HTMLElement>("[data-editor-mount]");
    if (!mount || ui.mode !== "view") return;
    ui.mode = "loading";
    ui.error = "";
    // Let the busy control paint before the editor mounts in one long task; the button
    // then never shows a stale "edit" action for an article that is already editable.
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    // 端末に未保存の写しがあれば、復元か破棄を選んでから編集する。選ぶ前に編集すると、
    // その入力の写しを書く場所が無くなる（古い写しを上書きできない）。
    if (ui.restorable) {
      ui.mode = "view";
      restoreDialog.value?.showModal();
      return;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!controller.value) {
          controller.value = noSerialize(createEditorController(loadEditorRuntime));
        }
        await controller.value?.enterEdit(mount, {
          content: props.initialContent ?? EMPTY_DOCUMENT,
          postId: props.postId,
          workingState: props.article.editingState,
          // 文書はエディターに置いたままにし、自動保存は変更を数えて送るときに読む。
          onUpdate: () => autosaver.value?.touch(),
          onHistoryChange: (state) => {
            history.value = state;
          },
          onMathEdit: () => {},
        });
        ui.mode = "edit";
        return;
      } catch (error) {
        let failure = error;
        if (attempt === 0 && error instanceof Promise) {
          try {
            await error;
            continue;
          } catch (loadError) {
            failure = loadError;
          }
        }
        ui.mode = "view";
        ui.error =
          failure instanceof Error ? failure.message : "エディターを読み込めませんでした。";
        return;
      }
    }
  });

  const saveDraft$ = $(async (intent: SaveIntent = "save", beforeCapture?: () => void) => {
    try {
      ui.error = "";
      // 利用者の操作の失敗は、前に閉じた通知と同じ文でも出し直す。
      ui.dismissedError = "";
      Object.assign(ui, readArticleMetadata(ui, editorMount.value?.closest("main.paper") ?? null));
      if (!autosaver.value) throw new Error("保存の準備中です。もう一度お試しください。");
      await autosaver.value.flush(intent, beforeCapture);
    } catch (error) {
      ui.error = error instanceof Error ? error.message : "保存できませんでした。";
      if (beforeCapture) throw error;
    }
  });
  const retrySave$ = $(async (trigger: HTMLButtonElement) => {
    if (ui.retrying || (ui.saveState !== "error" && ui.saveState !== "auth")) return;
    const viewport = trigger.closest<HTMLElement>("[data-virtual-keyboard-viewport]");
    ui.retrying = true;
    try {
      await saveDraft$();
    } finally {
      if (ui.saveState !== "error" && ui.saveState !== "auth") handOffRetryFocus(viewport);
      ui.retrying = false;
    }
  });
  const openPublish$ = $(async (trigger: HTMLButtonElement) => {
    const canOpen = () =>
      !publishBusy.value && !ui.publishing && ui.mode !== "loading" && !publishDialog.value?.open;
    if (!canOpen()) return;
    const intent = ui.status;
    publishIntent.value = intent;
    publishError.value = "";
    // showModal immediately announces the name; render the intent-specific copy first.
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const dialog = publishDialog.value;
    if (!dialog || !canOpen() || ui.status !== intent || !trigger.isConnected) return;
    const saver = autosaver.value;
    if (!saver) {
      ui.error = "保存の準備中です。もう一度お試しください。";
      return;
    }
    publishFingerprint.value = saver.contentFingerprint();
    const session = ++publishSession.value;
    const viewport = trigger.closest("[data-virtual-keyboard-viewport]");
    const sticky = !!trigger.closest(".article-sticky-header");
    dialog.returnValue = "";
    dialog.addEventListener(
      "close",
      () =>
        requestAnimationFrame(() => {
          if (dialog.open || session !== publishSession.value) return;
          publishFingerprint.value = undefined;
          const sameBar = viewport?.querySelector<HTMLButtonElement>(
            sticky ? ".article-sticky-edit" : ".article-header-edit",
          );
          const otherBar = viewport?.querySelector<HTMLButtonElement>(
            sticky ? ".article-header-edit" : ".article-sticky-edit",
          );
          const candidates =
            dialog.returnValue === "published" ? [sameBar, otherBar] : [trigger, sameBar, otherBar];
          const target = candidates.find(
            (button) =>
              button?.isConnected &&
              !button.disabled &&
              button.getClientRects().length &&
              getComputedStyle(button).visibility === "visible",
          );
          target?.focus({ preventScroll: true });
        }),
      { once: true },
    );
    dialog.showModal();
  });
  const publish$ = $(async () => {
    const dialog = publishDialog.value;
    if (publishBusy.value || ui.publishing || ui.mode === "loading" || !dialog?.open) return;
    const session = publishSession.value;
    const intent = publishIntent.value;
    const confirmedContent = publishFingerprint.value;
    const requireCurrentConfirmation = () => {
      if (
        !dialog.open ||
        publishDialog.value !== dialog ||
        publishSession.value !== session ||
        publishIntent.value !== intent ||
        ui.status !== intent
      ) {
        throw new Error("公開状態が変わりました。キャンセルして、もう一度お試しください。");
      }
      if (!confirmedContent || autosaver.value?.contentFingerprint() !== confirmedContent) {
        throw new Error("下書きの内容が変わりました。キャンセルして、内容を確認してください。");
      }
    };
    publishError.value = "";
    publishBusy.value = true;
    dialog.setAttribute("data-confirmation-busy", "");
    ui.publishing = true;
    try {
      requireCurrentConfirmation();
      // Recheck after queued saves: neither the confirmed content nor its visibility may change.
      await saveDraft$("publish", requireCurrentConfirmation);
      if (ui.error) publishError.value = ui.error;
      else dialog.close("published");
    } catch (error) {
      if (dialog.open && publishSession.value === session) {
        publishError.value = error instanceof Error ? error.message : "公開できませんでした。";
        if (ui.error === publishError.value) ui.error = "";
      }
    } finally {
      dialog.removeAttribute("data-confirmation-busy");
      publishBusy.value = false;
      ui.publishing = false;
    }
  });
  const openRestore$ = $(() => restoreDialog.value?.showModal());
  const restoreBackup$ = $(async () => {
    restoreDialog.value?.close();
    await backupActions.value?.restore();
  });
  const discardBackup$ = $(async () => {
    restoreDialog.value?.close();
    backupActions.value?.discard();
    await enterEdit$();
  });
  const enterView$ = $(async (beforeCapture?: () => void) => {
    const guard = typeof beforeCapture === "function" ? beforeCapture : undefined;
    if (!canSwitchToView(ui.mode) || ui.publishing) {
      if (guard) guard();
      return;
    }
    await saveDraft$("save", guard);
    if (ui.error || autosaver.value?.dirty()) return;
    controller.value?.enterView();
    ui.mode = "view";
    if (
      props.postId &&
      (window.location.search || window.location.pathname !== `/blog/${ui.alias || props.postId}`)
    )
      await navigate(`/blog/${ui.alias || props.postId}`, { replaceState: true, scroll: false });
  });

  return (
    <ArticleStyleBoundary>
      {props.canEdit !== false && (
        <ArticleEditorLifecycle
          ui={ui}
          controller={controller}
          formattingToolbar={formattingToolbar}
          editorMount={editorMount}
          autosaver={autosaver}
          backupActions={backupActions}
          postId={props.postId}
          version={props.version}
          initialContent={props.initialContent ?? EMPTY_DOCUMENT}
          autoEditFromQuery={props.autoEditFromQuery}
          enterEdit$={enterEdit$}
          enterView$={enterView$}
          saveDraft$={saveDraft$}
          onSave$={props.onSave$}
        />
      )}
      <VirtualKeyboardViewport internalScroll={ui.mode === "edit"}>
        <StickyHeader
          q:slot="top"
          class="article-sticky-header"
          title={ui.title || "無題"}
          archiveLink={props.canEdit === false}
          prefetch={ui.mode === "view"}
        >
          {props.canEdit !== false && (
            <ArticleEditControls
              placement="sticky"
              editable={ui.mode === "edit"}
              busy={ui.mode === "loading"}
              publishing={ui.publishing}
              published={ui.status === "published"}
              hasDraft={ui.hasDraft}
              saveState={ui.saveState}
              retrying={ui.retrying || ui.retainedRetry}
              restorable={ui.restorable}
              onPublish$={openPublish$}
              onRetry$={retrySave$}
              onRestore$={openRestore$}
              onEditIntent$={preloadEditor$}
              onEditRequest$={enterEdit$}
              onDoneRequest$={enterView$}
            />
          )}
        </StickyHeader>
        <BlogPaper>
          <BlogTopbar
            class="article-topbar"
            title={ui.title || "無題"}
            showTitle={false}
            variant="inline"
            archiveLink={props.canEdit === false}
            prefetch={ui.mode === "view"}
          >
            {props.canEdit !== false && (
              <ArticleEditControls
                placement="header"
                editable={ui.mode === "edit"}
                busy={ui.mode === "loading"}
                publishing={ui.publishing}
                published={ui.status === "published"}
                hasDraft={ui.hasDraft}
                saveState={ui.saveState}
                retrying={ui.retrying || ui.retainedRetry}
                restorable={ui.restorable}
                onPublish$={openPublish$}
                onRetry$={retrySave$}
                onRestore$={openRestore$}
                onEditIntent$={preloadEditor$}
                onEditRequest$={enterEdit$}
                onDoneRequest$={enterView$}
              />
            )}
          </BlogTopbar>
          <BlogHeader
            tags={ui.tags}
            dateTime={ui.publishedAt}
            dateLabel={presentation.dateLabel}
            publicationStatus={props.publicationStatus ? ui.status : undefined}
            reader={props.canEdit === false}
            initialTitle={initialHeader.title}
            initialSubtitle={initialHeader.subtitle}
            initialDescription={initialHeader.description}
            initialTags={initialHeader.tags}
            subtitle={ui.subtitle}
            editable={ui.mode === "edit"}
            onPublicationToggle$={$(async (trigger: HTMLButtonElement) => {
              if (ui.publishing || ui.mode !== "edit") return;
              if (ui.status === "published") {
                unpublishError.value = "";
                unpublishDialog.value?.showModal();
              } else if (ui.status === "draft") await openPublish$(trigger);
            })}
            onDateInput$={$((value) => {
              if (value) ui.publishedAt = value;
            })}
            onTagsChange$={$((tags) => {
              ui.tags = tags;
            })}
            onTitleInput$={$((value) => {
              ui.title = value;
            })}
            onSubtitleInput$={$((value) => {
              ui.subtitle = value;
            })}
            onDescriptionInput$={$((value) => {
              ui.description = value;
            })}
          />
          {/* After mounting, Tiptap owns this DOM; mode updates must not restore the SSR HTML. */}
          {props.canEdit !== false ? (
            <ArticleBody
              key="article-body"
              postId={props.postId}
              html={props.initialHtml}
              elementRef={editorMount}
            />
          ) : props.hasReaderFigureViewer ? (
            <ReaderFigureViewer>
              <ReaderArticleBody
                key="article-body"
                html={props.initialHtml}
                elementRef={editorMount}
              />
            </ReaderFigureViewer>
          ) : (
            <ReaderArticleBody
              key="article-body"
              html={props.initialHtml}
              elementRef={editorMount}
            />
          )}
          <ArticleBodyObservers target={editorMount} />
          <BlogFooterContainer q:slot="footer" wide>
            <BlogFooter
              left={BLOG_NAME}
              right={presentation.footerRight}
              archiveLink={props.canEdit === false}
            />
          </BlogFooterContainer>
        </BlogPaper>

        {ui.mode === "edit" && (
          <EditorDock
            q:slot="bottom"
            toolbarRef={formattingToolbar}
            history={history}
            onCommand$={command$}
          />
        )}
        {(ui.error ||
          ui.saveState === "error" ||
          ui.saveState === "auth" ||
          ui.retrying ||
          ui.retainedRetry) && (
          <div q:slot="overlay" class="editor-error-space">
            {ui.error && ui.error !== ui.dismissedError && (
              <div class="editor-error" role="alert">
                <p tabIndex={0}>{ui.error}</p>
                <div class="editor-error-actions">
                  <button
                    type="button"
                    onClick$={() => {
                      ui.dismissedError = ui.error;
                    }}
                  >
                    閉じる
                  </button>
                </div>
              </div>
            )}
            <div class="editor-recovery-strip" role="group" aria-label="保存の操作">
              {ui.saveState === "auth" && (
                <a data-viewport-recovery="login" href="/auth/login" target="_blank" rel="noopener">
                  ログイン
                </a>
              )}
              {(ui.saveState === "error" ||
                ui.saveState === "auth" ||
                ui.retrying ||
                ui.retainedRetry) && (
                <button
                  type="button"
                  data-viewport-recovery="retry"
                  data-scroll-action="retry"
                  aria-disabled={ui.retrying || ui.retainedRetry ? "true" : undefined}
                  onClick$={(_, trigger) => retrySave$(trigger)}
                >
                  再試行
                </button>
              )}
            </div>
          </div>
        )}
      </VirtualKeyboardViewport>
      {props.canEdit !== false && (
        <ConfirmationDialog
          id="restore-backup"
          dialog={restoreDialog}
          title="この端末に未保存の写しがあります"
          subject={`${ui.restoreSavedAt} の写し`}
          description={
            ui.restoreStale
              ? "写しを残した後に、記事が別の場所で更新されています。復元すると、その更新を写しの内容で置き換えます。"
              : "前に保存できなかった編集です。復元して続けるか、写しを破棄して保存済みの内容で編集します。"
          }
          confirmLabel="復元"
          secondaryLabel="写しを破棄"
          busy={false}
          error=""
          onConfirm$={restoreBackup$}
          onSecondary$={discardBackup$}
        />
      )}
      {props.canEdit !== false && (
        <ConfirmationDialog
          id="publish"
          dialog={publishDialog}
          title={
            publishIntent.value === "published" ? "変更を公開に反映しますか" : "記事を公開しますか"
          }
          subject={ui.title || "無題"}
          description={
            publishIntent.value === "published"
              ? "読者に見える記事を、現在の編集内容に置き換えます。"
              : "記事が読者から見えるようになります。"
          }
          confirmLabel={publishIntent.value === "published" ? "公開に反映する" : "公開する"}
          busyStatus={publishIntent.value === "published" ? "更新処理中" : "公開処理中"}
          busy={publishBusy.value}
          error={publishError.value}
          onConfirm$={publish$}
        />
      )}
      {props.canEdit !== false && (
        <ConfirmationDialog
          id="unpublish"
          dialog={unpublishDialog}
          title="記事を非公開にしますか"
          subject={ui.title || "無題"}
          description="読者からは見えなくなります。内容は残り、あとで公開し直せます。"
          confirmLabel="非公開にする"
          busy={ui.publishing}
          error={unpublishError.value}
          onConfirm$={$(async () => {
            if (ui.publishing) return;
            unpublishError.value = "";
            ui.publishing = true;
            try {
              await saveDraft$("unpublish");
            } finally {
              ui.publishing = false;
            }
            if (ui.error) unpublishError.value = ui.error;
            else unpublishDialog.value?.close();
          })}
        />
      )}
    </ArticleStyleBoundary>
  );
});
