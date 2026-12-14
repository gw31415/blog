import { $, component$, Slot, sync$, useOnDocument, useOnWindow, useSignal } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";
import { figureDisplayWidths } from "./reader-figure-geometry";

const boundaryStyles = css`
  display: contents;
`;

const dialogStyles = css`
  position: fixed;
  inset: var(--figure-edge-top) var(--figure-edge-right) var(--figure-edge-bottom)
    var(--figure-edge-left);
  margin: auto;
  box-sizing: border-box;
  inline-size: min(64rem, calc(100% - var(--figure-edge-left) - var(--figure-edge-right)));
  block-size: min(54rem, calc(100dvh - var(--figure-edge-top) - var(--figure-edge-bottom)));
  max-inline-size: none;
  max-block-size: none;
  --figure-edge-left: max(0.5rem, env(safe-area-inset-left));
  --figure-edge-right: max(0.5rem, env(safe-area-inset-right));
  --figure-edge-top: max(0.5rem, env(safe-area-inset-top));
  --figure-edge-bottom: max(0.5rem, env(safe-area-inset-bottom));
  padding: 0;
  border: 1px solid var(--muted);
  background: var(--paper);
  color: var(--ink);
  overflow: hidden;
  overscroll-behavior: contain;
  font-family: var(--serif);

  &[open] {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }

  &::backdrop {
    overflow: hidden;
    overscroll-behavior: contain;
    background: color-mix(in srgb, var(--ink) 64%, transparent);
  }

  & header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding-inline: 8px;
    border-block-end: 1px solid var(--muted);
  }

  & h2 {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font: inherit;
    margin: 0;
  }

  & .reader-figure-body {
    display: grid;
    min-block-size: 0;
    min-inline-size: 0;
  }

  & .reader-figure-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding-inline: 6px;
    border-block-start: 1px solid var(--muted);
  }

  @media (height > 28rem) {
    & .reader-figure-body {
      grid-template-rows: minmax(0, 1fr) auto;
    }
  }

  & :is(button, [data-reader-figure-fallback]) {
    min-block-size: 44px;
    min-inline-size: 44px;
    box-sizing: border-box;
    padding: 0 4px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    line-height: 1.25;
  }

  & [data-reader-figure-fallback] {
    display: inline-flex;
    align-items: center;
    text-underline-offset: 0.25em;
  }

  & button[aria-pressed="true"] {
    text-decoration: underline;
    text-underline-offset: 0.25em;
  }

  & :is(button, [data-reader-figure-fallback], [data-reader-figure-pane]):focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: -3px;
  }

  & button:disabled {
    color: var(--muted);
  }

  & [data-reader-figure-pane] {
    min-block-size: 0;
    min-inline-size: 0;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }

  @media (max-height: 28rem) {
    & .reader-figure-body {
      /* On a short screen, secondary controls can scroll instead of consuming the image. */
      grid-template-rows: minmax(min(8rem, 60dvh), 1fr) auto;
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    & [data-reader-figure-pane] {
      /* Let a gesture at the image boundary reach the controls, not the article. */
      overscroll-behavior: auto;
    }
  }

  & .reader-figure-stage {
    display: grid;
    place-items: center;
    inline-size: max-content;
    min-inline-size: 100%;
    min-block-size: 100%;
  }

  & img:not([hidden]) {
    display: block;
    max-inline-size: none;
    block-size: auto;
  }

  & [data-reader-figure-status] {
    margin: 1em;
    color: var(--muted);
  }
`;

const imageAnchor = (mid: number, edge: number, size: number) =>
  size ? Math.min(1, Math.max(0, (mid - edge) / size)) : 0.5;

