import { component$, type QRL } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { ArticleEditButton } from "../atoms/edit-button";
import type { AutosaveState } from "../editor/draft-autosave";

export const ArticleEditControls = component$(
  (props: {
    placement: "header" | "sticky";
    editable: boolean;
    busy: boolean;
    publishing: boolean;
    published: boolean;
    hasDraft: boolean;
    saveState: AutosaveState;
    /** 端末に未保存の写しがあり、復元か破棄を選べる。 */
    restorable?: boolean;
    onEditIntent$: QRL<() => void>;
    onEditRequest$: QRL<() => void>;
    onDoneRequest$: QRL<() => void>;
    onPublish$: QRL<() => void>;
    onRetry$: QRL<() => void>;
    onRestore$?: QRL<() => void>;
    onDiscard$?: QRL<() => void>;
  }) => {
    return (
      <div css={styles} class="article-edit-controls">
        {props.restorable && (
          <>
            <span data-backup-status>未保存の写し</span>
            <button
              type="button"
              class="article-draft-action"
              data-restore-backup
              title="この端末に残っている未保存の編集を復元する"
              onClick$={props.onRestore$}
            >
              復元
            </button>
            <button
              type="button"
              class="article-draft-action"
              data-discard-backup
              title="この端末に残っている未保存の編集を破棄する"
              onClick$={props.onDiscard$}
            >
              破棄
            </button>
          </>
        )}
        {(props.editable || props.hasDraft || props.publishing) && (
          <>
            <span role="status" aria-live="polite" data-save-status>
              {props.saveState === "saving"
                ? "保存中…"
                : props.saveState === "pending"
                  ? "未保存"
                  : props.saveState === "blocked"
                    ? "入力確定待ち"
                    : props.saveState === "error"
                      ? "保存失敗"
                      : props.saveState === "auth"
                        ? "要ログイン"
                        : "下書き保存済み"}
            </span>
            {props.saveState === "auth" && (
              // 入力を残したまま別のタブでログインし、戻って再試行する。
              <a class="article-draft-action" href="/auth/login" target="_blank" rel="noopener">
                ログイン
              </a>
            )}
            {(props.saveState === "error" || props.saveState === "auth") && (
              <button type="button" class="article-draft-action" onClick$={props.onRetry$}>
                再試行
              </button>
            )}
            <button
              type="button"
              class="article-draft-action"
              data-publish-post
              disabled={props.busy || props.publishing}
              onClick$={props.onPublish$}
            >
              {props.publishing ? "…" : props.published ? "更新" : "公開"}
            </button>
          </>
        )}
        <ArticleEditButton
          placement={props.placement}
          editable={props.editable}
          busy={props.busy || props.publishing}
          onEditIntent$={props.onEditIntent$}
          onEditRequest$={props.onEditRequest$}
          onDoneRequest$={props.onDoneRequest$}
        />
      </div>
    );
  },
);
const styles = css`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
  margin-inline-start: auto;
  color: var(--muted);
  font-size: 12px;
  & > .article-draft-action {
    position: relative;
    border: 0;
    background: transparent;
    color: var(--link);
    font: inherit;
    cursor: pointer;
    padding: 0.2em;
    text-decoration: none;
    touch-action: manipulation;
  }
  /* Grow the hit area, not the text button: nothing beside it moves. */
  & > .article-draft-action::after {
    content: "";
    position: absolute;
    inset-block: min(0px, calc((100% - var(--edit-control-hit)) / 2));
    inset-inline: min(0px, calc((100% - var(--edit-control-hit)) / 2));
  }
  /* Pressed: tinted, like the toolbar. The type selector outranks the hover rule. */
  & > button.article-draft-action:not(:disabled):active {
    color: var(--link-hover);
    background: var(--highlight);
  }
  & > .article-draft-action:disabled {
    opacity: 0.58;
    cursor: wait;
  }
  & > .article-draft-action:focus-visible {
    outline: 1px solid var(--red);
  }
  & > span {
    white-space: nowrap;
  }
  @media (hover: hover) {
    & > .article-draft-action:not(:disabled):hover {
      color: var(--link-hover);
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }
  }
  /* Wider gaps on touch keep the grown hit areas from overlapping. */
  @media (pointer: fine), (pointer: none) {
    --edit-control-hit: 32px;
    gap: 0.7em;
  }
  @media (pointer: coarse) {
    --edit-control-hit: 44px;
    gap: 1.1em;
  }
`;
