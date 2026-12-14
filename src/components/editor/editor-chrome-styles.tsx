import { Slot, component$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

/*
 * 遅延ロードする編集ランタイムが素のDOMで作る編集部品: スラッシュと Mod+/ の
 * コマンド候補（command-palette.ts）、その挿入ポップオーバーとフォームダイアログ、
 * 表の行・列ハンドル（table-controls.ts）、不可視文字の記号、アップロード状態、
 * シェルのエラー通知。
 *
 * qstyleはQwikの外で作られたDOMにスコープを付けられないため、この境界が記事の
 * ダイアログの置き場を包み、上からスコープする。ここの指定はどれも記事のレイアウトに
 * 参加しない（すべて fixed か absolute）。
 *
 * ここの操作要素に共通の寸法:
 * - --chrome-control: マウス・ペンでは32px、タッチでは44px（当たり判定）。
 * - --chrome-field-size: マウスでは補助文字サイズ、タッチでは本文サイズ。iOSが
 *   入力欄のfocusで画面を拡大しないようにする。
 */
const editorChromeStyles = css`
  display: contents;
  --compact-insert-menu-size: min(11rem, 45vw);

  & .editor-error,
  & .document-command-dialog,
  & .document-command-suggestions,
  & .document-upload-status,
  & .table-controls {
    --chrome-shadow: color-mix(in srgb, var(--ink) 14%, transparent);
    --chrome-focus: 2px solid var(--red);
  }

  /* メディアクエリごとにブロックは1つ。qstyleは繰り返したクエリの最後のブロックしか残さない。 */
  @media (pointer: fine), (pointer: none) {
    & .editor-error,
    & .document-command-dialog,
    & .document-command-suggestions,
    & .document-upload-status,
    & .table-controls {
      --chrome-control: 32px;
      --chrome-field-size: var(--small-size);
    }
    & .table-handle::after {
      inset: -6px;
    }
  }

  /* タッチのハンドル。軸方向は44pxで、行の高さ・列の幅（table-controls.ts が測る
     --table-handle-span）で制限し、隣のハンドルと重ねない。軸と直交する方向は表の
     外へ広げる。行のハンドルは余白へ44pxまで、列のハンドルは33pxまでで、表の上の
     1行分の余白（題名は表の箱の中）をちょうど埋める。どちらも罫線から5pxだけ
     セルのpaddingに入り、セルの文字を覆わない。insetは1pxの枠の内側の12pxの箱から数える。 */
  @media (pointer: coarse) {
    & .editor-error,
    & .document-command-dialog,
    & .document-command-suggestions,
    & .document-upload-status,
    & .table-controls {
      --chrome-control: 44px;
      --chrome-field-size: var(--body-size);
    }
    & .table-handle[data-table-axis="row"]::after {
      inset-block: calc((100% - min(44px, var(--table-handle-span, 28px))) / 2);
      left: -26px;
      right: -6px;
    }
    & .table-handle[data-table-axis="column"]::after {
      inset-inline: calc((100% - min(44px, var(--table-handle-span, 28px))) / 2);
      top: -15px;
      bottom: -6px;
    }
  }

  @media (hover: hover) {
    & .editor-error-actions > :hover {
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }
    & .document-command-actions button:not([type="submit"]):not(:disabled):hover {
      color: var(--link);
    }
    & .document-command-actions button[type="submit"]:not(:disabled):hover {
      background: var(--link);
    }
    & .document-command-suggestions [role="option"]:not([aria-selected="true"]):hover {
      background: var(--highlight);
    }
    & .table-handle:not([aria-expanded="true"]):hover {
      border-color: var(--red);
    }
    & .table-controls-menu button:not(:disabled):hover {
      background: color-mix(in srgb, var(--red) 10%, transparent);
    }
  }

  /* ─────────────────────────────
       エラー通知
       ───────────────────────────── */

  & .editor-error-space {
    z-index: 45;
    --editor-error-clearance: calc(
      max(
          var(--site-header-height) + var(--article-topbar-second-row, 0px),
          var(--article-mobile-paper-top, 0px) + var(--article-topbar-inline-hit-end, 0px)
        ) +
        6px
    );
    --editor-error-top: max(
      var(--visual-viewport-notice-top, 0px) + 6px,
      var(--virtual-keyboard-origin, 0px) + var(--editor-error-clearance)
    );
    --editor-error-gutter: clamp(4px, calc((var(--visual-viewport-width, 100vw) - 72px) / 2), 14px);
    position: fixed;
    top: var(--editor-error-top);
    left: max(
      env(safe-area-inset-left),
      var(--visual-viewport-offset-left, 0px) + var(--editor-error-gutter)
    );
    right: max(
      env(safe-area-inset-right),
      100vw - var(--visual-viewport-offset-left, 0px) - var(--visual-viewport-width, 100vw) +
        var(--editor-error-gutter)
    );
    block-size: max(
      0px,
      var(--visual-viewport-notice-top, 0px) + var(--visual-viewport-height, 100svh) -
        var(--editor-error-top) - var(--virtual-keyboard-bottom-height, 0px) -
        var(--editor-recovery-strip-size, 0px) - 6px
    );
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    font: var(--small-size) / 1.5 var(--sans);
    pointer-events: none;
  }
  & [data-retry-offscreen] [data-scroll-actions] [data-scroll-action="retry"],
  & [data-login-offscreen] [data-scroll-actions] [data-scroll-action="login"] {
    visibility: hidden;
  }
  & .editor-recovery-strip {
    /* Above the dock if there is room; otherwise keep one full recovery target. */
    --editor-recovery-target: 44px;
    --editor-recovery-border: 1px;
    --editor-recovery-dock-clearance: min(
      var(--virtual-keyboard-bottom-height, 0px),
      max(
        0px,
        var(--visual-viewport-height, 100svh) - var(--editor-recovery-target) - 2 *
          var(--editor-recovery-border) - 8px
      )
    );
    display: none;
    position: absolute;
    inset-inline-end: 0;
    max-inline-size: 100%;
    max-block-size: max(
      0px,
      var(--visual-viewport-height, 100svh) - var(--editor-recovery-dock-clearance) - 8px
    );
    flex-wrap: wrap;
    align-content: start;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    top: calc(
      var(--visual-viewport-notice-top, 0px) +
        max(
          0px,
          var(--visual-viewport-height, 100svh) - var(--editor-recovery-dock-clearance) -
            var(--editor-recovery-strip-size, 0px)
        ) -
        var(--editor-error-top)
    );
    background: var(--paper-bright);
    border: var(--editor-recovery-border) solid var(--link);
    color: var(--ink);
    font: 600 12px / 1.5 var(--sans);
    pointer-events: auto;
  }
  & [data-retry-offscreen] .editor-recovery-strip,
  & [data-login-offscreen] .editor-recovery-strip {
    display: flex;
  }
  & .editor-recovery-strip > [data-viewport-recovery] {
    display: none;
    justify-content: center;
    min-width: var(--editor-recovery-target);
    min-height: var(--editor-recovery-target);
    flex: 1 0 auto;
    padding: 0;
    white-space: nowrap;
  }
  & [data-retry-offscreen] .editor-recovery-strip > [data-viewport-recovery="retry"],
  & [data-login-offscreen] .editor-recovery-strip > [data-viewport-recovery="login"] {
    display: inline-flex;
  }

  & .editor-error {
    display: flex;
    flex-direction: column;
    max-block-size: 100%;
    max-inline-size: min(360px, 100%);
    pointer-events: auto;
    margin: 0;
    padding: 9px 12px;
    color: var(--ink);
    -webkit-text-fill-color: currentcolor;
    border: 1px solid var(--link);
    background: var(--paper-bright);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    font: var(--small-size) / 1.5 var(--sans);
    text-align: start;
  }

  & [data-save-notice-too-small] .editor-error {
    display: none;
  }

  & .editor-error > p {
    min-block-size: 0;
    overflow: auto;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
    margin: 0;
  }
  & .editor-error > p:focus-visible {
    outline: 1px solid var(--red);
    outline-offset: -1px;
  }

  /* 閉じれば本文を覆わない（WCAG 2.2 2.4.11）。状態は見出しの「保存失敗」等に残る。 */
  & .editor-error-actions > button {
    display: inline-flex;
    min-height: var(--chrome-control);
    padding: 0 10px;
  }
  & .editor-error-actions {
    display: flex;
    flex: none;
    justify-content: flex-end;
    gap: 4px;
    margin-top: 4px;
  }

  & .editor-error-actions > button,
  & .editor-recovery-strip > [data-viewport-recovery] {
    align-items: center;
    margin: 0;
    color: var(--link);
    -webkit-text-fill-color: currentcolor;
    border: 0;
    border-radius: 0;
    background: transparent;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
    touch-action: manipulation;
  }

  & .editor-recovery-strip > [aria-disabled="true"] {
    cursor: wait;
    opacity: 0.58;
  }

  & .editor-error-actions > button:focus-visible,
  & .editor-recovery-strip > [data-viewport-recovery]:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: -2px;
  }

  & .editor-error-actions > :active {
    background: var(--highlight);
  }

  /* ─────────────────────────────
       フォームダイアログと挿入ポップオーバー
       ───────────────────────────── */

  & .document-command-dialog {
    box-sizing: border-box;
    width: min(440px, calc(100vw - 28px));
    max-height: min(80dvh, 640px);
    margin: auto;
    padding: 0;
    overflow: auto;
    color: var(--ink);
    -webkit-text-fill-color: currentcolor;
    border: 1px solid var(--line-strong);
    border-radius: 0;
    background: var(--paper);
    box-shadow: 8px 8px 0 var(--chrome-shadow);
    font-family: var(--sans);
    text-align: start;
  }

  & .document-command-dialog::backdrop {
    background: color-mix(in srgb, var(--ink) 32%, transparent);
  }

  & .document-command-dialog > h2 {
    margin: 0;
    padding: 14px 16px 12px;
    border-bottom: 1px solid var(--line-soft);
    font-size: var(--body-size);
    font-weight: 400;
    line-height: 1.5;
  }

  & .document-command-dialog form {
    margin: 0;
  }

  & .document-command-fields {
    display: grid;
    gap: 14px;
    padding: 16px;
  }

  & .document-command-fields label {
    display: grid;
    gap: 6px;
    color: var(--muted);
    font-size: var(--small-size);
    line-height: 1.4;
    letter-spacing: 0.05em;
  }

  & .document-image-form .document-command-fields {
    grid-template-columns: minmax(0, 1fr);
  }

  & .document-image-hint {
    margin-top: -8px;
    color: var(--muted);
    font-size: var(--small-size);
    line-height: 1.4;
  }

  & .document-image-form .document-command-fields [role="alert"] {
    margin: -8px 0 0;
  }

  & .document-image-details {
    display: grid;
    gap: 14px;
    min-inline-size: 0;
    margin: 0;
    padding: 10px 0 0;
    border: 0;
    border-top: 1px solid var(--line-soft);
  }

  & .document-image-details legend {
    padding: 0 8px 0 0;
    color: var(--muted);
    font-size: var(--small-size);
  }

  & .document-image-form .document-command-actions {
    flex-wrap: wrap;
  }

  & .document-image-replace {
    justify-self: start;
    min-height: var(--chrome-control);
    max-width: 100%;
    margin-top: -8px;
    padding: 0 8px;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: transparent;
    color: var(--ink);
    font: var(--small-size) / 1.3 var(--sans);
    cursor: pointer;
    touch-action: manipulation;
  }

  & .document-image-replace + .document-image-hint:empty {
    display: none;
  }

  & .document-image-replace[aria-disabled="true"] {
    color: var(--muted);
    cursor: default;
  }

  & .document-image-replace:not([aria-disabled="true"]):active {
    background: var(--highlight);
  }

  & .document-command-dialog input,
  & .document-command-fields select,
  & .document-command-fields textarea {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--chrome-control);
    margin: 0;
    padding: 0 8px;
    color: var(--ink);
    -webkit-text-fill-color: currentcolor;
    border: 1px solid var(--line);
    border-radius: 0;
    background-color: var(--paper-bright);
    font: var(--chrome-field-size) / 1.4 var(--sans);
    letter-spacing: normal;
  }

  & .document-command-fields select {
    appearance: none;
    padding-right: 32px;
    background-image:
      linear-gradient(45deg, transparent 50%, var(--muted) 50%),
      linear-gradient(135deg, var(--muted) 50%, transparent 50%);
    background-position:
      calc(100% - 17px) 50%,
      calc(100% - 12px) 50%;
    background-size: 5px 5px;
    background-repeat: no-repeat;
  }

  & .document-command-fields textarea {
    min-height: 10rem;
    padding-block: 6px;
    resize: vertical;
  }

  & .document-command-dialog input:focus-visible,
  & .document-command-fields select:focus-visible,
  & .document-command-fields textarea:focus-visible,
  & .document-command-dialog button:focus-visible {
    outline: var(--chrome-focus);
    outline-offset: -2px;
  }

  & .document-command-dialog [role="alert"] {
    margin: 0 16px 6px;
    white-space: pre-line;
    color: var(--link);
    font-size: var(--small-size);
  }

  & .document-command-dialog input[aria-invalid="true"] {
    border-color: var(--link);
  }

  & .document-command-dialog [role="alert"]:empty {
    display: none;
  }

  & .document-command-actions {
    display: flex;
    justify-content: flex-end;
    border-top: 1px solid var(--line-soft);
  }

  & .document-command-actions button {
    min-width: 80px;
    min-height: var(--chrome-control);
    margin: 0;
    padding: 0 12px;
    color: var(--ink);
    -webkit-text-fill-color: currentcolor;
    border-top: 0;
    border-right: 0;
    border-bottom: 0;
    border-left: 1px solid var(--line-soft);
    border-radius: 0;
    background: transparent;
    font: var(--small-size) / 1.3 var(--sans);
    cursor: pointer;
    touch-action: manipulation;
  }

  & .document-command-actions button[type="submit"] {
    color: var(--paper-bright);
    background: var(--ink);
  }

  /* 押下中はツールバーと同じ色を付ける。 */
  & .document-command-actions button:not([type="submit"]):not(:disabled):active,
  & .table-controls-menu button:not(:disabled):active {
    background: var(--highlight);
  }

  & .document-command-dialog button:disabled {
    cursor: default;
    opacity: 0.5;
  }

  /* 小さく非モーダルで、ツールバーのボタンに接する（仕様 §7.1）。 */
  & .document-command-dialog.document-insert-popover {
    position: fixed;
    z-index: 100;
    box-sizing: border-box;
    width: min(280px, calc(100vw - 16px));
    max-height: calc(100svh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    margin: 0;
    box-shadow: 4px 4px 0 var(--chrome-shadow);
  }

  & .document-insert-popover .document-command-fields {
    gap: 8px;
    padding: 10px;
  }

  & .document-insert-popover .document-command-fields label {
    gap: 4px;
  }

  & .document-insert-popover .document-command-actions {
    flex-wrap: wrap;
  }

  & .document-insert-popover .document-command-actions button {
    min-width: min(80px, 100%);
    max-width: 100%;
  }

  & .document-table-summary {
    margin: 0 10px 6px;
    color: var(--muted);
    font-size: var(--small-size);
  }

  & .document-table-popover .document-command-fields {
    display: flex;
    align-items: end;
  }

  & .document-table-popover .document-command-fields label {
    flex: 1;
    min-width: 0;
  }

  /* 二つの数の間の「×」を入力欄の中心線に置く。 */
  & .document-table-popover .document-command-fields > span {
    display: grid;
    place-items: center;
    min-height: var(--chrome-control);
    color: var(--muted);
  }

  /* ─────────────────────────────
       キャレット付近のコマンド候補
       ───────────────────────────── */

  & .document-command-suggestions {
    position: fixed;
    z-index: 100;
    box-sizing: border-box;
    width: min(216px, calc(100vw - 16px));
    max-height: 224px;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0;
    color: var(--ink);
    -webkit-text-fill-color: currentcolor;
    border: 1px solid var(--line-strong);
    background: var(--paper);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    font: var(--small-size) / 1.5 var(--sans);
    text-align: start;
  }

  & .document-command-suggestions input {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--chrome-control);
    margin: 0;
    padding: 0 8px;
    color: inherit;
    border-top: 0;
    border-right: 0;
    border-bottom: 1px solid var(--line-soft);
    border-left: 0;
    border-radius: 0;
    background: transparent;
    font: var(--chrome-field-size) / 1.4 var(--sans);
  }

  & .document-command-suggestions input:focus-visible {
    outline: var(--chrome-focus);
    outline-offset: -2px;
  }

  & .document-command-suggestions [role="listbox"] > p {
    margin: 0;
    padding: 0 8px;
    color: var(--muted);
    line-height: var(--chrome-control);
  }

  & .document-command-suggestions [role="option"] {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    box-sizing: border-box;
    width: 100%;
    min-height: var(--chrome-control);
    margin: 0;
    padding: 0 8px;
    color: inherit;
    -webkit-text-fill-color: currentcolor;
    border: 0;
    border-radius: 0;
    background: transparent;
    font: inherit;
    text-align: start;
    cursor: pointer;
    touch-action: manipulation;
  }

  & .document-command-label,
  & .document-command-name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    min-width: 0;
  }

  & .document-command-name {
    flex-shrink: 1;
    max-width: 50%;
    opacity: 0.55;
    font: 0.85em / 1.5 var(--mono);
  }

  /* キーボードで選んだ候補は塗り、hoverは色を付けるだけ（上のhoverのブロックを参照）。 */
  & .document-command-suggestions [role="option"][aria-selected="true"] {
    color: var(--paper);
    background: var(--ink);
  }

  /* ─────────────────────────────
       表の行・列ハンドル
       absoluteの重ね表示で、表のレイアウトに参加しない。
       ───────────────────────────── */

  & .table-controls {
    position: absolute;
    inset: 0;
    z-index: 20;
    pointer-events: none;
    font: var(--small-size) / 1.4 var(--sans);
    text-align: left;
  }

  & .table-controls[hidden],
  & .table-handle[hidden] {
    display: none;
  }

  /* 表の罫線に接する14pxの正方形（handlePosition を参照）。つまみはフォントに依存する
     ⋮・⋯ のグリフではなく、2pxの墨の正方形3つで描く。 */
  & .table-handle {
    --grip: linear-gradient(currentColor, currentColor);
    position: absolute;
    box-sizing: border-box;
    transform: translate(-50%, -50%);
    width: 14px;
    height: 14px;
    margin: 0;
    padding: 0;
    color: var(--ink);
    border: 1px solid var(--ink);
    border-radius: 0;
    background-color: var(--paper-bright);
    background-image: var(--grip), var(--grip), var(--grip);
    background-repeat: no-repeat;
    background-size: 2px 2px;
    cursor: pointer;
    pointer-events: auto;
    touch-action: none;
    user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
  }

  & .table-handle[data-table-axis="row"] {
    background-position:
      50% calc(50% - 4px),
      50% 50%,
      50% calc(50% + 4px);
  }

  & .table-handle[data-table-axis="column"] {
    background-position:
      calc(50% - 4px) 50%,
      50% 50%,
      calc(50% + 4px) 50%;
  }

  /* 見えない当たり判定。寸法は上のポインター別の指定に従い、セルの文字を覆わない。 */
  & .table-handle::after {
    content: "";
    position: absolute;
  }

  & .table-handle[aria-expanded="true"] {
    color: var(--paper);
    border-color: var(--ink);
    background-color: var(--ink);
  }

  & .table-handle[data-dragging] {
    cursor: grabbing;
    outline: var(--chrome-focus);
    outline-offset: 2px;
  }

  & .table-drag-ghost,
  & .table-drop-line {
    position: fixed;
    z-index: 2;
    pointer-events: none;
  }

  & .table-drag-ghost {
    padding: 6px 10px;
    color: var(--ink);
    border: 1px solid var(--red);
    border-radius: 0;
    background: var(--paper);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    opacity: 0.85;
    white-space: nowrap;
  }

  & .table-drop-line {
    background: var(--red);
  }

  & .table-handle:focus-visible,
  & .table-controls-menu button:focus-visible,
  & .table-header-toggle input:focus-visible {
    outline: var(--chrome-focus);
    outline-offset: 2px;
  }

  & .table-controls-menu,
  & .table-controls-error {
    position: absolute;
    z-index: 1;
    border: 1px solid var(--rule);
    border-radius: 0;
    background: var(--paper);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    pointer-events: auto;
  }

  & .table-controls-error {
    max-width: min(280px, calc(100vw - 16px));
    padding: 8px 10px;
    color: var(--link);
  }

  & .table-controls-menu {
    display: grid;
    grid-template-columns: repeat(2, minmax(86px, 1fr));
    gap: 0;
    padding: 0;
  }

  & .table-controls-menu button {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-height: var(--chrome-control);
    margin: 0;
    padding: 0 10px;
    color: var(--ink);
    border-top: 0;
    border-right: 1px solid var(--line-soft);
    border-bottom: 1px solid var(--line-soft);
    border-left: 0;
    border-radius: 0;
    background: transparent;
    font: inherit;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  & .table-header-toggle {
    display: flex;
    align-items: center;
    grid-column: 1 / -1;
    gap: 0.5em;
    min-height: var(--chrome-control);
    padding: 0 10px;
    border-bottom: 1px solid var(--line-soft);
    cursor: pointer;
  }

  & .table-header-toggle input {
    margin: 0;
    accent-color: var(--red);
  }

  & .table-controls-menu button:nth-of-type(2n) {
    border-right: 0;
  }

  & .table-controls-menu button:nth-last-of-type(-n + 2) {
    border-bottom: 0;
  }

  & .table-controls-menu button[data-table-action="delete"] {
    color: var(--link);
  }

  & .table-controls-menu button:disabled {
    cursor: default;
    opacity: 0.4;
  }

  /* ─────────────────────────────
       不可視文字とアップロード状態
       ───────────────────────────── */

  & .editor-invisible-characters {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    user-select: none;
  }

  & .editor-invisible-characters span {
    position: absolute;
    transform: translateY(-50%);
    color: var(--muted);
    -webkit-text-fill-color: var(--muted);
    opacity: 0.6;
    font: 9px/1 var(--sans);
    white-space: nowrap;
  }

  & .editor-invisible-characters span::before {
    content: attr(data-glyph);
  }

  & .document-upload-status {
    position: fixed;
    z-index: 100;
    bottom: calc(env(safe-area-inset-bottom) + 70px);
    left: 50%;
    transform: translateX(-50%);
    box-sizing: border-box;
    inline-size: max-content;
    max-inline-size: min(calc(100vw - 2rem), var(--upload-visible-width, 100vw));
    margin: 0;
    padding: 8px 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    color: var(--ink);
    border: 1px solid var(--line-strong);
    background: var(--paper);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    font: var(--small-size) / 1.5 var(--sans);
  }

  /* Keep compact recovery opposite the menu even during a press that closes Insert. */
  @media (max-width: 600px) {
    & .document-upload-status {
      left: 8px;
      transform: none;
      max-inline-size: min(
        calc(100vw - var(--compact-insert-menu-size) - 3.5rem),
        var(--upload-visible-width, 100vw)
      );
      max-block-size: calc(100svh - 80px);
      overflow-y: auto;
      overflow-wrap: anywhere;
      overscroll-behavior: contain;
    }
    &:has(.editor-insert-toggle[aria-expanded="true"])
      .document-upload-status
      .document-command-actions {
      flex-wrap: wrap;
    }
    & .document-upload-status button {
      min-inline-size: 0;
      max-inline-size: 100%;
    }
  }

  & .document-upload-status .document-command-actions:empty {
    display: none;
  }

  & .document-upload-status .document-command-actions {
    margin-block-start: 6px;
  }

  & .document-upload-status button {
    min-block-size: var(--chrome-control);
    border: 0;
    border-inline-start: 1px solid var(--line-soft);
    padding-inline: 10px;
    color: var(--ink);
    background: transparent;
    font: inherit;
    cursor: pointer;
  }

  & .document-upload-status button[data-upload-primary] {
    color: var(--paper-bright);
    background: var(--ink);
  }

  & .document-upload-status button:focus-visible {
    outline: var(--chrome-focus);
  }
`;

/** 編集ランタイムが素のDOMで作る部品をスコープする。上のコメントを参照。 */
export const EditorChromeBoundary = component$(() => (
  <div css={editorChromeStyles} data-editor-chrome-boundary>
    <Slot />
  </div>
));
