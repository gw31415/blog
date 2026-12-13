import { component$, type JSXOutput } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

export type EditorIconName = "undo" | "redo" | "table" | "image" | "link";

/*
 * One drawing grid for every editor glyph.
 *
 * - 24-unit viewBox shown at 18px: 1 unit = 0.75px, so the 2-unit stroke is 1.5px.
 * - Live area: outer ink spans 2⅔–21⅓ (14px at 1x), centred on 12. Frames sit on
 *   3⅔ and 20⅓, so at 1x their outer edges fall on whole pixels (2px and 16px).
 * - Straight strokes are placed so that both edges land on device pixels at 2x
 *   (centrelines on 1 + ⅔n units: 3⅔, 9, 9⅔, 15, 19⅔, 20⅓…); fills sit on ⅔n.
 *   A 1.5px stroke cannot be exact at 1x or 3x.
 * - Square caps and mitred joins, like the site's square ink-on-paper boxes. Curves
 *   remain only where they carry the meaning (the undo hook and the chain).
 * - Strokes that end on a frame use butt caps so nothing pokes through it.
 * - Undo and redo are open shapes; their ink box (about 19 by 17.5 units) is
 *   centred optically on the frames' centre, not aligned to the frames' edges.
 */
const ICONS: Record<EditorIconName, () => JSXOutput> = {
  undo: () => (
    <>
      <path d="M9 4.67 4 9.67l5 5" />
      <path d="M4 9.67h11.5a5 5 0 0 1 0 10H10" />
    </>
  ),
  redo: () => (
    <>
      <path d="m15 4.67 5 5-5 5" />
      <path d="M20 9.67H8.5a5 5 0 0 0 0 10H14" />
    </>
  ),
  // A header row over two rows of two cells. The column sits at 12⅓ rather than 12
  // so its stroke, like the others, covers whole device pixels at 2x.
  table: () => (
    <>
      <path d="M3.67 3.67h16.66v16.66H3.67zM3.67 9h16.66M3.67 15h16.66" />
      <path class="editor-icon-inner" d="M12.33 9v11.33" />
    </>
  ),
  // Two 45° hills from frame to frame, and a 2.5px square sun.
  image: () => (
    <>
      <path d="M3.67 3.67h16.66v16.66H3.67z" />
      <path class="editor-icon-inner" d="M3.67 17.67 9 12.33l4.67 4.67 3-3 3.66 3.67" />
      <path class="editor-icon-fill" d="M14 6.67h3.33V10H14z" />
    </>
  ),
  // Two open links and a bar, turned 45°: ink reaches the same 2⅔–21⅓ box.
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
