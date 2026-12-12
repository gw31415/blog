import { component$, type JSXOutput } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

export type EditorIconName = "undo" | "redo" | "table" | "image" | "link";

/*
 * One drawing grid for every editor glyph.
 *
 * - 24-unit viewBox shown at 18px, so 1 unit = 0.75px and the 2-unit stroke is 1.5px.
 * - Live area: stroke centrelines span 3–21 (outer ink 2–22, 15px), centred on 12.
 * - Axis-aligned centrelines sit on odd units, so both stroke edges land on device
 *   pixels at 2x (3 device px). 1x and 3x cannot be exact for a 1.5px stroke.
 * - Square caps and mitred joins, like the site's square, ink-on-paper boxes. Curves
 *   remain only where they carry the meaning (the undo hook and the chain).
 * - Interior strokes that end on a frame use butt caps so nothing pokes through it.
 */
const ICONS: Record<EditorIconName, () => JSXOutput> = {
  undo: () => (
    <>
      <path d="M10 3 4 9l6 6" />
      <path d="M4 9h12a5 5 0 0 1 0 10h-5" />
    </>
  ),
  redo: () => (
    <>
      <path d="m14 3 6 6-6 6" />
      <path d="M20 9H8a5 5 0 0 0 0 10h5" />
    </>
  ),
  // Header row over two data rows and two columns. The column sits at 12⅓ rather
  // than 12, so its 2-unit stroke also covers whole device pixels at 2x.
  table: () => (
    <>
      <path d="M3 3h18v18H3zM3 9h18M3 15h18" />
      <path class="editor-icon-inner" d="M12.33 9v12" />
    </>
  ),
  image: () => (
    <>
      <path d="M3 3h18v18H3z" />
      <path class="editor-icon-inner" d="m3 18 6-6 5 5 2-2 5 5" />
      <path class="editor-icon-fill" d="M14.67 5.33H18v3.34h-3.33z" />
    </>
  ),
  link: () => (
    <path
      d="M10.5 7.5h-4a4.5 4.5 0 0 0 0 9h4M13.5 7.5h4a4.5 4.5 0 0 1 0 9h-4M8.5 12h7"
      transform="rotate(-45 12 12)"
    />
  ),
};

/** Decorative glyph for an editor control; the control carries the accessible name. */
export const EditorIcon = component$((props: { name: EditorIconName }) => (
  <svg
    css={editorIconStyles}
    viewBox="0 0 24 24"
    width="18"
    height="18"
    aria-hidden="true"
    focusable="false"
  >
    {ICONS[props.name]()}
  </svg>
));

const editorIconStyles = css`
  display: block;
  flex: none;
  width: 18px;
  height: 18px;
  overflow: visible;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: square;
  stroke-linejoin: miter;
  stroke-miterlimit: 4;
  & .editor-icon-inner {
    stroke-linecap: butt;
  }
  & .editor-icon-fill {
    fill: currentColor;
    stroke: none;
  }
`;
