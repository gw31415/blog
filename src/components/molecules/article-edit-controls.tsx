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
    retrying: boolean;
    /** 端末に未保存の写しがあり、復元か破棄を選べる。 */
    restorable?: boolean;
    onEditIntent$: QRL<() => void>;
    onEditRequest$: QRL<() => void>;
    onDoneRequest$: QRL<() => void>;
    onPublish$: QRL<(trigger: HTMLButtonElement) => void>;
    onRetry$: QRL<(trigger: HTMLButtonElement) => void>;
    /** 写しの復元・破棄を選ぶダイアログを開く。 */
    onRestore$?: QRL<() => void>;
  }) => {
    const retry = props.retrying || props.saveState === "error" || props.saveState === "auth";
    return (
      <div
        css={styles}
        class="article-edit-controls"
        data-scroll-actions={props.placement === "header" ? "inline" : "sticky"}
      >
        {props.restorable && (
          // 復元・破棄は確認ダイアログで選ぶ。狭い画面でもヘッダーの行に収まるよう1つにまとめる。
          <button
            type="button"
            class="article-draft-action"
            data-restore-backup
            data-scroll-action="restore"
            aria-haspopup="dialog"
            title="この端末に残っている未保存の編集を復元または破棄する"
            onClick$={props.onRestore$}
          >
            端末の写し
          </button>
        )}
        {(props.editable || props.hasDraft || props.publishing) && (
          <>
            <span class="article-save-state">
              <span
                role="status"
                aria-live="polite"
                data-save-status
                data-save-state={props.saveState}
              >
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
                // ページと入力を残したままログインし、戻って再試行できる。
                <a
                  class="article-draft-action"
                  data-save-login
                  data-scroll-action="login"
                  href="/auth/login"
                  target="_blank"
                  rel="noopener"
                >
                  ログイン
                </a>
              )}
              {retry && (
                <button
                  type="button"
                  class="article-draft-action article-save-retry"
                  data-scroll-action="retry"
                  aria-label="再試行"
                  title="再試行"
                  aria-disabled={props.retrying ? "true" : undefined}
                  onClick$={(_, trigger) => props.onRetry$(trigger)}
                >
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16">
                    <path
                      d="M13 7.5a5 5 0 1 0-1.2 3.5M13 3.5v4H9"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                    />
                  </svg>
                </button>
              )}
            </span>
            <button
              type="button"
              class="article-draft-action"
              data-publish-post
              data-scroll-action="publish"
              aria-haspopup="dialog"
              aria-label={props.published ? "公開に反映する前に確認" : "公開する前に確認"}
              disabled={props.busy || props.publishing}
              onClick$={(_, trigger) => props.onPublish$(trigger)}
            >
              {props.publishing ? "…" : props.published ? "反映…" : "公開…"}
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
  min-block-size: var(--article-topbar-second-row, 0px);
  margin-inline-start: auto;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
  & .article-draft-action {
    min-inline-size: var(--article-topbar-second-row, 0px);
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
  & > [data-publish-post] {
    color: var(--muted);
  }
  /* 文字ボタンではなく当たり判定を広げ、隣の要素を動かさない。 */
  & .article-draft-action::after {
    content: "";
    position: absolute;
    inset-block: min(0px, calc((100% - var(--article-topbar-touch-size)) / 2));
    inset-inline: min(0px, calc((100% - var(--article-topbar-touch-size)) / 2));
  }
  /* 押下中はツールバーと同じく色を付ける。型セレクターでhoverの指定より優先する。 */
  & button.article-draft-action:not(:disabled, [aria-disabled="true"]):active {
    color: var(--link-hover);
    background: var(--highlight);
  }
  & .article-draft-action:is(:disabled, [aria-disabled="true"]) {
    opacity: 0.58;
    cursor: wait;
  }
  & .article-draft-action:focus-visible {
    outline: 1px solid var(--red);
  }
  & > .article-save-state {
    display: flex;
    align-items: center;
    position: relative;
    white-space: nowrap;
  }
  /* The error label itself is also the retry target; the icon does not add a row. */
  & > .article-save-state:has(.article-save-retry):not(:has([data-save-login])) {
    padding-inline-end: 1.35em;
  }
  & > .article-save-state > .article-save-retry {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0;
  }

  & > .article-save-state:has([data-save-login]) {
    & > [data-save-status] {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    & > [data-save-login] {
      display: flex;
      align-items: center;
      justify-content: center;
      min-inline-size: var(--article-topbar-touch-size);
      padding: 0;
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }
    & > .article-save-retry {
      position: relative;
      inset: auto;
      min-inline-size: var(--article-topbar-touch-size);
      justify-content: center;
    }
  }
  & > .article-save-state::after {
    content: "";
    position: absolute;
    inset-block: 0.2em;
    inset-inline-end: -0.4em;
    border-inline-end: 1px solid var(--line);
    pointer-events: none;
  }

  &
    [data-save-status]:is(
      [data-save-state="pending"],
      [data-save-state="error"],
      [data-save-state="auth"]
    ) {
    color: var(--ink);
    font-weight: 600;
  }
  @media (hover: hover) {
    & .article-draft-action:not(:disabled, [aria-disabled="true"]):hover {
      color: var(--link-hover);
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }
  }
  /* タッチでは間隔を広げ、広げた当たり判定どうしを重ねない。 */
  @media (pointer: fine), (pointer: none) {
    gap: var(--article-topbar-action-gap, 0.7em);
  }
  @media (pointer: coarse) {
    gap: var(--article-topbar-action-gap, 1.1em);
  }
`;
