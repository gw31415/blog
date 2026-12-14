import { Slot, component$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { ArticleSurfaceBoundary } from "./article-surface-styles";
import { EditorChromeBoundary } from "./editor-chrome-styles";

const articleShellStyles = css`
  display: contents;
  & .article-content .ProseMirror {
    white-space: pre-wrap;
  }
  & .article-content [data-soft-break] {
    white-space: normal;
  }

  --syn-text: #3d342d;
  --syn-comment: #655c4e;
  --syn-red: #a0443f;
  --syn-purple: #704985;
  --syn-blue: #496b8a;
  --syn-green: #506f45;
  --syn-orange: #795026;
  --syn-gold: #74551f;
  --syn-pink: #984e68;
  --syn-teal: #47716d;
  --syn-punctuation: #74685b;

  & * {
    box-sizing: border-box;
  }
  & .paper {
    position: relative;
    isolation: isolate;

    min-height: 100svh;

    padding: var(--paper-inset);

    overflow: hidden;

    background-color: color-mix(in srgb, var(--paper) 50%, white);
    font-size: var(--body-size);

    box-shadow:
      inset 0 1px rgb(255 253 246 / 62%),
      inset 1px 0 rgb(255 253 246 / 30%),
      inset -1px 0 rgb(83 66 40 / 9%),
      0 1px 2px rgb(40 30 20 / 8%),
      0 16px 48px rgb(40 30 20 / 10%);
  }

  & .paper > .article-stock {
    mix-blend-mode: multiply;
    z-index: -1;
  }

  /* ─────────────────────────────
       方眼
       ───────────────────────────── */

  & .grid-layer {
    position: absolute;
    inset: 0;
    z-index: 0;

    width: 100%;
    height: 100%;

    pointer-events: none;
    /* Retain the graph-paper pattern without competing with fine text strokes. */
    opacity: 0.55;
  }

  & .paper-texture {
    position: absolute;
    inset: 0;
    z-index: 1;

    pointer-events: none;

    background-image: linear-gradient(
      102deg,
      rgb(255 254 247 / 12%),
      transparent 24% 75%,
      rgb(92 72 39 / 3%)
    );
    opacity: 1;
  }

  & .content {
    position: relative;
    z-index: 2;

    max-width: var(--content-measure);
    margin-inline: auto;
  }

  /* ─────────────────────────────
       ピクセル欠け
       ───────────────────────────── */

  /* ─────────────────────────────
       Header
       ───────────────────────────── */

  --article-topbar-site-size: 16px;
  --article-topbar-leading: 1.5;
  --article-topbar-single-row: calc(
    var(--article-topbar-site-size) * var(--article-topbar-leading)
  );
  --article-topbar-paper-block-size: max(
    var(--article-topbar-single-row),
    2 * var(--article-topbar-second-row, 0px)
  );
  /* In one row the centered target can extend below the visible paper chrome. */
  --article-topbar-inline-hit-end: max(
    var(--article-topbar-paper-block-size),
    (var(--article-topbar-single-row) + var(--article-topbar-touch-size)) / 2
  );
  @media (pointer: fine), (pointer: none) {
    --article-topbar-touch-size: 32px;
  }
  @media (pointer: coarse) {
    --article-topbar-touch-size: 44px;
  }

  & .article-topbar {
    min-block-size: var(--article-topbar-paper-block-size);
    margin-bottom: 2lh;
    line-height: var(--article-topbar-leading);
  }

  /* Extra controls get a second row only when the site name no longer fits
     alongside them. The sticky bar still occupies zero document height. */
  &:has(.article-save-retry) {
    --article-topbar-inactive-actions: hidden;
    --article-topbar-active-actions: visible;
  }
  @media (max-width: 420px) {
    &:has(.article-edit-controls) {
      --article-topbar-inactive-actions: hidden;
      --article-topbar-active-actions: visible;
    }
    &:has([data-save-login]):not(:has([data-restore-backup] ~ .article-save-state)) {
      --article-topbar-action-gap: 0.75em;
    }
    &:has([data-restore-backup] ~ .article-save-state) {
      --article-topbar-wrap: wrap;
      --article-topbar-brand-basis: 100%;
      --article-topbar-second-row: 44px;
      --article-topbar-action-gap: 0.35em;
    }
  }

  & [data-layout-key="header"] {
    margin-bottom: var(--article-header-tail, 2lh);
  }

  & .meta {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.5em;
    flex-wrap: nowrap;
    min-height: 2em;
    margin-block-start: var(--article-detail-gap, 1lh);

    letter-spacing: normal;
  }

  & .meta-controls {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 0.25em;
    max-inline-size: 100%;
    margin-inline-start: auto;
    text-align: end;
  }

  & [data-virtual-keyboard-viewport][data-scrolled] [data-scroll-actions="inline"],
  & [data-virtual-keyboard-viewport]:not([data-scrolled]) [data-scroll-actions="sticky"] {
    visibility: var(--article-topbar-inactive-actions, inherit);
  }
  & [data-virtual-keyboard-viewport][data-scrolled] [data-scroll-actions="sticky"] {
    visibility: var(--article-topbar-active-actions, inherit);
  }

  & [data-virtual-keyboard-viewport][data-scrolled] .article-header-edit {
    visibility: hidden;
    pointer-events: none;
  }

  /* Keep metadata geometry identical across reading, editing and focus. */
  & [data-article-field="title"],
  & [data-article-field="subtitle"],
  & [data-article-field="description"],
  & [data-article-field="tags"] {
    padding-bottom: 0.2em;
    border-bottom: 1px solid transparent;
  }

  & .meta-tags {
    display: inline-block;
    min-inline-size: 1em;
    max-inline-size: 100%;
    min-height: 1.8em;
    white-space: pre;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }

  & [data-article-field][contenteditable="true"] {
    outline: 0;
    border-bottom-color: var(--line-soft);
    caret-color: var(--red);
    cursor: text;
  }

  & [data-article-field][contenteditable="true"]:focus {
    border-bottom-color: var(--red);
  }

  & .article-date-control {
    position: relative;
    display: inline-grid;
    min-width: 0;
    vertical-align: baseline;
  }

  & .article-date-control > * {
    grid-area: 1 / 1;
  }

  & .article-date-group {
    display: inline-block;
    max-width: 100%;
    vertical-align: top;
  }

  & .article-date-unit {
    white-space: nowrap;
  }

  & .article-date-input {
    position: absolute;
    inset: 0;
    width: 100%;
    min-width: 0;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }

  & .meta-separator {
    flex: none;
    display: none;
  }

  & .publication-status {
    display: inline-grid;
    flex: none;
    white-space: nowrap;
  }

  & .publication-status-measure,
  & .publication-status-text,
  & .publication-status-button {
    grid-area: 1 / 1;
  }

  & .publication-status-measure {
    visibility: hidden;
  }

  & .publication-status-text {
    color: var(--muted);
    text-align: end;
  }

  & .publication-status-button {
    width: 100%;
    margin: 0;
    padding: 0;
    color: var(--muted);
    border: 0;
    border-radius: 0;
    background-color: transparent;
    font: inherit;
    letter-spacing: inherit;
    line-height: inherit;
    text-align: end;
    -webkit-appearance: none;
    appearance: none;
  }

  & .publication-status-button:disabled {
    cursor: default;
    opacity: 1;
  }

  & .publication-status-button:not(:disabled) {
    cursor: pointer;
  }

  & .publication-status-button:not(:disabled):hover,
  & .publication-status-button:not(:disabled):focus-visible {
    color: var(--link);
  }

  & h1 {
    margin: 0;
  }

  & .subtitle {
    margin: 0;
    min-block-size: 1lh;
  }

  & .article-description {
    position: relative;
    margin: var(--article-detail-gap, 1lh) 0 0;
    min-block-size: calc(1lh + 0.2em + 1px);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  & [data-article-field="subtitle"]:is(:empty, :has(> br:only-child)) {
    min-block-size: calc(1lh + 0.2em + 1px);
  }

  & .subtitle::before,
  & .subtitle::after {
    content: "";
    display: inline-block;
    inline-size: 1em;
    block-size: 1em;
    background: linear-gradient(var(--muted), var(--muted)) center / 100% 0.06em no-repeat;
    vertical-align: text-top;
  }

  & .subtitle:is([data-empty="true"], :empty, :has(> br:only-child))::after {
    content: none;
  }

  & .subtitle::before {
    margin-inline-end: 0.5em;
  }

  & .subtitle::after {
    margin-inline-start: 0.5em;
  }

  /* Trim only the exterior text edge; preserve the 1.5 line-height between lines. */
  & [data-article-field="title"],
  & [data-article-field="subtitle"] {
    position: relative;
    min-block-size: 1lh;
    padding-bottom: 0;
    text-box-trim: trim-end;
    text-box-edge: text;
  }

  & [data-article-field="tags"] {
    position: relative;
  }

  & .meta-tags:empty {
    min-inline-size: 4em;
  }

  & [data-article-field="title"]:empty::before,
  & .subtitle[data-article-field="subtitle"]:empty::before,
  & [data-article-field="description"]:empty::before,
  & [data-article-field="tags"]:empty::before {
    content: attr(data-placeholder);
    position: absolute;
    inset-inline-start: 0;
    inset-block-start: 0;
    inline-size: auto;
    block-size: auto;
    margin: 0;
    background: none;
    color: var(--muted);
    -webkit-text-fill-color: var(--muted);
    font: inherit;
    white-space: nowrap;
    visibility: hidden;
    pointer-events: none;
  }

  & [data-article-field][contenteditable="true"]:empty::before {
    visibility: visible;
  }

  /* ─────────────────────────────
       本文
       ───────────────────────────── */

  & .article-content {
    position: relative;
    counter-reset: section equation figure table;
  }

  & .article-content > .ProseMirror {
    outline: none;
    /* Keep contenteditable UA line-breaking rules from changing justification. */
    line-break: strict;
  }

  & .article-content > .ProseMirror[contenteditable="true"] {
    caret-color: var(--red);
  }

  /* 編集中のブロックのhover枠は、下の (hover: hover) のブロックにある。 */

  &
    .article-content
    [data-editor-mode="edit"]
    .ProseMirror-selectednode:not(.tiptap-mathematics-render):not(details) {
    outline: 2px solid rgb(135 89 79 / 45%);
    outline-offset: 3px;
  }

  @supports (text-spacing-trim: trim-start) {
    & article,
    & blockquote {
      text-spacing-trim: trim-start;
    }
  }

  & article > p,
  & .article-content > .tiptap > p {
    margin: 0;

    text-indent: 1em;
  }

  @supports (text-box-trim: trim-both) {
    & article > p:not(:has(img)),
    & .article-content > .tiptap > p:not(:has(img)) {
      text-box-trim: trim-both;
      text-box-edge: text;
      overflow: visible;
    }

    /* 連続する段落と小見出し直後の段落は内側の行端を切らず、
       段落内と境界の行間を同じ line-height に任せる。 */
    & article > p:not(:has(img)):has(+ p),
    & .article-content > .tiptap > p:not(:has(img)):has(+ p) {
      text-box-trim: trim-start;
    }

    & article > :is(p, h3, h4) + p:not(:has(img)),
    & .article-content > .tiptap > :is(p, h3, h4) + p:not(:has(img)) {
      text-box-trim: trim-end;
    }

    & article > :is(p, h3, h4) + p:not(:has(img)):has(+ p),
    & .article-content > .tiptap > :is(p, h3, h4) + p:not(:has(img)):has(+ p) {
      text-box-trim: none;
    }
  }

  & strong,
  & b {
    font-family: var(--sans);

    font-weight: 700;
    letter-spacing: normal;
  }

  & strong {
    color: var(--strong);
    -webkit-text-fill-color: var(--strong);
  }

  & i {
    font-style: oblique 10deg;
    /* Override the root synthesis ban only for italic fallback (e.g. Japanese). */
    font-synthesis: style;
  }
  & u {
    text-decoration: underline;
    text-underline-offset: 0.15em;
  }
  & sub,
  & sup {
    font-size: 0.75em;
    line-height: 0;
    position: relative;
    vertical-align: baseline;
  }
  & sub {
    bottom: -0.25em;
  }
  & sup {
    top: -0.5em;
  }

  & em {
    font-style: normal;
    /* Native fallback until the non-layout painter is ready. */
    text-emphasis: filled dot var(--ink-color, var(--ink));
    text-emphasis-position: over right;
  }

  & ruby,
  & ruby *,
  & rt {
    text-emphasis: none;
  }

  & .article-emphasis-layer {
    position: absolute;
    inset: 0 auto auto 0;
    width: 100%;
    /* Chromium does not paint an SVG with a zero-sized viewport, even when
       overflowing circles have valid geometry. Absolute positioning keeps
       this nonzero viewport out of the article's line layout. */
    height: 1px;
    overflow: visible;
    pointer-events: none;
    user-select: none;
  }

  & ruby:has(> [data-ruby-base]) > rt {
    font-size: 0.5em;
    color: var(--ink-color, var(--ink));
    -webkit-text-fill-color: var(--ink-color, var(--ink));
  }

  /* Keep media branches exclusive: qstyle may emit them before base rules. */
  @media screen and (forced-colors: none) {
    & .article-content[data-annotations-ready] em {
      text-emphasis: none;
    }
    /* Future ruby DOM: retain real ruby/rt and reserve annotation width.
       Transform moves the reading without moving the base or the line box. */
    & ruby:has(> [data-ruby-base]):not([data-ruby-natural]) {
      display: inline-grid;
      grid-template-areas: "annotation";
      vertical-align: baseline;
      text-align: center;
      text-indent: 0;
      white-space: nowrap;
    }
    & ruby:not([data-ruby-natural]) > [data-ruby-base] {
      grid-area: annotation;
      justify-self: center;
      text-align: center;
    }
    & ruby:has(> [data-ruby-base]):not([data-ruby-natural]) > rt {
      grid-area: annotation;
      display: flex;
      justify-content: space-evenly;
      align-self: start;
      justify-self: stretch;
      block-size: 0;
      line-height: 1;
      text-align: center;
      font-size: 0.4375em;
      transform: translateY(var(--ruby-offset, -0.4em));
    }
    & ruby:has(> [data-ruby-base]):not([data-ruby-natural]) > rt > span {
      flex: none;
    }
  }

  @media print, (forced-colors: active) {
    & .article-emphasis-layer {
      display: none;
    }
  }

  /* 強調点とルビの強制カラーは下の唯一の (forced-colors: active) ブロックにある。
     qstyleは同じメディアクエリの繰り返しのうち最後のブロックしか残さない。 */

  & mark {
    color: inherit;

    background: linear-gradient(
      transparent 52%,
      var(--highlight) 52%,
      var(--highlight) 90%,
      transparent 90%
    );
  }

  /* ─────────────────────────────
       Links

       通常リンク・URL直書きとも同じ赤褐色。
       .ink の transparent fill を上書きする。
       ───────────────────────────── */

  /*
     * 通常のリンクにも、
     * URL直書きと同じ視認性を持たせる。
     */
  & article a:not(.url-link) {
    padding-inline: 0.04em;
  }

  @media (hover: hover) and (pointer: fine) {
    & .article-content > .ProseMirror[contenteditable="true"] > *:hover {
      outline: 1px dashed rgb(135 89 79 / 20%);
      outline-offset: 4px;
    }
    & a:hover {
      color: var(--link-hover);

      -webkit-text-fill-color: var(--link-hover);

      text-decoration-color: var(--link-hover);

      background-color: var(--link-hover-bg);
    }
  }

  & a:focus-visible {
    color: var(--link-hover);

    -webkit-text-fill-color: var(--link-hover);

    outline: 1px dashed rgb(140 64 55 / 55%);

    outline-offset: 3px;

    background-color: var(--link-hover-bg);
  }

  /*
     * URLそのものを表示する場合。
     */
  & .url-link {
    font-family: var(--latin-serif);

    font-size: 0.94em;

    overflow-wrap: anywhere;
    word-break: break-word;

    text-autospace: no-autospace;

    /*
       * URLは少しだけ濃い下線にして
       * 長文中でも追いやすくする。
       */
    text-decoration-thickness: 0.085em;

    text-decoration-color: rgb(140 64 55 / 82%);

    font-feature-settings: "kern" 1;
  }

  & .link-list {
    margin: var(--body-leading) 0 calc(var(--body-leading) * 2);

    padding: 0;

    list-style: none;

    font-size: 1em;
    line-height: __BLOG_BODY_LINE_HEIGHT__;
  }

  & .link-list li {
    position: relative;

    margin: 0;

    padding-left: 1.25em;
  }

  & .link-list li::before {
    content: "※";

    position: absolute;
    left: 0;

    color: var(--red);
  }

  /* ─────────────────────────────
       MathJax
       ───────────────────────────── */

  & .math-tex,
  & .tiptap-mathematics-render[data-type="inline-math"] {
    color: var(--ink) !important;

    -webkit-text-fill-color: var(--ink) !important;

    background: none !important;
    background-image: none !important;

    text-autospace: no-autospace;
  }

  & mjx-container,
  & mjx-container * {
    color: #45392f !important;

    -webkit-text-fill-color: #45392f !important;

    background: none !important;
    background-image: none !important;

    text-shadow: none !important;
  }

  & mjx-assistive-mml {
    position: absolute !important;

    width: 1px !important;
    height: 1px !important;

    padding: 0 !important;
    margin: -1px !important;

    overflow: hidden !important;

    clip: rect(0 0 0 0) !important;
    clip-path: inset(50%) !important;

    white-space: nowrap !important;

    border: 0 !important;
  }

  & mjx-container:not([display="true"]) {
    margin-inline: 0.045em !important;
    font-size: 1em !important;
  }

  /* ─────────────────────────────
       見出し
       ───────────────────────────── */

  & .section-heading,
  & .article-content > h2,
  & .article-content > .tiptap > h2 {
    margin: calc(var(--body-leading) * 2) 0 var(--body-leading);

    text-align: start;
  }

  & .section-number,
  & .article-content > h2::before,
  & .article-content > .tiptap > h2::before {
    display: block;
    font-family: var(--sans);
    font-size: var(--small-size);
    letter-spacing: normal;
  }

  & .article-content > h2,
  & .article-content > .tiptap > h2 {
    counter-increment: section;
  }

  & .article-content > h2::before,
  & .article-content > .tiptap > h2::before {
    content: "第" counter(section, cjk-ideographic) "節" / "";

    color: var(--muted);
    -webkit-text-fill-color: var(--muted);

    pointer-events: none;
    user-select: none;
  }

  & h2 {
    margin: 0;
  }

  & .article-content :is(h3, h4) {
    margin-block: var(--body-leading) 0;
    margin-inline: 0;

    font-family: var(--sans);
    font-size: var(--body-size);
    font-weight: 600;
    line-height: __BLOG_BODY_LINE_HEIGHT__;
    letter-spacing: normal;

    text-align: start;
  }

  & .article-content h4 {
    padding-inline-start: 1em;
  }

  & .article-content > :is(ul, ol),
  & .article-content > .tiptap > :is(ul, ol) {
    margin: var(--body-leading) 0;
    padding-inline-start: 1.8em;
  }

  & .article-content li {
    padding-inline-start: 0.2em;
  }

  & .article-content li > p {
    margin: 0;
  }

  & .article-content li + li {
    margin-top: 0;
  }

  & .article-content > ul[data-type="taskList"],
  & .article-content > .tiptap > ul[data-type="taskList"],
  & .article-content ul[data-type="taskList"] ul[data-type="taskList"] {
    list-style: none;
    padding-inline-start: 0.75em;
  }

  & .article-content ul[data-type="taskList"] > li {
    display: grid;
    grid-template-columns: 1em minmax(0, 1fr);
    align-items: start;
    column-gap: 0.25em;
    padding-inline-start: 0;
  }

  & .article-content ul[data-type="taskList"] > li > label {
    display: flex;
    align-items: center;
    block-size: 1lh;
  }

  & .article-content ul[data-type="taskList"] > li > div {
    min-width: 0;
  }

  & .article-content ul[data-type="taskList"] > li > div > p {
    margin: 0;
  }

  & .article-content ul[data-type="taskList"] > li > div > ul {
    margin: 0;
  }

  &
    :is(.article-content ul[data-type="taskList"] > li, .table-controls-menu)
    input[type="checkbox"] {
    appearance: none;
    display: inline-grid;
    place-items: center;
    inline-size: 1em;
    block-size: 1em;
    margin: 0;
    border: 0.1em solid currentColor;
    border-radius: 0;
    color: var(--ink);
    background: transparent;
    font: inherit;
  }

  &
    :is(.article-content ul[data-type="taskList"] > li, .table-controls-menu)
    input[type="checkbox"]:checked::after {
    content: "✓";
    font-size: 0.85em;
    line-height: 1;
  }

  &
    :is(.article-content ul[data-type="taskList"] > li, .table-controls-menu)
    input[type="checkbox"]:focus-visible {
    outline: 0.15em solid var(--red);
    outline-offset: 0.15em;
  }

  &
    :is(.article-content ul[data-type="taskList"] > li, .table-controls-menu)
    input[type="checkbox"]:disabled {
    cursor: default;
    opacity: 1;
  }

  /* 唯一の (forced-colors: active) ブロック。qstyleは最後の1つ以外を捨てる。 */
  @media (forced-colors: active) {
    & .article-content[data-annotations-ready] em {
      text-emphasis-color: CanvasText;
    }
    & .article-content ruby:has(> [data-ruby-base]) > rt {
      color: CanvasText;
      -webkit-text-fill-color: CanvasText;
    }
    & .paper.paper {
      background: Canvas;
      background-blend-mode: normal;
      box-shadow: none;
    }
    & .paper .paper-texture,
    & .paper .grid-layer {
      display: none;
    }
    & .ink {
      color: CanvasText;
      -webkit-text-fill-color: CanvasText;
      background-image: none;
    }
    &
      :is(.article-content ul[data-type="taskList"] > li, .table-controls-menu)
      input[type="checkbox"] {
      color: CanvasText;
      border-color: CanvasText;
    }
    & .aside-label::before {
      color: CanvasText;
    }
  }

  /* ─────────────────────────────
       引用
       ───────────────────────────── */

  & blockquote {
    margin: var(--body-leading) 0;
    padding: 0.5lh 1em;
    border-inline-start: 0.2em solid var(--line-strong);
    background: rgb(112 65 58 / 7%);

    line-height: __BLOG_BODY_LINE_HEIGHT__;

    font-feature-settings:
      "palt" 1,
      "kern" 1;

    line-break: strict;

    text-align: justify;
    text-align-last: start;
  }

  & blockquote blockquote {
    margin-block: 0.5lh 0;
    padding-block: 0.25lh;
    border-inline-start-width: 0.1em;
    background: transparent;
  }

  & blockquote p {
    margin: 0;
  }

  /* ─────────────────────────────
       Inline code
       ───────────────────────────── */

  & :not(pre) > code {
    padding: 0.42em 0.32em;

    color: var(--inline-code-ink);

    -webkit-text-fill-color: var(--inline-code-ink);

    background: rgb(121 79 65 / 8%);

    border: 0;

    border-radius: 0;

    box-decoration-break: clone;

    font-family: var(--mono);
    font-size: var(--small-size);
    vertical-align: calc((var(--body-size) - var(--small-size)) / 2);

    text-autospace: no-autospace;

    font-feature-settings: normal;
  }

  /* ─────────────────────────────
       Table
       ───────────────────────────── */

  & .table-wrap {
    margin: var(--body-leading) 0;

    overflow-x: auto;
  }

  & .article-content table {
    margin: var(--body-leading) 0;

    border-top: 0.125em solid var(--line-strong);

    border-bottom: 0.125em solid var(--line-strong);
  }

  & .tableWrapper {
    margin: var(--body-leading) 0;
    overflow-x: auto;
  }

  & .article-content .tableWrapper table {
    margin: 0;
  }

  & table {
    position: relative;
    width: 100%;
    min-width: 0;

    border-collapse: separate;
    border-spacing: 0;

    font-size: 1em;
    line-height: __BLOG_BODY_LINE_HEIGHT__;

    font-feature-settings: "palt" 1;

    text-autospace: normal;
  }

  & .article-content table:has(> caption:not(:empty):not([hidden])) {
    counter-increment: table;
  }

  & .article-content table > caption {
    caption-side: top;
    margin-block-end: 0.5lh;
    color: var(--muted);
    font-family: var(--serif);
    font-size: var(--small-size);
    line-height: 1.5;
    text-align: start;
  }

  & .article-content table > caption:not(:empty):not([hidden])::before {
    content: "表" counter(table);
    display: inline;
    margin-inline-end: 0.5em;
    font-family: var(--sans);
    font-weight: 500;
  }

  & .article-content table > caption:empty:not([hidden]) {
    position: absolute;
    inset-block-end: 100%;
    inset-inline-start: 0;
    margin: 0;
    padding: 0;
    background: var(--paper);
  }

  & .article-content table > caption:empty:not([hidden])::before {
    content: none;
  }

  & [data-editor-mode="edit"] caption[data-article-role="table-title"]:empty:not([hidden]) {
    transform: translateY(-14px);
  }

  & [data-editor-mode="edit"] [data-article-role="table-title"]:empty::after {
    content: "表の題名を入力";
    color: var(--muted);
  }

  & th,
  & td {
    padding: 0.25em 0.5em;
    height: 1lh;

    text-align: start;
    vertical-align: top;

    border-bottom: 0.046875em solid rgb(80 51 39 / 52%);
  }

  & :is(th, td) > p {
    margin: 0;
  }

  & [data-editor-mode="edit"] .ProseMirror tr > :is(th, td):not(:last-child) {
    box-shadow: inset -1px 0 var(--line-soft);
  }

  & [data-editor-mode="edit"] .ProseMirror th {
    background-color: color-mix(in srgb, var(--ink) 6%, transparent);
  }

  &
    [data-editor-mode="edit"]
    .ProseMirror
    th
    > p:has(> .ink > br.ProseMirror-trailingBreak:only-child) {
    position: relative;
  }

  &
    [data-editor-mode="edit"]
    .ProseMirror
    th
    > p:has(> .ink > br.ProseMirror-trailingBreak:only-child)::before {
    position: absolute;
    pointer-events: none;
    color: var(--muted);
    content: "見出し";
  }

  & th {
    font-family: var(--sans);
    font-weight: 500;
  }

  & .article-content table tbody tr:first-child:not(:last-child) > th,
  & .article-content table thead tr:last-child > th {
    border-bottom: 0.078125em solid rgb(80 51 39 / 66%);
  }

  & tbody tr:last-child > :is(th, td) {
    border-bottom: 0;
  }

  /* ─────────────────────────────
       Figure / Caption
       ───────────────────────────── */

  & figure {
    margin: var(--body-leading) 0;
  }

  & .figure-mark {
    width: 4.5em;
    aspect-ratio: 1;

    display: grid;
    place-items: center;

    color: var(--red);

    border: 1px solid var(--line);

    border-radius: 0;

    font-family: var(--serif);
    font-size: 1.5em;

    transform: rotate(-5deg);
  }

  /*
     * 写真は紙面に馴染むよう彩度を落とし、わずかに暖色へ寄せる。
     */
  & .article-content img[data-article-image] {
    object-fit: contain;
    /* Leave room for surrounding text; svh stays stable as browser chrome moves. */
    max-height: 80svh;
    max-width: min(100%, calc(80svh * (var(--article-image-ratio, 960 / 540))));
  }
  & .article-content img[data-image-state="pending"] {
    background: linear-gradient(
      100deg,
      rgb(110 95 75 / 7%) 20%,
      rgb(110 95 75 / 16%) 50%,
      rgb(110 95 75 / 7%) 80%
    );
    background-size: 200% 100%;
    animation: article-image-shimmer 1.6s ease-in-out infinite;
    color: transparent;
  }
  @keyframes article-image-shimmer {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: -100% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    & .article-content img[data-image-state][data-image-state] {
      animation: none;
    }
  }

  & .article-content p img {
    max-width: 100%;
    height: auto;
    vertical-align: middle;
  }

  & .article-content > .tiptap > p:has(img),
  & .article-content p:has(img) {
    text-box-trim: none;
    text-indent: 0;
    text-align: start;
  }

  & .article-content p:has(img) .ProseMirror-trailingBreak {
    display: none;
  }

  & .article-content p:has(img) .ProseMirror-separator {
    display: none;
  }

  & figcaption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 1em;
    margin-top: 0;

    color: var(--muted);

    font-family: var(--serif);
    font-size: var(--small-size);
    line-height: 1.5;
    letter-spacing: normal;
    text-align: start;
  }

  & .article-content figure {
    position: relative;
  }

  & .article-content figure > figcaption:empty:not([hidden]) {
    position: absolute;
    inset-inline-start: 0;
    inset-block-end: 0;
    margin: 0;
    padding: 0.25em 0.5em;
    background: var(--paper);
  }

  & figure:has(+ [data-blog-role="figure-enlarge"]) {
    margin-block-end: 0;
  }

  & [data-blog-role="figure-enlarge"] {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    width: max-content;
    min-inline-size: 44px;
    min-block-size: 44px;
    margin-inline-start: auto;
    color: var(--ink);
    font-family: var(--serif);
    font-size: var(--small-size);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }

  & figcaption > p {
    flex: 1 1 12em;
    margin: 0;
  }

  &
    [data-editor-mode="edit"]
    figcaption
    > p:has(> .ink > br.ProseMirror-trailingBreak:only-child)::before {
    position: absolute;
    pointer-events: none;
    color: var(--muted);
    font-size: calc(var(--small-size) + 1px);
    text-decoration: underline;
    text-underline-offset: 0.25em;
    content: "キャプションを入力";
  }

  & .article-content figure:has(> figcaption > p:not(:empty)),
  & .article-content figure.mermaid-diagram:has(> figcaption:not(:empty)) {
    counter-increment: figure;
  }

  & .article-content figure > figcaption:has(> p:not(:empty))::before,
  & .article-content figure.mermaid-diagram > figcaption:not(:empty)::before {
    content: "図" counter(figure);
    font-family: var(--sans);
    font-weight: 500;
    white-space: nowrap;
  }

  & [data-editor-mode="edit"] [data-article-role="mermaid-caption"]:empty::after {
    content: "図の題名を入力";
    color: var(--muted);
  }

  /* ─────────────────────────────
       Aside / details
       ───────────────────────────── */

  & .aside {
    --callout-space: calc(var(--body-leading) / 4);
    --callout-rule-width: 1px;
    --callout-icon-size: var(--body-size);

    margin: var(--body-leading) 0;
    padding-block: var(--callout-space);
    padding-inline: calc(var(--callout-space) * 2);

    /* Separate edges so qstyle's output order cannot override the thick rule. */
    border-block: var(--callout-rule-width) solid var(--line-soft);
    border-inline-end: var(--callout-rule-width) solid var(--line-soft);
    border-inline-start: calc(var(--callout-rule-width) * 3) solid var(--line-strong);

    font-family: var(--serif);
    font-size: 1em;
    line-height: __BLOG_BODY_LINE_HEIGHT__;
  }

  & .aside .callout-content > :first-child,
  & .aside > p:first-of-type {
    margin-block-start: 0;
  }

  & .aside .callout-content > :last-child,
  & .aside > p:last-of-type {
    margin-block-end: 0;
  }

  & .aside-label {
    display: grid;
    grid-template-columns: var(--callout-icon-size) minmax(0, 1fr);
    column-gap: var(--callout-space);
    margin-block-end: var(--callout-space);
    font-family: var(--sans);
    font-size: var(--small-size);
    line-height: var(--body-leading);
    letter-spacing: normal;
    text-align: start;
  }

  /* 角張った記号（四角の中の「i」、三角の中の「!」）を、編集アイコンと同じ24単位の
     方眼にマスクで描く。フォント・絵文字・角丸の枠は使わない。本文16pxでは1pxが
     1.5単位で、1pxの枠は補足の罫線に揃い、2pxの印は整数ピクセルになるため、1xでも
     2xでもくっきり描ける。箱は従来の寸法と位置を保ち、ラベルの行を動かさない。 */
  & .aside-label::before {
    --aside-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2.25 2.25h19.5v19.5H2.25z' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M10.5 6h3v3h-3zM10.5 10.5h3V18h-3z'/%3E%3C/svg%3E");
    content: "";
    align-self: start;
    inline-size: var(--callout-icon-size);
    block-size: var(--callout-icon-size);
    box-sizing: border-box;
    margin-block-start: calc((var(--body-leading) - var(--callout-icon-size)) / 2);
    background-color: currentColor;
    -webkit-mask: var(--aside-icon) center / contain no-repeat;
    mask: var(--aside-icon) center / contain no-repeat;
    /* マスクは背景で塗るため、強制カラーでは置き換えられてしまう。 */
    forced-color-adjust: none;
  }

  /* 強制カラーは上の (forced-colors: active) ブロックを参照。qstyleは同じメディア
     クエリの最後のブロックしか残さないため、その指定はすべてそこにまとめる。 */
  @media (forced-colors: none) {
    & .aside-label::before {
      color: var(--muted);
    }
  }

  & .aside[data-kind="warning"] .aside-label::before {
    --aside-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 3.75 21.75 21.75H2.25z' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M10.5 10.5h3V15h-3zM10.5 16.5h3v3h-3z'/%3E%3C/svg%3E");
  }

  /* Unsupported generated-content alternatives must not hide section numbers. */
  @supports not (content: "i" / "") {
    & .article-content > h2::before,
    & .article-content > .tiptap > h2::before {
      content: "第" counter(section, cjk-ideographic) "節";
    }
  }

  & .article-content[data-editor-mode="edit"] [data-article-role="callout-label"] {
    cursor: pointer;
  }

  & details {
    margin: var(--body-leading) 0;

    border-top: 1px dashed var(--line);

    border-bottom: 1px dashed var(--line);
  }

  & summary {
    padding: 0.5lh 0;

    cursor: pointer;

    font-family: var(--sans);

    font-size: 1em;
    font-weight: 500;
  }

  & .article-content[data-editor-mode="edit"] [data-article-role="details-title"] {
    text-decoration: underline dotted var(--line);
    text-underline-offset: 3px;
    outline: none;
    caret-color: var(--red);
    cursor: text;
  }

  & .article-content[data-editor-mode="edit"] [data-article-role="details-title"]:focus {
    text-decoration: underline solid var(--red);
  }

  & .article-content[data-editor-mode="edit"] [data-article-role="details-title"]:hover {
    color: var(--link);
  }

  & .details-body {
    padding: 0 0 0.5lh 1.5em;
    font-size: 1em;
    line-height: __BLOG_BODY_LINE_HEIGHT__;
  }

  & hr {
    margin: calc(var(--body-leading) * 2) auto;

    width: 42%;

    border-top: 1px solid var(--line-strong);
    border-right: 0;
    border-bottom: 0;
    border-left: 0;
  }

  /* ─────────────────────────────
       Smartphone
       ───────────────────────────── */

  @media (max-width: 600px) {
    --article-mobile-paper-inset: calc(1.5 * var(--body-size));
    --article-mobile-paper-top: calc(env(safe-area-inset-top) + var(--article-mobile-paper-inset));

    /* An enlarged page can inset its prose without squeezing the fixed-size editing chrome. */
    & .article-topbar:has(.article-edit-controls) {
      --article-topbar-gutter: min(
        var(--article-mobile-paper-inset),
        1.5 * var(--article-topbar-site-size)
      );
      width: auto;
      margin-left: calc(
        max(env(safe-area-inset-left), var(--article-topbar-gutter)) -
          max(env(safe-area-inset-left), var(--article-mobile-paper-inset))
      );
      margin-right: calc(
        max(env(safe-area-inset-right), var(--article-topbar-gutter)) -
          max(env(safe-area-inset-right), var(--article-mobile-paper-inset))
      );
    }

    /* Keep space for empty inputs in both modes while bringing the text into view sooner. */
    & .paper:has(.article-header-edit) {
      --article-detail-gap: 0.25lh;
      --article-header-tail: 1lh;
    }

    & [data-article-field="tags"][data-placeholder]:empty::before {
      content: "タグ";
    }

    & .paper {
      --paper-inset: var(--article-mobile-paper-inset);

      padding: var(--article-mobile-paper-top) max(var(--paper-inset), env(safe-area-inset-right))
        calc(env(safe-area-inset-bottom) + var(--paper-inset))
        max(var(--paper-inset), env(safe-area-inset-left));

      box-shadow: none;
    }

    & .content {
      max-width: none;
    }

    & [data-blog-surface="math"] {
      margin-inline: 0;
    }
  }

  @media (max-width: 31.5em) {
    & .meta {
      flex-wrap: wrap;
    }
  }

  /* ソース編集のプレビュー。編集欄はドックが持つ。記事面のこの複製はここに置き、
     詳細度が同じときに上の記事の指定より優先させる。 */
  & .render-source-preview {
    font-size: var(--body-size);
    line-height: var(--body-leading);
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    width: 100%;
    min-height: 0;
    margin-block: 0.5lh;
    margin-inline: 0;
    overflow: hidden;
    background: var(--paper);
  }
  & .render-source-preview figure,
  & .render-source-preview [data-blog-surface="math"] {
    margin: 0;
    min-height: 0;
    overflow: auto;
  }
  & .render-source-preview figure {
    display: flex;
  }
  & .render-source-preview [data-blog-surface="figure"] {
    min-height: 0;
    width: 100%;
    overflow: auto;
  }
  & .render-source-preview [role="alert"]:empty {
    display: none;
  }
`;

// 編集部品の境界がダイアログの置き場（この data-qstyle-boundary 要素）を包むので、
// 編集ランタイムがここに追加するポップオーバーもそのスコープに入る。
export const ArticleStyleBoundary = component$(() => (
  <EditorChromeBoundary>
    <div class="article-style" css={articleShellStyles} data-qstyle-boundary>
      <ArticleSurfaceBoundary>
        <Slot />
      </ArticleSurfaceBoundary>
    </div>
  </EditorChromeBoundary>
));
