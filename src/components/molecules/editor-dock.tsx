import {
  component$,
  sync$,
  useSignal,
  useVisibleTask$,
  type QRL,
  type Signal,
} from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { EditorIcon } from "../atoms/editor-icon";
import type { EditorCommand } from "../editor/editor-controller";
import {
  EDITOR_BODY_COMPOSITION_IDLE,
  EDITOR_BODY_TOOL_STATUS,
  EDITOR_PALETTE_OPEN,
  EDITOR_UPLOAD_POSITION,
} from "../editor/editor-events";

import {
  BODY_TOOL_COMPOSITION_REASON,
  BODY_TOOL_CONTEXT_REASON,
  MOBILE_FORMAT_TOOLS,
  MOBILE_INSERT_TOOLS,
} from "../editor/mobile-editor-tools";

const HISTORY_TOOLS = [
  { icon: "undo", label: "元に戻す", unavailable: "元に戻せる変更はありません" },
  { icon: "redo", label: "やり直す", unavailable: "やり直せる変更はありません" },
] as const;

const INSERT_TOOLS = [
  { icon: "table", label: "表を挿入", command: "table" },
  { icon: "image", label: "画像をアップロード", command: "upload-image" },
  { icon: "link", label: "リンクを挿入", command: "link" },
] as const;

/**
 * roving tabindex による WAI-ARIA のツールバーのキー操作。同期で処理し、Home/End と
 * 矢印キーがツールバーの裏の編集画面までスクロールさせないようにする。
 */
const rovingFocus = sync$((event: KeyboardEvent, toolbar: HTMLElement) => {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>(":scope > button")).filter(
    (button) => button.getClientRects().length,
  );
  const current = buttons.findIndex((button) => button === document.activeElement);
  if (current < 0) return;
  event.preventDefault();
  const last = buttons.length - 1;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? last
        : event.key === "ArrowLeft"
          ? (current + last) % buttons.length
          : (current + 1) % buttons.length;
  buttons.forEach((button, index) => (button.tabIndex = index === next ? 0 : -1));
  buttons[next].focus({ preventScroll: true });
});

/** focusがどの経路で来ても、focusされたボタンが唯一のタブ停止位置になる。 */
const keepTabStop = sync$((event: FocusEvent, toolbar: HTMLElement) => {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || target.parentElement !== toolbar) return;
  toolbar
    .querySelectorAll<HTMLButtonElement>(":scope > button")
    .forEach((button) => (button.tabIndex = button === target ? 0 : -1));
});

/**
 * 下部の編集ドック。数式・Mermaidのソース編集はその場でツールバーを置き換える
 * （編集ランタイムが `editor-dock--source` を付ける）。
 */
