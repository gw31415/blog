import { component$ } from "@qwik.dev/core";
import { useHttpStatus } from "@qwik.dev/router";
import { css } from "@qstyle/qwik";
import { ArchiveColumn, ArchiveLayout } from "~/components/templates/archive-layout";
import { JOURNAL_HREF } from "~/components/atoms/site-link";
import { InkStamp } from "~/components/atoms/ink-stamp";
import { JournalHeading } from "~/components/organisms/journal-heading";
import { SiteFooter } from "~/components/molecules/footer";
import { errorPageCopy, type HttpErrorKind } from "~/content/http-error";

/** The desk without a letter on it: what happened, and the way back to the list. */
export const HttpErrorPage = component$<{ kind: HttpErrorKind }>((props) => {
  const http = useHttpStatus();
  const copy = errorPageCopy(
    props.kind,
    props.kind === "not-found" ? 404 : http.status,
    http.message,
  );
  return (
    <ArchiveLayout title={copy.title} skipLabel="本文へ移動">
      <ArchiveColumn>
        <section
          css={httpErrorStyles}
          aria-labelledby="error-title"
          data-return-letter={copy.stamp ? "" : undefined}
        >
          <JournalHeading title={copy.title} headingId="error-title" showRanma={!copy.stamp}>
            <div class="message">
              <p class="lead type-body">{copy.lead}</p>
              {copy.detail && <p class="detail">{copy.detail}</p>}
              {!copy.stamp && <p class="status">{copy.statusLine}</p>}
              <div class="actions">
                <a href={JOURNAL_HREF}>記事一覧へ</a>
              </div>
              {copy.stamp && (
                <div class="return-note">
                  <InkStamp class="postmark" aria-hidden="true">
                    あて所に尋ねあたりません
                  </InkStamp>
                  <p class="status">{copy.statusLine}</p>
                </div>
              )}
            </div>
          </JournalHeading>
        </section>
        <div class="error-footer" css={errorFooterStyles}>
          <SiteFooter />
        </div>
      </ArchiveColumn>
    </ArchiveLayout>
  );
});

const httpErrorStyles = css`
  overflow-x: clip;
  /* Room under the way on before the footer. */
  & #journal {
    padding-bottom: calc(var(--body-leading) * 1.5);
  }
  & .lead {
    max-width: 36em;
    margin: 0;
    text-wrap: pretty;
  }
  & .detail {
    max-width: 30em;
    margin: 8px 0 0;
    font-size: var(--small-size);
  }
  & .status {
    margin: 12px 0 0;
    font-size: var(--small-size);
  }
  & .actions {
    display: flex;
    flex-wrap: wrap;
    column-gap: 1.5em;
    margin-top: calc(var(--body-leading) * 0.5);
  }
  /* The same 44px hit area at every width keeps the spacing above it the same. */
  & .actions a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--link);
    text-underline-offset: 0.2em;
  }
  & .actions a:hover {
    color: var(--link-hover);
  }
  & .actions a:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 4px;
  }
  @media (min-width: 601px) {
    & .actions {
      margin-top: var(--body-leading);
    }
  }
  /* A returned letter is one sheet, rather than the archive's illustrated opening. */
  &[data-return-letter] #journal {
    --journal-inset: clamp(20px, 5vw, 44px);
    --journal-heading-gap: 12px;
    box-sizing: border-box;
    max-inline-size: 38rem;
    margin-block: clamp(28px, 8vw, 80px);
    margin-inline: max(12px, 6%);
    padding-block: clamp(23px, 5vw, 42px);
    background: var(--paper);
    border: 1px solid var(--line);
    border-block-start: 2px solid var(--ink);
    box-shadow: 3px 3px 0 var(--line);
    scroll-margin-block-start: calc(var(--site-header-height) + 12px);
  }
  &[data-return-letter] .lead {
    max-inline-size: 32em;
    text-align: start;
  }
  &[data-return-letter] .actions {
    margin-top: 4px;
  }
  &[data-return-letter] .actions a {
    font-weight: 700;
    text-decoration-thickness: from-font;
  }
  & .return-note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px clamp(8px, 2vw, 16px);
    margin-block-start: 12px;
    padding-block-start: 12px;
    border-block-start: 1px solid var(--line);
  }
  & .return-note .postmark {
    --stamp-gap: var(--paper);
    --stamp-size: var(--small-size);
    --stamp-rule: 1px;
    box-sizing: border-box;
    max-inline-size: 100%;
  }
  & .return-note .status {
    margin: 0;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
`;

const errorFooterStyles = css`
  margin-top: auto;
`;
