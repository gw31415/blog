import { component$, type JSXOutput } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

export type EditorIconName = "undo" | "redo" | "table" | "image" | "link" | "plus";

/*
 * 編集用のグリフはすべて同じ方眼で描く。
 *
 * - 24単位のviewBoxを18pxで表示する。1単位 = 0.75pxで、2単位の線は1.5pxになる。
 * - 描画域: 墨の外形は2⅔–21⅓（1xで14px）で、12を中心とする。枠線は3⅔と20⅓に置き、
 *   1xで外側の縁が整数ピクセル（2pxと16px）に乗る。
 * - 直線は2xで両縁がデバイスピクセルに乗る位置に置く（中心線は1 + ⅔n単位:
 *   3⅔, 9, 9⅔, 15, 19⅔, 20⅓…）。塗りは⅔nに置く。1.5pxの線は1xと3xでは揃わない。
 * - サイトの角張った墨と紙の箱に合わせ、線端は角、接合はマイター。曲線は意味を担う
 *   箇所（undoの鉤とリンクの鎖）だけに残す。
 * - 枠で終わる線は、枠から突き出ないようにbuttの線端にする。
 * - undoとredoは開いた形なので、墨の外接箱（約19×17.5単位）を枠の縁ではなく
 *   枠の中心に視覚的に揃える。
 */
const ICONS: Record<EditorIconName, () => JSXOutput> = {
  plus: () => <path d="M12.33 3.67v16.66M3.67 12.33h16.66" />,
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
  // 見出し行の下に2行2列のセル。列の線は12ではなく12⅓に置き、他の線と同じく
  // 2xで整数のデバイスピクセルを覆う。
  table: () => (
    <>
      <path d="M3.67 3.67h16.66v16.66H3.67zM3.67 9h16.66M3.67 15h16.66" />
      <path class="editor-icon-inner" d="M12.33 9v11.33" />
    </>
  ),
  // 枠から枠へ45°の山を二つと、2.5px角の太陽。
  image: () => (
    <>
      <path d="M3.67 3.67h16.66v16.66H3.67z" />
      <path class="editor-icon-inner" d="M3.67 17.67 9 12.33l4.67 4.67 3-3 3.66 3.67" />
      <path class="editor-icon-fill" d="M14 6.67h3.33V10H14z" />
    </>
  ),
  // 開いた輪二つと棒を45°回す。墨は同じ2⅔–21⅓の箱に収まる。
  link: () => (
    <path
      d="M10.5 7.5h-4a4.5 4.5 0 0 0 0 9h4M13.5 7.5h4a4.5 4.5 0 0 1 0 9h-4M8.5 12h7"
      transform="rotate(-45 12 12)"
    />
  ),
};

/** 編集操作の装飾用グリフ。アクセシブルな名前は操作要素の側が持つ。 */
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
