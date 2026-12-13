import { component$ } from "@qwik.dev/core";
import { useHttpStatus } from "@qwik.dev/router";
import { css } from "@qstyle/qwik";
import { ArchiveLayout } from "~/components/templates/archive-layout";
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
      <div css={httpErrorStyles} class="http-error">
        <section class="archive-column" aria-labelledby="error-title">
          <JournalHeading title={copy.title} headingId="error-title">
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
                {copy.login && <a href="/auth/login">ログイン</a>}
              </div>
            </div>
          </JournalHeading>
        </section>
        <div class="error-footer">
          <SiteFooter />
        </div>
      </div>
    </ArchiveLayout>
  );
});

const httpErrorStyles = css`
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  overflow-x: clip;
  & .error-footer {
    margin-top: auto;
  }
  & #journal {
    padding-bottom: calc(var(--body-leading) * 1.5);
  }
  & .lead {
    max-width: 30em;
    margin: 0;
    text-wrap: pretty;
  }
  & .detail {
    max-width: 30em;
    margin: 8px 0 0;
    color: var(--muted);
    font-size: var(--small-size);
  }
  & .postmark {
    --stamp-gap: var(--desk);
    --stamp-size: calc(var(--small-size) * 1.15);
    max-width: 100%;
    box-sizing: border-box;
    margin: calc(var(--body-leading) * 1.5) 0 0;
    transform: rotate(-4deg);
    transform-origin: left center;
  }
  & .status {
    margin: calc(var(--body-leading) * 1.5) 0 0;
    color: var(--muted);
    font-size: var(--small-size);
  }
  & .actions {
    display: flex;
    flex-wrap: wrap;
    column-gap: 1.5em;
    margin-top: 4px;
  }
  & .actions a {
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
  @media (max-width: 600px) {
    & .actions a {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
    }
  }
`;
