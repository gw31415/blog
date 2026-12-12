import { Slot, component$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

/*
 * Editing chrome that the lazy editor runtime builds as plain DOM: the slash and
 * Mod+/ command list (command-palette.ts), its insert popovers and form dialogs,
 * the table row/column handles (table-controls.ts), invisible-character markers,
 * upload status, and the shell's error notice.
 *
 * qstyle cannot attach a scope to DOM created outside Qwik, so this boundary wraps
 * the article's dialog host and scopes those elements from above. None of these
 * rules takes part in the article's layout: everything here is fixed or absolute.
 *
 * Sizing, shared by every control here:
 * - --chrome-control: 32px for a mouse or pen, 44px for touch (hit targets).
 * - --chrome-field-size: the small size for a mouse; the body size for touch, so
 *   iOS does not zoom the page when a field takes focus.
 */
const editorChromeStyles = css`
  display: contents;

  & .editor-error,
  & .document-command-dialog,
  & .document-command-suggestions,
  & .document-upload-status,
  & .table-controls {
    --chrome-shadow: color-mix(in srgb, var(--ink) 14%, transparent);
    --chrome-focus: 2px solid var(--red);
  }

  /* One block per media query: qstyle keeps only the last block of a repeated query. */
  @media (pointer: fine), (pointer: none) {
    & .editor-error,
    & .document-command-dialog,
    & .document-command-suggestions,
    & .table-controls {
      --chrome-control: 32px;
      --chrome-field-size: var(--small-size);
    }
    & .table-handle::after {
      inset: -6px;
    }
  }

  /* Touch handles. Along the axis: 44px, capped by the row's height or the column's
     width (--table-handle-span, measured by table-controls.ts) so neighbouring
     handles never overlap. Across it they grow away from the table: a row handle
     to 44px into the margin, a column handle to 33px, which fills the one-line
     margin above the table (its caption is inside the table's box) and no more.
     Either reaches only 5px past the rule, inside the cell padding, so neither
     covers the cell text. Insets count from the 12px box inside the 1px border. */
  @media (pointer: coarse) {
    & .editor-error,
    & .document-command-dialog,
    & .document-command-suggestions,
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
       Error notice
       ───────────────────────────── */

  & .editor-error {
    position: fixed;
    z-index: 45;
    top: calc(var(--site-header-height) + 6px);
    right: max(14px, env(safe-area-inset-right));
    max-width: min(360px, calc(100vw - 28px));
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

  /* ─────────────────────────────
       Form dialogs and insert popovers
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
    margin: 0 16px;
    color: var(--link);
    font-size: var(--small-size);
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

  /* Pressed: the same tint as the toolbar's. */
  & .document-command-actions button:not([type="submit"]):not(:disabled):active,
  & .table-controls-menu button:not(:disabled):active {
    background: var(--highlight);
  }

  & .document-command-dialog button:disabled {
    cursor: default;
    opacity: 0.5;
  }

  /* Small, non-modal and attached to their toolbar button (spec §7.1). */
  & .document-command-dialog.document-insert-popover {
    position: fixed;
    z-index: 100;
    width: min(280px, calc(100vw - 16px));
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

  & .document-table-popover .document-command-fields {
    display: flex;
    align-items: end;
  }

  & .document-table-popover .document-command-fields label {
    flex: 1;
    min-width: 0;
  }

  /* "×" between the two counts sits on the fields' centre line. */
  & .document-table-popover .document-command-fields > span {
    display: grid;
    place-items: center;
    min-height: var(--chrome-control);
    color: var(--muted);
  }

  /* ─────────────────────────────
       Command list near the caret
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

  /* The keyboard selection is filled; hover only tints (see the hover block above). */
  & .document-command-suggestions [role="option"][aria-selected="true"] {
    color: var(--paper);
    background: var(--ink);
  }

  /* ─────────────────────────────
       Table row and column handles
       Absolute overlays: they never take part in the table's layout.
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

  /* A 14px square that touches the table's rule (see handlePosition), with a grip
     of three 2px ink squares instead of a font-dependent ⋮ or ⋯ glyph. */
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
    border: 1px solid var(--rule);
    border-radius: 0;
    background-color: var(--paper);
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

  /* Invisible hit area, sized per pointer above; it never covers the cell text. */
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
       Invisible characters and upload status
       ───────────────────────────── */

  & .editor-invisible-characters {
    position: fixed;
    inset: 0;
    z-index: 1;
    overflow: hidden;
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

  & .document-upload-status {
    position: fixed;
    z-index: 100;
    bottom: calc(env(safe-area-inset-bottom) + 70px);
    left: 50%;
    transform: translateX(-50%);
    margin: 0;
    padding: 8px 12px;
    color: var(--ink);
    border: 1px solid var(--line-strong);
    background: var(--paper);
    box-shadow: 4px 4px 0 var(--chrome-shadow);
    font: var(--small-size) / 1.5 var(--sans);
  }
`;

/** Scopes the editor runtime's plain-DOM chrome; see the comment above. */
export const EditorChromeBoundary = component$(() => (
  <div css={editorChromeStyles} data-editor-chrome-boundary>
    <Slot />
  </div>
));
