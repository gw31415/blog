import { component$ } from "@qwik.dev/core";
import { useHttpStatus } from "@qwik.dev/router";
import { css } from "@qstyle/qwik";
import { ArchiveColumn, ArchiveLayout } from "~/components/templates/archive-layout";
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
        <section css={httpErrorStyles} aria-labelledby="error-title">
          <JournalHeading title={copy.title} headingId="error-title" spaced>
            <div class="message">
              <p class="lead type-body">{copy.lead}</p>
              {copy.detail && <p class="detail">{copy.detail}</p>}
              {copy.stamp && (
                <InkStamp class="postmark" aria-hidden="true">
                  あて所に尋ねあたりません
                </InkStamp>
              )}
              <p class="status">{copy.statusLine}</p>
              <div class="actions">
                <a href="/">記事一覧へ</a>
              </div>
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
  & .lead {
    max-width: 30em;
    margin: 0;
    text-wrap: pretty;
  }
  & .detail {
    max-width: 30em;
    margin: 8px 0 0;
    font-size: var(--small-size);
  }
  & .postmark {
    --stamp-gap: var(--desk);
    --stamp-size: clamp(16px, 5.6vw, 24px);
    max-width: 100%;
    box-sizing: border-box;
    margin: calc(var(--body-leading) * 1.5) 0 0;
    transform: rotate(-4deg);
    transform-origin: left center;
  }
  & .status {
    margin: calc(var(--body-leading) * 1.5) 0 0;
    font-size: var(--small-size);
  }
  /* Under the stamp the status line is its caption. */
  & .postmark + .status {
    margin-top: 12px;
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
`;

const errorFooterStyles = css`
  margin-top: auto;
`;
