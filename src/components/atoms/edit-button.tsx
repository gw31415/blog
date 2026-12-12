import { component$, type QRL } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

/** Both article entry points share loading, preloading and mode semantics. */
interface ArticleEditButtonProps {
  placement: "header" | "sticky";
  editable?: boolean;
  busy?: boolean;
  onEditIntent$?: QRL<() => void>;
  onEditRequest$?: QRL<() => void>;
  onDoneRequest$?: QRL<() => void>;
}

export const ArticleEditButton = component$((props: ArticleEditButtonProps) => {
  return (
    <button
      // Keep busy/ready DOM distinct so a resumed control cannot retain disabled attributes.
      key={props.busy ? "busy" : "ready"}
      type="button"
      css={editButtonStyles}
      class={`article-${props.placement}-edit`}
      aria-busy={props.busy ? "true" : "false"}
      disabled={props.busy ?? false}
      onPointerEnter$={props.editable ? undefined : props.onEditIntent$}
      onFocus$={props.editable ? undefined : props.onEditIntent$}
      onClick$={props.editable ? props.onDoneRequest$ : props.onEditRequest$}
    >
      <span class="article-edit-line">
        <span>{props.busy ? "…" : props.editable ? "完了" : "編集"}</span>
      </span>
    </button>
  );
});

const editButtonStyles = css`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--muted);
  border: 0;
  background: transparent;
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  cursor: pointer;
  touch-action: manipulation;
  /* Grow the hit area to the pointer's needs without moving the label. */
  &::after {
    content: "";
    position: absolute;
    inset-block: min(0px, calc((100% - var(--edit-button-hit)) / 2));
    inset-inline: min(0px, calc((100% - var(--edit-button-hit)) / 2));
  }
  /* Center the same line box as the site name, with the smaller label on its baseline. */
  & .article-edit-line {
    font-size: var(--topbar-site-size, 16px);
    line-height: 1.5;
  }
  & .article-edit-line > span {
    font-size: 0.75em;
  }
  &.article-header-edit {
    justify-content: flex-end;
    min-width: 2.5em;
    min-height: 2em;
    margin: 0;
    padding: 0;
  }
  &.article-sticky-edit {
    min-width: 3em;
    min-height: 1lh;
    margin-inline-start: auto;
    padding: 0;
  }
  @media (hover: hover) {
    &:hover {
      color: var(--link);
      background: var(--highlight);
    }
  }
  @media (pointer: fine), (pointer: none) {
    --edit-button-hit: 32px;
  }
  @media (pointer: coarse) {
    --edit-button-hit: 44px;
  }
  /* Pressed (and visible on touch, where there is no hover): outranks the hover rule. */
  &:not(:disabled):active {
    color: var(--link-hover);
    background: var(--highlight);
  }
  &:focus-visible {
    outline: 1px solid var(--red);
    outline-offset: -1px;
  }
  &:disabled {
    cursor: wait;
    opacity: 0.58;
  }
`;
