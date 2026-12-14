import { component$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { DEV_MANAGER_COOKIE } from "~/dev/manager";

export const DevManagerToggle = component$<{ enabled: boolean }>(({ enabled }) => (
  <label css={toggleStyles}>
    <input
      type="checkbox"
      checked={enabled}
      onChange$={(_, input) => {
        document.cookie = `${DEV_MANAGER_COOKIE}=${input.checked ? "1" : "0"}; Path=/; SameSite=Strict`;
        window.location.reload();
      }}
    />
    <span>
      管理者目線 <small>開発用</small>
    </span>
  </label>
));

const toggleStyles = css`
  position: fixed;
  right: max(12px, env(safe-area-inset-right));
  bottom: max(12px, env(safe-area-inset-bottom));
  z-index: 1000;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 12px;
  box-sizing: border-box;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 13px;
  cursor: pointer;
  /* 開発用の切り替えが狭い画面でドックの挿入ボタンを覆わないようにする。 */
  @media (max-width: 1000px) {
    &:is(body:has(.editor-dock) label) {
      bottom: calc(48px + max(12px, env(safe-area-inset-bottom)));
    }
  }
  /* 開いている挿入欄・ソース欄を開発用ラベルで覆わない。閉じればその場に戻る。 */
  &:is(body:has(.document-insert-popover[open], .editor-dock--source) label),
  &:is(body:has(.document-upload-status) label),
  &:is(body:has(.editor-formatting [data-unavailable-reason]:focus-visible) label) {
    visibility: hidden;
  }
  &:is(body:has(.editor-insert-toggle[aria-expanded="true"]) label) {
    visibility: hidden;
    pointer-events: none;
  }
  & input {
    margin: 0;
    accent-color: var(--red);
  }
  & small {
    margin-left: 6px;
    color: var(--muted);
    font-size: 10px;
  }
`;
