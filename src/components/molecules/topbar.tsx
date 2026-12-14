import { component$, Slot } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { SiteLink } from "../atoms/site-link";

export const BlogTopbar = component$<{
  title?: string;
  archiveLink?: boolean;
  showTitle?: boolean;
  variant?: "bar" | "inline";
  class?: string;
  /** 編集中は false にして、ポインターの接近によるデータの先読みを止める。 */
  prefetch?: boolean;
}>((props) => (
  <div
    css={blogTopbarStyles}
    class={`site-topbar type-meta ${props.class ?? ""}`}
    data-topbar-variant={props.variant ?? "bar"}
  >
    <nav class="site-breadcrumbs" aria-label="パンくずリスト">
      <ol>
        <li class="site-breadcrumb-home">
          <SiteLink
            current={!props.title && !props.archiveLink}
            archive={props.archiveLink}
            prefetch={props.prefetch}
          />
        </li>
        {props.title && props.showTitle !== false && (
          <li class="site-breadcrumb-current">
            <span class="article-sticky-separator" aria-hidden="true">
              ›
            </span>
            <span class="article-sticky-title" aria-current="page" title={props.title}>
              {props.title}
            </span>
          </li>
        )}
      </ol>
    </nav>
    <div class="site-topbar-actions">
      <Slot />
    </div>
  </div>
));

const blogTopbarStyles = css`
  --topbar-site-size: var(--article-topbar-site-size, 16px);
  --topbar-inset: var(--site-chrome-inset);
  --topbar-action-inset: var(--site-chrome-inset);
  --topbar-action-border: 1px;
  display: flex;
  align-items: stretch;
  flex-wrap: var(--article-topbar-wrap, nowrap);
  width: 100%;
  height: 100%;
  min-width: 0;
  color: var(--ink);

  &[data-topbar-variant="inline"] {
    --topbar-inset: 0px;
    --topbar-action-inset: 0.5em;
    --topbar-action-border: 0px;
  }
  &[data-topbar-variant="inline"] .site-topbar-actions {
    margin-inline-end: -0.5em;
  }
  & .site-breadcrumbs {
    display: flex;
    align-items: center;
    flex: 1 1 var(--article-topbar-brand-basis, 0px);
    min-width: 0;
    padding-inline: var(--topbar-inset);
  }
  & .site-breadcrumbs ol {
    display: flex;
    align-items: baseline;
    gap: 8px;
    width: 100%;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  /* Enlarged article titles cannot set the vertical center of the author's controls. */
  &:has(.article-edit-controls) .site-breadcrumbs ol {
    align-items: center;
  }
  & .site-breadcrumb-home {
    display: flex;
    flex: none;
  }
  & .site-breadcrumb-home .site-link {
    display: flex;
    align-items: center;
    color: var(--ink);
    -webkit-text-fill-color: var(--ink);
    font-size: var(--topbar-site-size);
    min-block-size: var(--article-topbar-second-row, 0px);
    letter-spacing: 0.02em;
    text-decoration: none;
  }
  & .site-breadcrumb-home .site-link[data-archive-link] {
    min-block-size: 44px;
    text-decoration: underline;
    text-underline-offset: 0.22em;
  }
  @media (hover: hover) {
    & .site-breadcrumb-home .site-link:hover {
      text-decoration: underline;
      text-underline-offset: 4px;
    }
  }
  & .site-breadcrumb-current {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  & .article-sticky-separator {
    flex: none;
    color: var(--muted);
  }
  & .article-sticky-title {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  & .site-topbar-actions {
    display: flex;
    margin-inline-start: auto;
    flex: none;
    align-items: center;
  }
  & .site-topbar-actions:empty {
    display: none;
  }
  & .site-topbar-actions > :is(form, button, a),
  &
    .site-topbar-actions
    > .article-edit-controls
    > :is(.article-header-edit, .article-sticky-edit) {
    border-left: var(--topbar-action-border) solid var(--surface-rule, var(--line-soft));
    padding-inline: var(--topbar-action-inset);
    height: 100%;
  }
`;