export const EditorDock = component$(
  (props: {
    toolbarRef: Signal<HTMLElement | undefined>;
    history: Signal<{ undo: boolean; redo: boolean }>;
    onCommand$: QRL<(command: EditorCommand) => unknown>;
  }) => {
    const dockRef = useSignal<HTMLElement>();
    const toggleRef = useSignal<HTMLButtonElement>();
    const insertRef = useSignal<HTMLElement>();
    const formatRef = useSignal<HTMLElement>();
    const formatToggleRef = useSignal<HTMLButtonElement>();
    const contextStatus = useSignal<HTMLElement>();
    const bodyToolBlock = useSignal("");

    // The dock exists only while editing; use native listeners so a pointer action does
    // not move editor focus between the disclosure click and the editor's insert handler.
    // eslint-disable-next-line qwik/no-use-visible-task
    useVisibleTask$(
      ({ cleanup }) => {
        const dock = dockRef.value;
        if (
          !dock ||
          !toggleRef.value ||
          !insertRef.value ||
          !formatRef.value ||
          !formatToggleRef.value
        )
          return;
        const insertToggle = toggleRef.value;
        const insertPanel = insertRef.value;
        const formatToggle = formatToggleRef.value;
        const formatPanel = formatRef.value;
        let toggle = insertToggle;
        let insert = insertPanel;
        const items = () => Array.from(insert.querySelectorAll<HTMLButtonElement>("button"));
        const viewport = dock.closest<HTMLElement>("[data-virtual-keyboard-viewport]");
        const sticky = viewport?.querySelector<HTMLElement>("[data-scroll-header]");
        const article = dock.closest("[data-qstyle-boundary]");
        const visual = window.visualViewport;
        const fitMenu = () => {
          if (insert.hidden || !viewport) return true;
          const gap = 8;
          const root = dock.getBoundingClientRect();
          const top = visual?.offsetTop ?? 0;
          const bottom = top + (visual?.height ?? window.innerHeight);
          const left = visual?.offsetLeft ?? 0;
          const right = left + (visual?.width ?? window.innerWidth);
          const headerHeight = viewport.hasAttribute("data-scrolled")
            ? (sticky?.offsetHeight ?? 0)
            : 0;
          const row = items()[0];
          if (!row) return false;
          const minPane = row.offsetHeight + insert.offsetHeight - insert.clientHeight;
          const recovery = article?.querySelector<HTMLElement>(".document-upload-status");
          const notice = recovery?.getBoundingClientRect();
          const panned =
            left > 0 || right < window.innerWidth - 1 || top > 0 || bottom < window.innerHeight - 1;
          if (panned) {
            const menuRight = Math.min(root.right - gap, right - gap);
            insert.style.right = `${Math.max(gap, root.right - menuRight)}px`;
            insert.style.maxInlineSize = `${Math.max(0, menuRight - Math.max(root.left, left + gap))}px`;
          } else {
            insert.style.removeProperty("right");
            insert.style.removeProperty("max-inline-size");
          }
          const panel = insert.getBoundingClientRect();
          const overlapsNoticeX =
            !!notice && panel.left < notice.right + gap && panel.right > notice.left - gap;
          const limit = Math.min(root.top, bottom, overlapsNoticeX ? notice.top : bottom);
          const lift = Math.max(0, root.top - limit);
          insert.style.setProperty("--editor-menu-lift", `${lift}px`);
          if (panned || lift) {
            const available = limit - top - 2 * gap;
            if (available < minPane && overlapsNoticeX) {
              const keyboard = insert.contains(document.activeElement);
              close();
              toggle.setAttribute(
                "aria-description",
                toggle === formatToggle
                  ? "画像の通知を閉じると書式を選べます"
                  : "画像の通知を閉じると挿入できます",
              );
              if (keyboard) recovery?.querySelector("button")?.focus({ preventScroll: true });
              return false;
            }
            insert.style.setProperty("--editor-menu-visible-cap", `${Math.max(0, available)}px`);
          } else {
            insert.style.removeProperty("--editor-menu-visible-cap");
          }
          toggle.removeAttribute("aria-description");
          const space =
            Math.min(viewport.clientHeight - dock.offsetHeight, limit - top) - headerHeight;
          insert.toggleAttribute("data-overlay-header", headerHeight > 0 && space < minPane);
          return true;
        };
        const fitObserver = new ResizeObserver(fitMenu);
        if (viewport) fitObserver.observe(viewport);
        if (sticky) fitObserver.observe(sticky);
        fitObserver.observe(dock);
        const focusItem = (item: HTMLButtonElement | undefined) => {
          if (!item) return;
          item.focus({ preventScroll: true });
          const menuTop = insert.getBoundingClientRect().top + insert.clientTop;
          const menuBottom = menuTop + insert.clientHeight;
          const { top, bottom } = item.getBoundingClientRect();
          if (top < menuTop) insert.scrollTop += top - menuTop;
          else if (bottom > menuBottom) insert.scrollTop += bottom - menuBottom;
        };
        const clearMenuReason = () => {
          const reason = insert.querySelector<HTMLElement>("[data-toolbar-reason]:not([hidden])");
          if (reason) reason.hidden = true;
        };
        const close = (restoreFocus = false) => {
          if (insert.hidden) return;
          if (restoreFocus) toggle.focus({ preventScroll: true });
          insert.hidden = true;
          clearMenuReason();
          insert.removeAttribute("data-overlay-header");
          toggle.setAttribute("aria-expanded", "false");
        };
        const open = (focusFirst: boolean) => {
          viewport?.dispatchEvent(new Event(EDITOR_BODY_TOOL_STATUS));
          insert.hidden = false;
          toggle.setAttribute("aria-expanded", "true");
          if (fitMenu() && focusFirst) focusItem(items()[0]);
        };
        const inside = (target: EventTarget | null) =>
          target instanceof Node &&
          (insert.contains(target) ||
            insertToggle.contains(target) ||
            formatToggle.contains(target) ||
            (target instanceof Element &&
              !!target.closest(".document-upload-status") &&
              !!article?.contains(target)));
        const paletteOpening = () => close();
        let pointerActivation = false;
        const clearPointerActivation = () => {
          pointerActivation = false;
        };
        const preserveToggleFocus = (event: Event) => {
          pointerActivation = true;
          // iOS can blur the editing host during compatibility mousedown even if
          // pointerdown was canceled. Leave the click and native touch scrolling intact.
          event.preventDefault();
        };
        const clickToggle = (event: Event) => {
          if (!(event instanceof MouseEvent)) return;
          const byPointer =
            pointerActivation ||
            (event instanceof PointerEvent && !!event.pointerType) ||
            event.detail > 0;
          clearPointerActivation();
          const nextToggle = event.currentTarget === formatToggle ? formatToggle : insertToggle;
          if (nextToggle === toggle && !insert.hidden) {
            close();
            return;
          }
          close();
          toggle = nextToggle;
          insert = toggle === insertToggle ? insertPanel : formatPanel;
          open(!byPointer);
        };
        const clickItem = (event: Event) => {
          if (!(event.target instanceof Element)) return;
          const control = event.target.closest("[data-toolbar-insert]");
          if (!(control instanceof HTMLButtonElement)) return;
          if (control.getAttribute("aria-disabled") === "true") {
            const reason = control.querySelector<HTMLElement>("[data-toolbar-reason]");
            clearMenuReason();
            if (reason?.textContent) {
              reason.hidden = false;
              const menuEnd =
                insert.getBoundingClientRect().top + insert.clientTop + insert.clientHeight;
              if (reason.getBoundingClientRect().bottom > menuEnd)
                insert.scrollTop += reason.getBoundingClientRect().bottom - menuEnd;
            }
            return;
          }
          close(insert.contains(document.activeElement));
        };
        let focusedDockButton: HTMLButtonElement | undefined;
        const visible = (button: HTMLElement) => button.getClientRects().length > 0;
        const setBodyToolBlock = (reason: string) => {
          if (reason === bodyToolBlock.value) return;
          bodyToolBlock.value = reason;
          if (reason) dock.setAttribute("data-body-tool-block", reason);
          else dock.removeAttribute("data-body-tool-block");
          if (contextStatus.value) contextStatus.value.textContent = "";
          close();
          viewport?.dispatchEvent(new Event(EDITOR_BODY_TOOL_STATUS));
        };
        const bodyHost = (target: EventTarget | null) =>
          target instanceof Element && target.closest('.ProseMirror[contenteditable="true"]');
        const compositionStarted = (event: Event) => {
          if (bodyHost(event.target)) setBodyToolBlock(BODY_TOOL_COMPOSITION_REASON);
        };
        const clearCompositionBlock = () => {
          if (bodyToolBlock.value === BODY_TOOL_COMPOSITION_REASON) setBodyToolBlock("");
        };
        const compositionEnded = (event: Event) => {
          if (bodyHost(event.target)) clearCompositionBlock();
        };
        const trackWritingContext = (target: EventTarget | null) => {
          if (!(target instanceof Element) || !viewport?.contains(target)) return;
          const isMetadata = !!target.closest(
            '[data-article-field][contenteditable="true"], .article-date-input',
          );
          if (isMetadata) setBodyToolBlock(BODY_TOOL_CONTEXT_REASON);
          else if (bodyHost(target) && bodyToolBlock.value !== BODY_TOOL_COMPOSITION_REASON)
            setBodyToolBlock("");
        };
        const blockBodyAction = (event: Event) => {
          if (!bodyToolBlock.value || !(event.target instanceof Element)) return;
          const control = event.target.closest("button");
          if (!control?.closest(".editor-formatting, .editor-insert-menu")) return;
          if (contextStatus.value) contextStatus.value.textContent = bodyToolBlock.value;
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        const focusEntered = (event: FocusEvent) => {
          const target = event.target;
          // Tab can move through the toolbar from either editor. Only another writing
          // field changes the owner; a toolbar button is not a new body selection.
          trackWritingContext(target);
          if (target instanceof HTMLButtonElement && dock.contains(target))
            focusedDockButton = target;
          else if (target !== document.body || !focusedDockButton || visible(focusedDockButton))
            focusedDockButton = undefined;
          if (!inside(target)) close();
        };
        const focusLeft = (event: FocusEvent) => {
          // Browsers can blur an element hidden by the new CSS before matchMedia fires.
          // Keep that button as a repair target, but forget a deliberate blur.
          if (focusedDockButton && event.target === focusedDockButton && visible(focusedDockButton))
            focusedDockButton = undefined;
        };
        const dismissOutside = (event: PointerEvent) => {
          pointerActivation =
            event.target instanceof Node &&
            (insertToggle.contains(event.target) || formatToggle.contains(event.target));
          if (!(event.target instanceof Node) || !dock.contains(event.target)) {
            focusedDockButton = undefined;
            if (contextStatus.value) contextStatus.value.textContent = "";
          }
          if (!inside(event.target)) close();
        };
        const keydown = (event: KeyboardEvent) => {
          clearPointerActivation();
          if (insert.hidden || event.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(insert.contains(document.activeElement));
            return;
          }
          const index = items().findIndex((item) => item === document.activeElement);
          if (index < 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items().length - 1
                : (index + (event.key === "ArrowDown" ? 1 : items().length - 1)) % items().length;
          focusItem(items()[next]);
        };
        const preserveSelection = (event: Event) => event.preventDefault();
        const narrow = window.matchMedia("(max-width: 600px)");
        const changeWidth = () => {
          const active = document.activeElement;
          const losing =
            active === document.body || (active && dock.contains(active))
              ? focusedDockButton
              : undefined;
          const choice = losing?.dataset.toolbarInsert;
          const lostInMenu = !!losing && insert.contains(losing);
          close();
          const buttons = [
            ...(props.toolbarRef.value?.querySelectorAll<HTMLButtonElement>(":scope > button") ??
              []),
          ];
          const usable = buttons.filter(visible);
          const insertButtons = usable.filter((button) =>
            button.hasAttribute("data-toolbar-insert"),
          );
          const counterpart =
            losing &&
            (lostInMenu || !visible(losing)) &&
            (narrow.matches
              ? usable.find((button) => button === insertToggle)
              : (insertButtons.find((button) => button.dataset.toolbarInsert === choice) ??
                insertButtons[0]));
          const stop = counterpart || usable.find((button) => button.tabIndex === 0) || usable[0];
          for (const button of buttons) button.tabIndex = button === stop ? 0 : -1;
          if (counterpart) counterpart.focus({ preventScroll: true });
        };
        for (const element of [insertToggle, formatToggle])
          element.addEventListener("mousedown", preserveToggleFocus);
        for (const element of [insertToggle, formatToggle])
          element.addEventListener("click", clickToggle);
        document.addEventListener("pointercancel", clearPointerActivation);
        dock.querySelector("[data-bold-toggle]")?.addEventListener("mousedown", preserveSelection);
        for (const element of [insertPanel, formatPanel])
          element.addEventListener("click", clickItem);
        for (const element of [insertPanel, formatPanel])
          element.addEventListener("mousedown", preserveSelection);
        document.addEventListener("pointerdown", dismissOutside);
        document.addEventListener("focusin", focusEntered);
        dock.addEventListener("click", blockBodyAction, true);
        trackWritingContext(document.activeElement);
        viewport?.addEventListener("compositionstart", compositionStarted, true);
        viewport?.addEventListener("compositionend", compositionEnded);
        viewport?.addEventListener(EDITOR_BODY_COMPOSITION_IDLE, clearCompositionBlock);
        viewport?.addEventListener("focusout", compositionEnded);
        dock.addEventListener("focusout", focusLeft);
        document.addEventListener("keydown", keydown, true);
        narrow.addEventListener("change", changeWidth);
        const recoveryMoved = () => {
          if (bodyToolBlock.value) return;
          if (insert.hidden) {
            insertToggle.removeAttribute("aria-description");
            formatToggle.removeAttribute("aria-description");
          } else fitMenu();
        };
        viewport?.addEventListener(EDITOR_PALETTE_OPEN, paletteOpening);
        viewport?.addEventListener(EDITOR_UPLOAD_POSITION, recoveryMoved);
        viewport?.addEventListener("scroll", fitMenu, { passive: true });
        visual?.addEventListener("resize", fitMenu);
        visual?.addEventListener("scroll", fitMenu);
        cleanup(() => {
          fitObserver.disconnect();
          viewport?.removeEventListener("scroll", fitMenu);
          viewport?.removeEventListener(EDITOR_UPLOAD_POSITION, recoveryMoved);
          visual?.removeEventListener("resize", fitMenu);
          visual?.removeEventListener("scroll", fitMenu);
          for (const element of [insertToggle, formatToggle])
            element.removeEventListener("mousedown", preserveToggleFocus);
          for (const element of [insertToggle, formatToggle])
            element.removeEventListener("click", clickToggle);
          document.removeEventListener("pointercancel", clearPointerActivation);
          dock
            .querySelector("[data-bold-toggle]")
            ?.removeEventListener("mousedown", preserveSelection);
          for (const element of [insertPanel, formatPanel])
            element.removeEventListener("click", clickItem);
          for (const element of [insertPanel, formatPanel])
            element.removeEventListener("mousedown", preserveSelection);
          document.removeEventListener("pointerdown", dismissOutside);
          document.removeEventListener("focusin", focusEntered);
          dock.removeEventListener("click", blockBodyAction, true);
          viewport?.removeEventListener("compositionstart", compositionStarted, true);
          viewport?.removeEventListener("compositionend", compositionEnded);
          viewport?.removeEventListener(EDITOR_BODY_COMPOSITION_IDLE, clearCompositionBlock);
          viewport?.removeEventListener("focusout", compositionEnded);
          dock.removeEventListener("focusout", focusLeft);
          document.removeEventListener("keydown", keydown, true);
          narrow.removeEventListener("change", changeWidth);
          viewport?.removeEventListener(EDITOR_PALETTE_OPEN, paletteOpening);
        });
      },
      { strategy: "document-ready" },
    );

    return (
      <aside ref={dockRef} css={editorDockStyles} class="editor-dock" aria-label="記事編集ツール">
        <p ref={contextStatus} class="editor-dock-context-status" role="status" />
        <div
          ref={props.toolbarRef}
          class="editor-formatting"
          role="toolbar"
          aria-label="本文の書式"
          aria-orientation="horizontal"
          // キャレットを本文に残す。ツールバーのクリックでfocusを奪わない。
          preventdefault:mousedown
          onMouseDown$={() => {}}
          onKeyDown$={rovingFocus}
          onFocusIn$={keepTabStop}
        >
          {HISTORY_TOOLS.map((tool, index) => (
            <button
              key={tool.icon}
              type="button"
              title={tool.label}
              aria-label={tool.label}
              data-unavailable-reason={
                !props.history.value[tool.icon] ? tool.unavailable : undefined
              }
              aria-description={
                bodyToolBlock.value ||
                (!props.history.value[tool.icon] ? tool.unavailable : undefined)
              }
              aria-disabled={!!bodyToolBlock.value || !props.history.value[tool.icon]}
              tabIndex={index === 0 ? 0 : -1}
              onClick$={() => {
                if (!bodyToolBlock.value && props.history.value[tool.icon])
                  return props.onCommand$({ type: tool.icon });
              }}
            >
              <EditorIcon name={tool.icon} />
            </button>
          ))}
          {INSERT_TOOLS.map((tool) => (
            <button
              key={tool.icon}
              class="editor-insert-direct"
              type="button"
              title={tool.label}
              aria-label={tool.label}
              tabIndex={-1}
              data-toolbar-insert={tool.command}
            >
              <EditorIcon name={tool.icon} />
            </button>
          ))}
          <button
            type="button"
            class="editor-mobile-format"
            aria-pressed="false"
            data-toolbar-insert="bold"
            data-bold-toggle
            tabIndex={-1}
          >
            太字
          </button>
          <button
            ref={formatToggleRef}
            type="button"
            class="editor-insert-toggle editor-format-toggle"
            aria-expanded="false"
            aria-controls="editor-format-actions"
            aria-disabled={!!bodyToolBlock.value}
            aria-description={bodyToolBlock.value || undefined}
            tabIndex={-1}
          >
            書式
          </button>
          <button
            ref={toggleRef}
            type="button"
            class="editor-insert-toggle"
            aria-expanded="false"
            aria-controls="editor-insert-actions"
            aria-disabled={!!bodyToolBlock.value}
            aria-description={bodyToolBlock.value || undefined}
            data-toolbar-insert-anchor
            tabIndex={-1}
          >
            <EditorIcon name="plus" />
            挿入
          </button>
        </div>
        <div
          ref={insertRef}
          id="editor-insert-actions"
          class="editor-insert-menu"
          role="group"
          aria-label="挿入"
          hidden
        >
          {INSERT_TOOLS.map((tool) => (
            <button key={tool.icon} type="button" data-toolbar-insert={tool.command}>
              <EditorIcon name={tool.icon} />
              {tool.label}
              <span data-toolbar-reason hidden aria-hidden="true" />
            </button>
          ))}
          {MOBILE_INSERT_TOOLS.map((tool) => (
            <button key={tool.command} type="button" data-toolbar-insert={tool.command}>
              {tool.label}
              <span data-toolbar-reason hidden aria-hidden="true" />
            </button>
          ))}
        </div>
        <div
          ref={formatRef}
          id="editor-format-actions"
          class="editor-insert-menu"
          role="group"
          aria-label="書式"
          hidden
        >
          {MOBILE_FORMAT_TOOLS.map((tool) => (
            <button key={tool.command} type="button" data-toolbar-insert={tool.command}>
              {tool.label}
              <span data-toolbar-reason hidden aria-hidden="true" />
            </button>
          ))}
        </div>
      </aside>
    );
  },
);

const editorDockStyles = css`
  position: relative;
  box-sizing: border-box;
  --editor-dock-safe-bottom: env(safe-area-inset-bottom);
  width: min(var(--paper-measure), 100vw);
  max-height: min(52vh, 420px);
  margin-inline: auto;
  overflow: visible;
  color: var(--ink);
  -webkit-text-fill-color: currentcolor;
  background: color-mix(in srgb, var(--paper) 80%, var(--paper-deep));
  border-top: 1px solid color-mix(in srgb, var(--ink) 24%, var(--paper));
  font-family: var(--sans);
  text-align: start;

  & .editor-dock-context-status:empty {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    clip-path: inset(50%);
    overflow: hidden;
  }

  & .editor-dock-context-status:not(:empty) {
    position: absolute;
    inset-block-end: calc(100% + 8px);
    inset-inline-start: var(--paper-inset);
    z-index: 3;
    margin: 0;
    padding: 4px 8px;
    color: var(--ink);
    border: 1px solid var(--line-soft);
    background: var(--paper);
    font: var(--small-size) / 1.4 var(--sans);
    pointer-events: none;
  }

  &:not([data-body-tool-block]):has(
      .editor-formatting > button[data-unavailable-reason]:focus-visible
    )::before {
    position: absolute;
    inset-block-end: calc(100% + 8px);
    inset-inline-start: var(--paper-inset);
    z-index: 2;
    padding: 4px 8px;
    color: var(--ink);
    border: 1px solid var(--line-soft);
    background: var(--paper);
    font: var(--small-size) / 1.4 var(--sans);
    pointer-events: none;
  }

  &:not([data-body-tool-block]):has(
      .editor-formatting > button:first-child[aria-disabled="true"]:focus-visible
    )::before {
    content: "元に戻せる変更はありません";
  }

  &:not([data-body-tool-block]):has(
      .editor-formatting > button:nth-child(2)[aria-disabled="true"]:focus-visible
    )::before {
    content: "やり直せる変更はありません";
    inset-inline-start: clamp(8px, calc(25% - 42px), calc(100% - 12rem));
  }

  /* キーボードとホームインジケーターはこの余白の下にある。 */
  &::after {
    content: "";
    display: block;
  }

  /* 「& *」にしない。ソース編集のプレビューは記事のボックスモデルを保つ。 */
  & button {
    box-sizing: border-box;
    margin: 0;
    color: inherit;
    border: 0;
    border-radius: 0;
    background: transparent;
    /* 個別指定だけを使う。qstyleは一括指定を個別指定の後へ並べ替えることがある。 */
    font-family: inherit;
    font-size: var(--small-size);
    font-weight: inherit;
    line-height: 1.3;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  & button:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: -2px;
  }

  & button:disabled {
    cursor: wait;
    opacity: 0.48;
  }

  /* 本文と同じ幅と余白で、ボタンを等間隔に並べる。 */
  & .editor-formatting {
    position: relative;
    box-sizing: border-box;
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: min(var(--content-measure), calc(100% - 2 * var(--paper-inset)));
    margin-inline: auto;
    padding: 0;
    overflow-x: auto;
    overflow-y: hidden;
    border-bottom: 1px solid color-mix(in srgb, var(--ink) 14%, transparent);
  }

  /* 等間隔のまま、履歴と挿入の境だけを空いている場所で区切る。 */
  & .editor-formatting::before {
    content: "";
    position: absolute;
    inset-block: 9px;
    inset-inline-start: calc(37.5% + var(--editor-hit) / 8);
    border-inline-start: 1px solid color-mix(in srgb, var(--ink) 24%, var(--paper));
    pointer-events: none;
  }

  /* グリフは18pxのまま、当たり判定だけをポインターに合わせて広げる。 */
  & .editor-formatting > button {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: var(--editor-hit);
    block-size: var(--editor-hit);
    padding: 0;
  }

  & .editor-formatting > button:focus-visible {
    background: var(--link-hover-bg);
  }

  & .editor-formatting > button[aria-disabled="true"] {
    cursor: default;
    color: var(--muted);
    opacity: 0.56;
  }

  & .editor-formatting > button[aria-disabled="true"]:focus-visible {
    color: var(--muted);
    opacity: 1;
    outline: 1px dashed var(--muted);
    background: transparent;
  }

  & .editor-formatting > button[aria-disabled="true"]:focus-visible svg {
    opacity: 0.56;
  }

  & .editor-formatting > button:not([aria-disabled="true"]):active,
  & .render-source-actions button:not([type="submit"]):not(:disabled):active {
    background: var(--highlight);
  }

  & .editor-insert-menu {
    position: absolute;
    z-index: 2;
    --editor-menu-free-height: calc(
      100 * var(--virtual-keyboard-svh, 1svh) -
        var(
          --virtual-keyboard-bottom-height,
          calc(var(--editor-hit) + var(--editor-dock-safe-bottom) + 2px)
        ) -
        var(--editor-menu-top-clearance, 0px)
    );
    /* Keep a 44px choice plus borders when possible, even if both decorative gaps must shrink. */
    --editor-menu-bottom-gap: clamp(0px, calc(var(--editor-menu-free-height) - 46px), 8px);
    --editor-menu-top-gap: clamp(
      0px,
      calc(var(--editor-menu-free-height) - 46px - var(--editor-menu-bottom-gap)),
      8px
    );
    inset-block-end: calc(100% + var(--editor-menu-bottom-gap) + var(--editor-menu-lift, 0px));
    inset-inline-end: var(--paper-inset);
    inline-size: var(--compact-insert-menu-size);
    max-inline-size: calc(100% - 2 * var(--paper-inset));
    box-sizing: border-box;
    max-block-size: min(
      var(--editor-menu-visible-cap, 100svh),
      max(
        0px,
        calc(
          var(--editor-menu-free-height) - var(--editor-menu-bottom-gap) -
            var(--editor-menu-top-gap)
        )
      )
    );
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--line-soft);
    background: var(--paper);
  }

  & .editor-insert-menu > button {
    display: flex;
    align-items: center;
    gap: 8px;
    inline-size: 100%;
    min-block-size: 44px;
    padding: 4px 12px;
    text-align: start;
  }

  & .editor-insert-menu > button[aria-disabled="true"] {
    color: var(--muted);
    cursor: default;
  }

  & .editor-insert-menu > button:has(> [data-toolbar-reason]:not([hidden])) {
    flex-wrap: wrap;
    row-gap: 3px;
  }

  & .editor-insert-menu [data-toolbar-reason]:not([hidden]) {
    display: block;
    flex-basis: 100%;
    color: var(--ink);
    font-size: 0.85em;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  & .editor-insert-menu > button + button {
    border-block-start: 1px solid var(--line-soft);
  }

  & .editor-mobile-format {
    position: relative;
  }

  & .editor-mobile-format:is([aria-pressed="true"], [aria-pressed="mixed"])::after {
    content: "";
    position: absolute;
    inset-block-end: 5px;
    inset-inline-start: calc(50% - 8px);
    inline-size: 16px;
    border-block-end: 2px var(--editor-mark-indicator-style, solid) currentColor;
    pointer-events: none;
  }

  & .editor-mobile-format[aria-pressed="mixed"] {
    --editor-mark-indicator-style: dashed;
  }

  & .editor-mobile-format[aria-pressed="true"],
  & .editor-mobile-format[aria-pressed="mixed"],
  & .editor-insert-menu > button:active,
  & .editor-insert-toggle[aria-expanded="true"] {
    background: var(--link-hover-bg);
  }

  @media (width > 600px) {
    & .editor-formatting > .editor-insert-toggle,
    & .editor-formatting > .editor-mobile-format,
    & .editor-insert-menu {
      display: none;
    }
  }

  /* メディアクエリごとにブロックは1つ。qstyleは繰り返したクエリの最後のブロックしか残さない。 */
  @media (hover: hover) {
    & button:not([aria-disabled="true"]):hover {
      color: var(--link);
    }
    & .editor-formatting > button:hover:not(:active):not([aria-disabled="true"]) {
      background: var(--link-hover-bg);
    }
    & .render-source-actions button[type="submit"]:not(:disabled):hover {
      color: var(--paper-bright);
      background: var(--link);
    }
  }

  @media (pointer: fine), (pointer: none) {
    --editor-hit: 36px;
    --editor-action-height: 32px;
    &::after {
      height: calc(0.5rem + var(--editor-dock-safe-bottom));
    }
  }

  @media (pointer: coarse) {
    --editor-hit: 44px;
    --editor-action-height: 44px;
    &::after {
      height: var(--editor-dock-safe-bottom);
    }
  }

  /* スマートフォンでの紙の余白。ドックは上の指定で100vwいっぱいになる。 */
  @media (max-width: 600px) {
    --paper-inset: 1.5em;

    & .editor-formatting {
      justify-content: flex-start;
    }

    & .editor-formatting::before,
    & .editor-formatting > .editor-insert-direct {
      display: none;
    }

    & .editor-formatting > .editor-mobile-format {
      min-inline-size: 44px;
      min-block-size: 44px;
    }

    & .editor-formatting > .editor-format-toggle {
      margin-inline-start: auto;
    }

    & .editor-formatting > .editor-insert-toggle {
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 5px;
      inline-size: auto;
      min-inline-size: 44px;
      min-block-size: 44px;
      padding-inline: 10px;
      border-inline-start: 1px solid var(--line-soft);
      white-space: nowrap;
    }
  }

  /* ─────────────────────────────
       ソース編集（数式・Mermaid）
       ───────────────────────────── */

  &.editor-dock--source {
    display: flex;
    flex-direction: column;
    max-height: calc(100 * var(--virtual-keyboard-svh, 1svh) - 32px);
    background: var(--paper);
  }

  &.editor-dock--source .editor-formatting,
  &.editor-dock--source .editor-insert-menu {
    display: none;
  }

  & .render-source-dialog {
    position: static;
    flex: 0 1 auto;
    display: flex;
    flex-direction: column;
    gap: 0;
    width: min(var(--render-article-width), 100%);
    max-width: none;
    min-height: 0;
    max-height: none;
    margin-block: 0;
    margin-inline-start: var(--render-article-inline-start, 0px);
    margin-inline-end: 0;
    padding: 0;
    overflow: hidden;
    border: 0;
    background: transparent;
    color: var(--ink);
  }

  & .render-source-dialog:not([open]) {
    display: none;
  }

  & .render-source-panel {
    flex: 0 0 auto;
    width: 100%;
    min-height: 0;
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: var(--paper);
    border: 0;
  }

  & .render-source-panel pre[data-blog-surface="code"] {
    margin: 0;
    padding-top: 34px;
    padding-bottom: 15px;
  }

  & [data-blog-role="source-code"] .hljs-operator {
    color: var(--syn-purple);
    -webkit-text-fill-color: var(--syn-purple);
  }

  & .render-source-surface {
    position: relative;
    height: clamp(64px, 14svh, 120px);
  }

  & .render-source-surface code,
  & .render-source-surface textarea {
    box-sizing: border-box;
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    min-height: 0;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    font: inherit;
    letter-spacing: normal;
    white-space: pre;
    overflow: auto;
    tab-size: 2;
  }

  & .render-source-surface code {
    pointer-events: none;
    scrollbar-width: none;
  }

  & .render-source-surface textarea {
    resize: none;
    background: transparent;
    color: transparent;
    -webkit-text-fill-color: transparent;
    caret-color: var(--syn-text);
    outline: none;
  }

  & .render-source-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0;
    margin-top: 8px;
    border-top: 1px solid var(--line-soft);
  }

  & .render-source-actions button {
    min-width: 80px;
    min-height: var(--editor-action-height);
    padding: 0 12px;
    border-left: 1px solid var(--line-soft);
  }

  & .render-source-actions button[type="submit"] {
    color: var(--paper-bright);
    -webkit-text-fill-color: var(--paper-bright);
    background: var(--ink);
  }
`;