function displayFigure(dialog: HTMLDialogElement, enlarge: boolean) {
  const pane = dialog.querySelector<HTMLElement>("[data-reader-figure-pane]");
  const image = dialog.querySelector("img");
  const fitButton = dialog.querySelector<HTMLButtonElement>("[data-fit-figure]");
  const enlargeButton = dialog.querySelector<HTMLButtonElement>("[data-enlarge-figure]");
  if (!pane || !image || !fitButton || !enlargeButton || !dialog.open || image.hidden) return;

  const { fit, enlarged } = figureDisplayWidths(
    { width: image.naturalWidth, height: image.naturalHeight },
    { width: pane.clientWidth, height: pane.clientHeight },
  );
  if (!fit) return;
  const canEnlarge = enlarged - fit >= 1;
  const zoomed = enlarge && canEnlarge;
  const canvas = pane.getBoundingClientRect();
  const before = image.getBoundingClientRect();
  const midX = canvas.left + pane.clientWidth / 2;
  const midY = canvas.top + pane.clientHeight / 2;
  const x = imageAnchor(midX, before.left, before.width);
  const y = imageAnchor(midY, before.top, before.height);

  image.style.inlineSize = (zoomed ? enlarged : fit) + "px";
  fitButton.setAttribute("aria-pressed", String(!zoomed));
  enlargeButton.setAttribute("aria-pressed", String(zoomed));
  enlargeButton.disabled = !canEnlarge;
  const after = image.getBoundingClientRect();
  pane.scrollBy(after.left + x * after.width - midX, after.top + y * after.height - midY);
}

// Cold Back can show the document before the resumable window listener starts.
const restoreFigureFocus = $((event: Event, scope: Element) => {
  const navigation = performance.getEntriesByType("navigation")[0];
  if (
    !(event instanceof PageTransitionEvent && event.persisted) &&
    (!navigation || !("type" in navigation) || navigation.type !== "back_forward")
  )
    return;
  const entry = history.state;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const { blogReaderFigureReturn: id, ...remaining } = entry;
  if (typeof id !== "string") return;
  try {
    history.replaceState(remaining, "");
  } catch {
    return;
  }
  const opener = document.getElementById(id);
  if (!opener?.matches('a[data-blog-role="figure-enlarge"]') || !scope.contains(opener)) return;
  if (
    document.activeElement === document.body ||
    document.activeElement === document.documentElement
  )
    opener.focus({ preventScroll: true });
});

