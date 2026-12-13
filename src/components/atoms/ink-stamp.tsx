import { component$, Slot } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

/**
 * A rubber-stamp frame: square corners and a double rule. Callers set `--stamp-gap`
 * to the colour of the surface under the stamp (the gap between the two rules) and
 * may set `--stamp-size`, and `--stamp-rule`, `--stamp-rule-gap` and `--stamp-rule-inner`
 * to thicken the double rule for a large stamp; placement and rotation belong to the caller.
 */
export const InkStamp = component$<{ class?: string; "aria-hidden"?: "true" }>((props) => (
  <span css={inkStampStyles} class={props.class} aria-hidden={props["aria-hidden"]}>
    <Slot />
  </span>
));

const inkStampStyles = css`
  --stamp-red: #953f36;
  display: inline-block;
  padding: 3px 7px;
  border: var(--stamp-rule, 2px) solid var(--stamp-red);
  box-shadow:
    inset 0 0 0 var(--stamp-rule-gap, 2px) var(--stamp-gap),
    inset 0 0 0 calc(var(--stamp-rule-gap, 2px) + var(--stamp-rule-inner, 1px)) var(--stamp-red);
  color: var(--stamp-red);
  font: 700 var(--stamp-size, 12px) / 1.3 var(--sans);
  letter-spacing: 0.08em;
`;
