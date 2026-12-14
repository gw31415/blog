import { css } from "@qstyle/qwik";
import { component$ } from "@qwik.dev/core";

/** Calendar label inside the list surface, whose breakpoint controls sticky placement. */
export const MonthMarker = component$<{ month: string }>((props) => (
  <h2 css={monthMarkerStyles} class="month-marker">
    <span class="month-year">{props.month.slice(0, 4)}</span>
    <span class="month-number">{props.month.slice(5)}</span>
  </h2>
));

const monthMarkerStyles = css`
  &.month-marker {
    position: sticky;
    /* Match the day labels so the header covers this date during the month handoff. */
    z-index: 3;
    align-self: start;
    box-sizing: border-box;
    margin: 0;
    color: var(--date-ink);
    font-weight: 400;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    text-align: left;
  }
  & .month-year {
    display: block;
    font-family: var(--sans);
    font-size: var(--small-size);
  }
  & .month-year::after {
    content: "";
    display: block;
    width: 24px;
    height: 1px;
    background: var(--line-soft);
    margin: 8px 0;
  }
  & .month-number {
    display: block;
  }
  @media (max-width: 600px) {
    &.month-marker {
      top: var(--archive-month-top);
      padding: 4px 6px 8px 8px;
    }
    & .month-number {
      font-size: 20px;
    }
  }
  @media not all and (max-width: 600px) {
    &.month-marker {
      top: var(--archive-month-top);
      width: 100%;
      padding: 4px 10px 8px 12px;
    }
    & .month-number {
      font-size: 24px;
    }
  }
`;