export const ReaderFigureViewer = component$(() => {
  const viewer = useSignal<HTMLDialogElement>();
  useOnDocument("qinit", restoreFigureFocus);
  useOnWindow("pageshow", restoreFigureFocus);

  return (
    <div
      css={boundaryStyles}
      onClick$={sync$((event: MouseEvent, scope: HTMLElement) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !(event.target instanceof Element)
        )
          return;
        const link = event.target.closest<HTMLAnchorElement>('a[data-blog-role="figure-enlarge"]');
        const dialog = scope.querySelector<HTMLDialogElement>("dialog[data-reader-figure-viewer]");
        if (!link || !scope.contains(link) || !dialog || dialog.open || !dialog.showModal) return;
        const src = link.getAttribute("href") || "";
        if (!/^\/images\/variants\/[0-9A-HJKMNP-TV-Z]{26}\.(?:avif|webp|png|jpe?g|gif)$/.test(src))
          return;
        const subject = dialog.querySelector("[data-reader-figure-subject]");
        const body = dialog.querySelector<HTMLElement>("[data-reader-figure-body]");
        const pane = dialog.querySelector<HTMLElement>("[data-reader-figure-pane]");
        const image = dialog.querySelector("img");
        const status = dialog.querySelector<HTMLElement>("[data-reader-figure-status]");
        const fallback = dialog.querySelector<HTMLAnchorElement>("[data-reader-figure-fallback]");
        const fit = dialog.querySelector<HTMLButtonElement>("[data-fit-figure]");
        const enlarge = dialog.querySelector<HTMLButtonElement>("[data-enlarge-figure]");
        if (!subject || !body || !pane || !image || !status || !fallback || !fit || !enlarge)
          return;

        subject.textContent = link.dataset.figureSubject || "図の拡大表示";
        // Safari can leave a tapped link unfocused: showModal must remember the real launcher.
        link.focus({ preventScroll: true });
        try {
          dialog.showModal();
        } catch {
          // If the native dialog cannot open, keep the original link action.
          return;
        }
        event.preventDefault();
        body.scrollTop = 0;
        pane.scrollTop = pane.scrollLeft = 0;
        dialog.dataset.figureLauncher = link.id;
        fallback.href = src;
        // Reset on each successful open even if a previous close event is still queued.
        image.hidden = true;
        image.style.removeProperty("inline-size");
        image.removeAttribute("src");
        fit.disabled = true;
        fit.setAttribute("aria-pressed", "true");
        enlarge.disabled = true;
        enlarge.setAttribute("aria-pressed", "false");
        status.hidden = false;
        status.textContent = "読み込み中…";
        image.alt = link.previousElementSibling?.querySelector("img")?.getAttribute("alt") ?? "";
        image.src = src;
      })}
    >
      <Slot />
      <dialog
        ref={viewer}
        css={dialogStyles}
        data-reader-figure-viewer
        aria-labelledby="reader-figure-viewer-title reader-figure-viewer-subject"
        onWindow:resize$={() => {
          if (!viewer.value?.open) return;
          const enlarge = viewer.value.querySelector("[data-enlarge-figure]");
          displayFigure(viewer.value, enlarge?.getAttribute("aria-pressed") === "true");
        }}
        onClose$={sync$((_, dialog: HTMLDialogElement) => {
          if (dialog.open) return;
          const opener = document.getElementById(dialog.dataset.figureLauncher ?? "");
          const image = dialog.querySelector("img");
          dialog.querySelector("[data-reader-figure-fallback]")?.removeAttribute("href");
          if (image) image.removeAttribute("src");
          delete dialog.dataset.figureLauncher;
          opener?.focus({ preventScroll: true });
        })}
      >
        <header>
          <span id="reader-figure-viewer-title" hidden>
            図の拡大表示
          </span>
          <h2 id="reader-figure-viewer-subject" data-reader-figure-subject></h2>
          <form method="dialog">
            <button type="submit" aria-label="閉じる" autoFocus>
              <span aria-hidden="true">×</span>
            </button>
          </form>
        </header>
        <div class="reader-figure-body" data-reader-figure-body>
          <div data-reader-figure-pane tabIndex={0} role="region" aria-label="拡大した図の表示領域">
            <div class="reader-figure-stage">
              <p data-reader-figure-status role="status"></p>
              {/* The current public variant is assigned only after the reader opens the dialog. */}
              {/* eslint-disable-next-line qwik/jsx-img */}
              <img
                alt=""
                hidden
                onLoad$={(_, image) => {
                  const dialog = viewer.value;
                  if (
                    !dialog?.open ||
                    !image.complete ||
                    !image.naturalWidth ||
                    image.currentSrc !== image.src
                  )
                    return;
                  const status = dialog.querySelector<HTMLElement>("[data-reader-figure-status]");
                  const fit = dialog.querySelector<HTMLButtonElement>("[data-fit-figure]");
                  if (status) status.hidden = true;
                  if (fit) fit.disabled = false;
                  image.style.inlineSize = "1px";
                  image.hidden = false;
                  displayFigure(dialog, false);
                }}
                onError$={(_, image) => {
                  const dialog = viewer.value;
                  if (
                    !dialog?.open ||
                    !image.complete ||
                    image.naturalWidth ||
                    !image.hasAttribute("src")
                  )
                    return;
                  const status = dialog.querySelector<HTMLElement>("[data-reader-figure-status]");
                  if (!status) return;
                  status.hidden = false;
                  status.textContent = "図を読み込めませんでした";
                }}
              />
            </div>
          </div>
          <div class="reader-figure-controls">
            <button
              type="button"
              disabled
              data-fit-figure
              aria-pressed="true"
              onClick$={() => viewer.value && displayFigure(viewer.value, false)}
            >
              全体
            </button>
            <button
              type="button"
              disabled
              data-enlarge-figure
              aria-pressed="false"
              onClick$={() => viewer.value && displayFigure(viewer.value, true)}
            >
              拡大
            </button>
            {/* The native link receives only the selected, validated rendition on open. */}
            {/* eslint-disable-next-line qwik/jsx-a */}
            <a
              data-reader-figure-fallback
              aria-label="画像だけ開く"
              onClick$={sync$((event: MouseEvent, link: HTMLAnchorElement) => {
                if (
                  event.defaultPrevented ||
                  event.button !== 0 ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey
                )
                  return;
                const dialog = link.closest<HTMLDialogElement>("dialog[open]");
                if (!dialog) return;
                const id = dialog.dataset.figureLauncher;
                const entry = history.state;
                // Pointer users get native Back behavior. A cold keyboard Back needs the opener.
                if (
                  event.detail === 0 &&
                  id &&
                  (!entry || (typeof entry === "object" && !Array.isArray(entry)))
                ) {
                  try {
                    history.replaceState({ ...entry, blogReaderFigureReturn: id }, "");
                  } catch {
                    // The native link still works if the browser denies a history-state write.
                  }
                }
                dialog.close();
              })}
            >
              画像だけ
            </a>
          </div>
        </div>
      </dialog>
    </div>
  );
});
