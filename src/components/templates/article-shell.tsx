import { readArticleMetadata, writeArticleMetadata } from "../editor/article-metadata";
import { useNavigate } from "@qwik.dev/router";
import { observeArticleImages } from "../editor/article-image";
import { observeArticleAnnotations } from "../editor/article-annotations";
import { ArticleEditControls } from "~/components/molecules/article-edit-controls";
import {
  createDraftAutosaver,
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
  type DraftBackup,
} from "../editor/draft-backup";
import type { SaveIntent } from "~/server/posts";
import { StickyHeader } from "~/components/molecules/sticky-header";
import { BlogTopbar } from "~/components/molecules/topbar";
import {
  $,
  component$,
  noSerialize,
  RenderOnce,
  useConstant,
  useSignal,
  useStore,
  useTask$,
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

interface EditorUiState {
  mode: "view" | "loading" | "edit";
  editorReady: boolean;
  saving: boolean;
  publishing: boolean;
  saveState: AutosaveState;
  hasDraft: boolean;
  error: string;
  publishedAt: string;
  title: string;
  subtitle: string;
  description: string;
  tags: string[];
  status: "draft" | "published";
  alias: string;
  /** 端末に、サーバーの内容と異なる未保存の写しがある。 */
  restorable: boolean;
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
    enterView$: QRL<() => Promise<void>>;
    saveDraft$: QRL<(intent?: SaveIntent) => Promise<void>>;
    onSave$?: ArticleShellProps["onSave$"];
  }) => {
    const { ui, controller, formattingToolbar, editorMount } = props;
    useTask$(({ cleanup, track }) => {
      const ready = track(() => ui.editorReady);
      if (ready) cleanup(() => controller.value?.destroy());
    });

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
        if (!props.onSave$) return;
        const postId = props.postId;
        // Retain this article root: a queued unload save must not read the next route.
        const metadataRoot =
          (editorMount.value ?? document.querySelector("[data-editor-mount]"))?.closest(
            "main.paper",
          ) ?? null;
        const read = (): DraftSnapshot => ({
          ...readArticleMetadata(ui, metadataRoot),
          publishedAt: ui.publishedAt,
          body: controller.value?.getJSON() ?? props.initialContent,
          editingState: null,
          alias: ui.alias.trim(),
        });
        // IMEの変換中は送らない。compositionend が届かない場合に備え、更新の途絶えた変換は終わったとみなす。
        let composingSince = 0;
        const composing = () =>
          !!controller.value?.isComposing() ||
          (composingSince > 0 && Date.now() - composingSince < 15_000);
        const saver = createDraftAutosaver({
          initial: read(),
          read,
          busy: () => !!controller.value?.isBusy(),
          composing,
          online: () => navigator.onLine,
          save: (request) => props.onSave$!(request),
          state: (state, message) => {
            ui.saveState = state;
            ui.saving = state === "saving";
            ui.error = message ?? "";
            if (state === "error" || state === "auth") ui.publishing = false;
          },
          saved: (result, intent) => {
            if (intent !== "save") ui.publishing = false;
            ui.status = result.status;
            if (!ui.publishedAt && result.publishedAt)
              ui.publishedAt = result.publishedAt.slice(0, 10);
            ui.hasDraft = result.hasDraft;
            document.dispatchEvent(new Event("blog:article-saved"));
          },
          backup: postId
            ? (draft) => {
                // 復元を選ぶまでは以前の写しを上書きも削除もしない。
                if (ui.restorable) return;
                if (draft) writeDraftBackup(postId, props.version ?? "", draft);
                else clearDraftBackup(postId);
              }
            : undefined,
        });
        props.autosaver.value = noSerialize(saver);

        let candidate: DraftBackup | null = postId ? readDraftBackup(postId) : null;
        if (candidate && postId) {
          // 応答を失ったkeepalive等で、写しと同じ内容がすでに保存されていれば候補にしない。
          if (sameDraft(candidate.draft, read())) {
            clearDraftBackup(postId);
            candidate = null;
          } else ui.restorable = true;
        }
        props.backupActions.value = noSerialize({
          async restore() {
            const backup = candidate;
            if (!backup || !postId) return;
            if (ui.mode !== "edit") await props.enterEdit$();
            if (ui.mode !== "edit") return;
            let replaced = false;
            try {
              replaced = !!controller.value?.replaceDocument(backup.draft.body);
            } catch {
              replaced = false;
            }
            if (!replaced) {
              ui.error = "端末の写しの本文を復元できませんでした。写しは残しています。";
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
            candidate = null;
            ui.restorable = false;
            saver.touch();
          },
          discard() {
            if (postId) clearDraftBackup(postId);
            candidate = null;
            ui.restorable = false;
          },
        });

        const beforeUnload = (event: BeforeUnloadEvent) => {
          if (saver.dirty() || controller.value?.isBusy()) {
            event.preventDefault();
            event.returnValue = "";
          }
        };
        const leaving = () => saver.leave();
        const hidden = () => {
          if (document.visibilityState === "hidden") leaving();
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
          saver.leave();
          saver.dispose();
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

    // Metadata edits made through Qwik state (date, tags, WebMCP, restore) join the same schedule.
    const metadataSnapshot = useSignal<string>();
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
            save: $(async (intent: SaveIntent = "save") => {
              if (intent === "save") await props.enterView$();
              else await props.saveDraft$(intent);
            }),
            dirty: () => props.autosaver.value?.dirty() ?? false,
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

const articleBody = (html: string, elementRef: Signal<HTMLElement | undefined>) => (
  <RenderOnce>
    <article
      class="article-content"
      data-layout-key="article"
      data-editor-mount
      ref={elementRef}
      dangerouslySetInnerHTML={html}
    ></article>
  </RenderOnce>
);

type ArticleBodyProps = { html: string; elementRef: Signal<HTMLElement | undefined> };

const ArticleBody = component$((props: ArticleBodyProps) => {
  // After mounting, Tiptap owns this DOM; a re-render must not restore the SSR HTML.
  const html = useConstant(() => props.html);
  return articleBody(html, props.elementRef);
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
  const controller = useSignal<NoSerialize<EditorController>>();
  const autosaver = useSignal<NoSerialize<DraftAutosaver>>();
  const backupActions = useSignal<NoSerialize<BackupActions>>();
  const ui = useStore<EditorUiState>({
    mode: "view",
    editorReady: false,
    saving: false,
    publishing: false,
    saveState: "saved",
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
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!controller.value) {
          controller.value = noSerialize(createEditorController(loadEditorRuntime));
        }
        await controller.value?.enterEdit(mount, {
          content: props.initialContent ?? EMPTY_DOCUMENT,
          postId: props.postId,
          workingState: props.article.editingState,
          // The document stays in the editor; autosave only counts the edit and reads it when sending.
          onUpdate: () => autosaver.value?.touch(),
          onMathEdit: () => {},
        });
        ui.editorReady = true;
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

  const saveDraft$ = $(async (intent: SaveIntent = "save") => {
    try {
      ui.error = "";
      Object.assign(ui, readArticleMetadata(ui, editorMount.value?.closest("main.paper") ?? null));
      if (!autosaver.value) throw new Error("保存の準備中です。もう一度お試しください。");
      await autosaver.value.flush(intent);
    } catch (error) {
      ui.error = error instanceof Error ? error.message : "保存できませんでした。";
    }
  });
  const publish$ = $(async () => {
    if (ui.publishing || ui.mode === "loading") return;
    ui.publishing = true;
    try {
      await saveDraft$("publish");
    } finally {
      ui.publishing = false;
    }
  });
  const restoreBackup$ = $(() => backupActions.value?.restore());
  const discardBackup$ = $(() => backupActions.value?.discard());
  const enterView$ = $(async () => {
    if (!canSwitchToView(ui.mode) || ui.publishing) return;
    await saveDraft$();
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
              restorable={ui.restorable}
              onPublish$={publish$}
              onRetry$={$(() => saveDraft$())}
              onRestore$={restoreBackup$}
              onDiscard$={discardBackup$}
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
                restorable={ui.restorable}
                onPublish$={publish$}
                onRetry$={$(() => saveDraft$())}
                onRestore$={restoreBackup$}
                onDiscard$={discardBackup$}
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
            initialTitle={initialHeader.title}
            initialSubtitle={initialHeader.subtitle}
            initialDescription={initialHeader.description}
            initialTags={initialHeader.tags}
            subtitle={ui.subtitle}
            editable={ui.mode === "edit"}
            onPublicationToggle$={$(async () => {
              if (ui.publishing || ui.mode !== "edit") return;
              if (ui.status === "published" && window.confirm("この記事を非公開にしますか？")) {
                ui.publishing = true;
                try {
                  await saveDraft$("unpublish");
                } finally {
                  ui.publishing = false;
                }
              } else if (ui.status === "draft") await publish$();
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
            <ArticleBody key="article-body" html={props.initialHtml} elementRef={editorMount} />
          ) : (
            <ReaderArticleBody
              key="article-body"
              html={props.initialHtml}
              elementRef={editorMount}
            />
          )}
          <ArticleBodyObservers target={editorMount} />
          <BlogFooterContainer q:slot="footer" wide>
            <BlogFooter left={BLOG_NAME} right={presentation.footerRight} />
          </BlogFooterContainer>
        </BlogPaper>

        {ui.mode === "edit" && (
          <aside q:slot="bottom" class="editor-dock" aria-label="記事編集ツール">
            <div
              ref={formattingToolbar}
              class="editor-formatting"
              role="toolbar"
              aria-label="本文の書式"
              preventdefault:mousedown
              onMouseDown$={() => {}}
            >
              <button
                type="button"
                title="元に戻す"
                aria-label="元に戻す"
                onClick$={() => command$({ type: "undo" })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 5-5 5 5 5M4 10h10a6 6 0 0 1 0 12" />
                </svg>
              </button>
              <button
                type="button"
                title="やり直す"
                aria-label="やり直す"
                onClick$={() => command$({ type: "redo" })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m15 5 5 5-5 5M20 10H10a6 6 0 0 0 0 12" />
                </svg>
              </button>
              <button
                type="button"
                title="表を挿入"
                aria-label="表を挿入"
                data-insert-table
                onClick$={() => command$({ type: "palette", command: "table" })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18" />
                </svg>
              </button>
              <button
                type="button"
                title="画像をアップロード"
                aria-label="画像をアップロード"
                onClick$={() => command$({ type: "palette", command: "upload-image" })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 3h18v18H3zM3 17l6-6 5 5 3-3 4 4" />
                  <circle cx="16" cy="8" r="1.5" />
                </svg>
              </button>
              <button
                type="button"
                title="リンクを挿入"
                aria-label="リンクを挿入"
                data-insert-link
                onClick$={() => command$({ type: "palette", command: "link" })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="m10 13 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 1 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"
                    transform="translate(1 0)"
                  />
                </svg>
              </button>
            </div>
          </aside>
        )}
      </VirtualKeyboardViewport>

      {ui.error && (
        <p class="editor-error" role="alert">
          {ui.error}
        </p>
      )}
    </ArticleStyleBoundary>
  );
});
