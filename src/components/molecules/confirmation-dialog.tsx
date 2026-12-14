import { css } from "@qstyle/qwik";
import { component$, sync$, type QRL, type Signal } from "@qwik.dev/core";
import { PostActions } from "../atoms/action-surface";

export const ConfirmationDialog = component$<{
  id: string;
  dialog: Signal<HTMLDialogElement | undefined>;
  title: string;
  subject: string;
  description: string;
  confirmLabel: string;
  busyStatus?: string;
  /** 取り消しと確定の間に置く、もう一つの選択肢（例: 写しの破棄）。 */
  secondaryLabel?: string;
  onSecondary$?: QRL<() => void | Promise<void>>;
  busy: boolean;
  error: string;
  onConfirm$: QRL<() => void | Promise<void>>;
}>((props) => (
  <PostActions>
    <dialog
      ref={props.dialog}
      css={confirmationDialogStyles}
      class="delete-dialog"
      aria-labelledby={`${props.id}-title`}
      aria-describedby={`${props.id}-description`}
      data-confirmation-busy={props.busy ? "" : undefined}
      onCancel$={sync$((event, dialog) => {
        if (dialog.hasAttribute("data-confirmation-busy")) event.preventDefault();
      })}
    >
      <h2 id={`${props.id}-title`}>{props.title}</h2>
      <p class="delete-name">{props.subject}</p>
      <p id={`${props.id}-description`}>{props.description}</p>
      {props.error && <p role="alert">{props.error}</p>}
      {props.busyStatus && (
        <span class="confirmation-status" role="status">
          {props.busy ? props.busyStatus : ""}
        </span>
      )}
      <div class="dialog-actions">
        <button
          type="button"
          autoFocus
          disabled={props.busy}
          onClick$={() => {
            const dialog = props.dialog.value;
            if (dialog && !dialog.hasAttribute("data-confirmation-busy")) dialog.close();
          }}
        >
          キャンセル
        </button>
        {props.secondaryLabel && (
          <button type="button" disabled={props.busy} onClick$={props.onSecondary$}>
            {props.secondaryLabel}
          </button>
        )}
        <button
          type="button"
          class="delete-confirm"
          disabled={props.busy}
          onClick$={props.onConfirm$}
        >
          {props.busy ? "…" : props.confirmLabel}
        </button>
      </div>
    </dialog>
  </PostActions>
));

const confirmationDialogStyles = css`
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  width: min(440px, calc(100% - 32px));
  margin: auto;
  padding: 28px;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid var(--red);
  font-family: var(--serif);

  &::backdrop {
    background: rgb(40 30 20 / 40%);
  }
  & h2 {
    font-size: var(--heading-size);
    margin: 0 0 20px;
  }
  & p {
    font-size: var(--body-size);
    line-height: var(--body-leading);
    overflow-wrap: anywhere;
  }
  & .confirmation-status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  & .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 24px;
    margin-top: 28px;
  }
  & .delete-confirm {
    color: var(--link);
  }
`;
