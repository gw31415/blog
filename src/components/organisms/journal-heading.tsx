import { component$, Slot } from "@qwik.dev/core";
import { MusicRanma } from "./music-ranma";
import { css } from "@qstyle/qwik";

/** The heading, plus whatever the page slots under it, share one inline inset. */
export const JournalHeading = component$<{ title?: string; headingId?: string; spaced?: boolean }>(
  (props) => (
    <>
      <MusicRanma />
      <div id="journal" css={journalHeadingStyles} class={{ spaced: props.spaced }} tabIndex={-1}>
        <h1 id={props.headingId ?? "articles-title"} class="type-heading">
          {props.title ?? "最近の記事"}
        </h1>
        <Slot />
      </div>
    </>
  ),
);

const journalHeadingStyles = css`
  scroll-margin-top: 12px;
  & h1 {
    margin: 0;
    padding: 0 var(--journal-inset) var(--journal-heading-gap);
  }
  & > :not(h1) {
    padding-inline: var(--journal-inset);
  }
  /* Room under slotted content (the error page's way on) before the footer. */
  &.spaced {
    padding-bottom: calc(var(--body-leading) * 1.5);
  }
  @media (max-width: 600px) {
    --journal-inset: 20px;
    --journal-heading-gap: 16px;
  }
  @media (min-width: 601px) {
    --journal-inset: 68px;
    --journal-heading-gap: 18px;
  }
`;
