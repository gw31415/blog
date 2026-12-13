import { component$, Slot } from "@qwik.dev/core";
import { MusicRanma } from "./music-ranma";
import { css } from "@qstyle/qwik";

/** The page heading (the skip link's target), plus whatever the page slots under it, share one inline inset. */
export const JournalHeading = component$<{
  title: string;
  headingId: string;
  showRanma?: boolean;
}>((props) => (
  <>
    {props.showRanma !== false && <MusicRanma />}
    <div id="journal" css={journalHeadingStyles} tabIndex={-1}>
      <h1 id={props.headingId} class="type-heading">
        {props.title}
      </h1>
      <Slot />
    </div>
  </>
));

const journalHeadingStyles = css`
  scroll-margin-top: 12px;
  & h1 {
    margin: 0;
    padding: 0 var(--journal-inset) var(--journal-heading-gap);
  }
  & > :not(h1) {
    padding-inline: var(--journal-inset);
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
