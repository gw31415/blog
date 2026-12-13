import { Link } from "@qwik.dev/router";
import { component$, Slot } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { BLOG_NAME, formatJapaneseEraYear } from "~/content/article";
import { JOURNAL_HREF } from "../atoms/site-link";

export const BlogFooter = component$<{ left: string; right: string; archiveLink?: boolean }>(
  (props) => (
    <footer css={blogFooterStyles} class="page-footer type-meta" data-layout-key="footer">
      {props.archiveLink ? (
        <Link class="footer-archive-link" href={JOURNAL_HREF}>
          <span aria-hidden="true">←</span> 記事一覧へ
        </Link>
      ) : (
        <span>{props.left}</span>
      )}
      <span>{props.right}</span>
    </footer>
  ),
);

const blogFooterStyles = css`
  display: flex;
  flex-wrap: wrap;

  justify-content: space-between;

  gap: 1rem;

  margin-top: var(--body-leading);
  padding-top: 0.5lh;

  border-top: 1px solid var(--line-soft);

  letter-spacing: normal;

  color: var(--muted);

  &:has(.footer-archive-link) {
    align-items: center;
  }

  & .footer-archive-link {
    display: inline-flex;
    align-items: center;
    gap: 0.5em;
    min-block-size: 44px;
    color: var(--link);
    text-decoration: underline;
    text-underline-offset: 0.22em;
  }

  & .footer-archive-link:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 2px;
  }
`;

/** Use the article paper's content measure when the footer is outside its column. */
export const BlogFooterContainer = component$<{ wide?: boolean }>((props) => (
  <div css={blogFooterContainerStyles} data-wide={props.wide}>
    <div class="footer-content">
      <Slot />
    </div>
  </div>
));

const blogFooterContainerStyles = css`
  font-size: var(--body-size);
  padding-inline: max(var(--paper-inset), env(safe-area-inset-left))
    max(var(--paper-inset), env(safe-area-inset-right));

  & .footer-content {
    max-width: var(--content-measure);
    margin-inline: auto;
  }

  &[data-wide] {
    padding-inline: var(--site-chrome-inset);
    padding-bottom: var(--body-leading);
  }
  &[data-wide] .footer-content {
    max-width: none;
  }

  @media (max-width: 600px) {
    --paper-inset: 1.5em;
  }
`;

/** The closing line shared by the home page and the error pages. */
export const SiteFooter = component$(() => (
  <BlogFooterContainer wide>
    <BlogFooter
      left={BLOG_NAME}
      right={formatJapaneseEraYear(new Date().toISOString().slice(0, 10))}
    />
  </BlogFooterContainer>
));
