import { component$, sync$, type QRL, type Signal } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { EditorIcon, type EditorIconName } from "../atoms/editor-icon";
import type { EditorCommand } from "../editor/editor-controller";

/** 仕様 §7.1: この5つのアイコンボタンをこの順に置き、他は置かない。 */
const TOOLS: { icon: EditorIconName; label: string; command: EditorCommand }[] = [
  { icon: "undo", label: "元に戻す", command: { type: "undo" } },
  { icon: "redo", label: "やり直す", command: { type: "redo" } },
  { icon: "table", label: "表を挿入", command: { type: "palette", command: "table" } },
  {
    icon: "image",
    label: "画像をアップロード",
    command: { type: "palette", command: "upload-image" },
  },
  { icon: "link", label: "リンクを挿入", command: { type: "palette", command: "link" } },
];

/**
 * roving tabindex による WAI-ARIA のツールバーのキー操作。同期で処理し、Home/End と
 * 矢印キーがツールバーの裏の編集画面までスクロールさせないようにする。
 */
const rovingFocus = sync$((event: KeyboardEvent, toolbar: HTMLElement) => {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>(":scope > button"));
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
  }) => (
    <aside css={editorDockStyles} class="editor-dock" aria-label="記事編集ツール">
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
        {TOOLS.map((tool, index) => (
          <button
            key={tool.icon}
            type="button"
            title={tool.label}
            aria-label={tool.label}
            data-unavailable-reason={
              tool.icon === "undo" && !props.history.value.undo
                ? "元に戻せる変更はありません"
                : tool.icon === "redo" && !props.history.value.redo
                  ? "やり直せる変更はありません"
                  : undefined
            }
            aria-description={
              tool.icon === "undo" && !props.history.value.undo
                ? "元に戻せる変更はありません"
                : tool.icon === "redo" && !props.history.value.redo
                  ? "やり直せる変更はありません"
                  : undefined
            }
            aria-disabled={
              tool.icon === "undo" || tool.icon === "redo"
                ? !props.history.value[tool.icon]
                : undefined
            }
            tabIndex={index === 0 ? 0 : -1}
            // 表とリンクのポップオーバーの基準位置（command-palette.ts）。
            data-insert-table={tool.icon === "table" ? "" : undefined}
            data-insert-link={tool.icon === "link" ? "" : undefined}
            onClick$={(_, button) => {
              if (button.getAttribute("aria-disabled") !== "true")
                return props.onCommand$(tool.command);
            }}
          >
            <EditorIcon name={tool.icon} />
          </button>
        ))}
      </div>
    </aside>
  ),
);

const editorDockStyles = css`
  position: relative;
  box-sizing: border-box;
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

  &:has(.editor-formatting > button[data-unavailable-reason]:focus-visible)::before {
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

  &:has(.editor-formatting > button:first-child[aria-disabled="true"]:focus-visible)::before {
    content: "元に戻せる変更はありません";
  }

  &:has(.editor-formatting > button:nth-child(2)[aria-disabled="true"]:focus-visible)::before {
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
      height: calc(0.5rem + env(safe-area-inset-bottom));
    }
  }

  @media (pointer: coarse) {
    --editor-hit: 44px;
    --editor-action-height: 44px;
    &::after {
      height: env(safe-area-inset-bottom);
    }
  }

  /* スマートフォンでの紙の余白。ドックは上の指定で100vwいっぱいになる。 */
  @media (max-width: 600px) {
    --paper-inset: 1.5em;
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

  &.editor-dock--source .editor-formatting {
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
