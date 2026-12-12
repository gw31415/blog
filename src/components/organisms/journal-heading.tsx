import { component$, Slot } from "@qwik.dev/core";
import { MusicRanma } from "./music-ranma";
import { css } from "@qstyle/qwik";

export const JournalHeading = component$<{ title?: string }>((props) => (
  <>
    <MusicRanma />
    <div id="journal" css={journalHeadingStyles} tabIndex={-1}>
      <h1 id="articles-title" class="type-heading">
        {props.title ?? "最近の記事"}
      </h1>
      <div class="journal-body">
        <Slot />
      </div>
    </div>
  </>
));

const journalHeadingStyles = css`
  scroll-margin-top: 12px;
  & h1 {
    margin: 0;
  }
  @media (max-width: 600px) {
    & h1 {
      padding: 0 20px 16px;
    }
    & .journal-body {
      padding-inline: 20px;
    }
  }
  @media (min-width: 601px) {
    & h1 {
      padding: 0 68px 18px;
    }
    & .journal-body {
      padding-inline: 68px;
    }
  }
`;
