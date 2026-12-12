import { component$ } from "@qwik.dev/core";
import { useHttpStatus, useLocation } from "@qwik.dev/router";
import { css } from "@qstyle/qwik";
import { ArchiveLayout } from "~/components/templates/archive-layout";
import { JournalHeading } from "~/components/organisms/journal-heading";
import { StreamStatus } from "~/components/molecules/stream-status";
import { BlogFooter, BlogFooterContainer } from "~/components/molecules/footer";
import { BLOG_NAME, formatJapaneseEraYear } from "~/content/article";
import { errorPageCopy, type HttpErrorKind } from "~/content/http-error";

/** The desk without a letter on it: what happened, and the way back to the list. */
export const HttpErrorNotice = component$<{ kind: HttpErrorKind }>((props) => {
  const http = useHttpStatus();
  const location = useLocation();
  const copy = errorPageCopy(
    props.kind,
    props.kind === "not-found" ? 404 : http.status,
    http.message,
  );
  return (
    <ArchiveLayout title={copy.title} skipLabel="本文へ移動">
      <div css={httpErrorStyles} class="http-error">
        <section id="articles" aria-labelledby="articles-title">
          <JournalHeading title={copy.title}>
            <p class="lead type-body">{copy.lead}</p>
            {copy.detail && <p class="detail">{copy.detail}</p>}
            {copy.stamp && (
              <p class="postmark">
                <span class="postmark-text">あて所に尋ねあたりません</span>
                <span class="postmark-code">404</span>
              </p>
            )}
          </JournalHeading>
          <StreamStatus>
            {copy.statusLine && <p>{copy.statusLine}</p>}
            <a href="/">記事一覧へ</a>
            {copy.reload && (
              <a href={`${location.url.pathname}${location.url.search}`}>もう一度読み込む</a>
            )}
          </StreamStatus>
        </section>
        <div class="error-footer">
          <BlogFooterContainer wide>
            <BlogFooter
              left={BLOG_NAME}
              right={formatJapaneseEraYear(new Date().toISOString().slice(0, 10))}
            />
          </BlogFooterContainer>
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
  & #articles {
    flex: 1 0 auto;
  }
  & .error-footer {
    margin-top: auto;
  }
  & #journal {
    padding-bottom: calc(var(--body-leading) * 1.5);
  }
  & .lead {
    max-width: 30em;
    margin: 0;
  }
  & .detail {
    max-width: 30em;
    margin: 8px 0 0;
    color: var(--muted);
    font-size: var(--small-size);
  }
  & .postmark {
    display: inline-block;
    text-align: center;
    max-width: 100%;
    box-sizing: border-box;
    margin: calc(var(--body-leading) * 1.5) 0 0;
    padding: 0.4em 0.9em 0.45em;
    border: 2px solid var(--red);
    border-radius: 6px;
    color: var(--red);
    font-size: calc(var(--small-size) * 1.15);
    font-weight: 700;
    letter-spacing: 0.1em;
    line-height: 1.5;
    opacity: 0.9;
    mix-blend-mode: multiply;
    transform: rotate(-4deg);
    transform-origin: left center;
  }
  & .postmark-text,
  & .postmark-code {
    display: block;
  }
  & .more a + a {
    margin-left: 1.5em;
  }
  @media (max-width: 600px) {
    & .more a {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
    }
  }
  & .postmark-code {
    font-size: 0.85em;
    letter-spacing: 0.2em;
  }
`;
