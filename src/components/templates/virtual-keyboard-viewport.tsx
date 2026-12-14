import { Slot, component$, useSignal, useVisibleTask$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

const virtualKeyboardViewportStyles = css`
  position: relative;
  isolation: isolate;
  width: 100%;
  /* Reading uses the document scroller, including native pull-to-refresh.
     Only editing needs a separate viewport for the software keyboard. */
  &[data-internal-scroll] {
    height: calc(100 * var(--virtual-keyboard-svh, 1svh));
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    scroll-padding-block: var(--scroll-header-height, 0px)
      var(--virtual-keyboard-bottom-height, 0px);
  }

  &[data-internal-scroll][data-virtual-keyboard-open] {
    --virtual-keyboard-origin: var(--visual-viewport-offset-top, 0px);
    margin-top: var(--virtual-keyboard-origin);
  }

  & > [data-virtual-keyboard-region="top"] {
    position: sticky;
    z-index: 2;
    top: 0;
  }

  & > [data-virtual-keyboard-region="top"]:has([data-scroll-header]) {
    display: contents;
  }

  &:not([data-scrolled]) [data-scroll-header] {
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transform: translateY(-8px);
  }

  &[data-internal-scroll] > [data-virtual-keyboard-region="content"] {
    min-height: calc(
      100 * var(--virtual-keyboard-svh, 1svh) - var(--virtual-keyboard-top-height, 0px) -
        var(--virtual-keyboard-bottom-height, 0px)
    );
  }

  &[data-internal-scroll][data-virtual-keyboard-open] > [data-virtual-keyboard-region="content"],
  &[data-internal-scroll]:has(
      input:focus,
      textarea:focus,
      select:focus,
      [contenteditable="true"]:focus
    )
    > [data-virtual-keyboard-region="content"] {
    min-height: calc(
      100 * var(--virtual-keyboard-svh, 1svh) - var(--virtual-keyboard-top-height, 0px) -
        var(--virtual-keyboard-bottom-height, 0px) + 1px
    );
  }

  & > [data-virtual-keyboard-region="bottom"] {
    position: sticky;
    z-index: 2;
    bottom: 0;
  }

  &[data-scrolled] > [data-virtual-keyboard-region="bottom"] {
    --editor-menu-top-clearance: var(--scroll-header-height, 0px);
  }

  /* With less than one usable row between bars, the temporary menu can cover the header. */
  & > [data-virtual-keyboard-region="bottom"]:has(.editor-insert-menu[data-overlay-header]) {
    --editor-menu-top-clearance: 0px;
    z-index: 5;
  }
`;

const px = (value: string) => Number.parseFloat(value) || 0;

function syncNoticeRoom(root: HTMLElement) {
  const space = root.querySelector<HTMLElement>(".editor-error-space");
  const notice = space?.querySelector<HTMLElement>(".editor-error");
  const details = notice?.querySelector("p");
  const footer = notice?.querySelector<HTMLElement>(".editor-error-actions");
  const button = footer?.querySelector("button");
  if (!space || !notice || !details || !footer || !button) {
    root.removeAttribute("data-save-notice-too-small");
    return;
  }

  // The button's computed minimum remains measurable when the notice is hidden.
  // Keep a complete line of detail above the actual, nonshrinking footer.
  const frame = getComputedStyle(notice);
  const control = getComputedStyle(button);
  const footerHeight = Math.max(footer.offsetHeight, px(control.minHeight), px(control.lineHeight));
  const minHeight =
    footerHeight +
    px(getComputedStyle(footer).marginTop) +
    px(frame.paddingTop) +
    px(frame.paddingBottom) +
    px(frame.borderTopWidth) +
    px(frame.borderBottomWidth) +
    px(getComputedStyle(details).lineHeight);
  // The three full-width glyphs in 閉じる must fit without breaking the footer.
  const minWidth =
    3 * px(control.fontSize) +
    px(control.paddingLeft) +
    px(control.paddingRight) +
    px(frame.paddingLeft) +
    px(frame.paddingRight) +
    px(frame.borderLeftWidth) +
    px(frame.borderRightWidth);
  root.toggleAttribute(
    "data-save-notice-too-small",
    space.clientHeight < minHeight || space.clientWidth < minWidth,
  );
}

function syncPannedRecovery(root: HTMLElement, viewport: VisualViewport) {
  const cropped =
    viewport.scale > 1 ||
    viewport.offsetLeft !== 0 ||
    viewport.width + 1 < root.ownerDocument.documentElement.clientWidth;
  const placement = root.hasAttribute("data-scrolled") ? "sticky" : "inline";
  for (const action of ["login", "retry"] as const) {
    const flag = `data-${action}-offscreen`;
    const previous = root.hasAttribute(flag);
    if (!cropped && !previous) continue;
    const inHeader = root.querySelector<HTMLElement>(
      `[data-scroll-actions="${placement}"] [data-scroll-action="${action}"]`,
    );
    const inViewport = root.querySelector<HTMLElement>(`[data-viewport-recovery="${action}"]`);
    const rect = cropped && inHeader && inViewport ? inHeader.getBoundingClientRect() : null;
    const touchSize = inHeader
      ? px(getComputedStyle(inHeader).getPropertyValue("--article-topbar-touch-size"))
      : 0;
    // The header uses a centered pseudo-element to enlarge the actual hit box.
    const padX = rect ? Math.max(0, (touchSize - rect.width) / 2) : 0;
    const padY = rect ? Math.max(0, (touchSize - rect.height) / 2) : 0;
    const outside =
      !!rect &&
      (rect.left - padX < viewport.offsetLeft ||
        rect.right + padX > viewport.offsetLeft + viewport.width ||
        rect.top - padY < viewport.offsetTop ||
        rect.bottom + padY > viewport.offsetTop + viewport.height);
    if (outside === previous) continue;
    const focused = root.ownerDocument.activeElement;
    const equivalent =
      focused && focused === (outside ? inHeader : inViewport)
        ? outside
          ? inViewport
          : inHeader
        : null;
    root.toggleAttribute(flag, outside);
    equivalent?.focus({ preventScroll: true });
  }
}

export const VirtualKeyboardViewport = component$((props: { internalScroll: boolean }) => {
  const viewportRef = useSignal<HTMLElement>();

  // visualViewport is browser-only state. Running at document-ready keeps the
  // initial SSR static while installing the iOS keyboard workaround promptly.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(
    ({ cleanup, track }) => {
      const internalScroll = track(() => props.internalScroll);
      const root = viewportRef.value;
      if (!root) return;

      // Change the scroll owner and transfer its position together. Binding this
      // attribute in JSX would collapse the document before we could read scrollY.
      if (internalScroll !== root.hasAttribute("data-internal-scroll")) {
        const scrollTop = internalScroll ? window.scrollY : root.scrollTop;
        root.toggleAttribute("data-internal-scroll", internalScroll);
        if (internalScroll) {
          window.scrollTo(0, 0);
          root.scrollTop = scrollTop;
        } else {
          window.scrollTo(0, scrollTop);
        }
      }
      if (!internalScroll) {
        root.removeAttribute("data-virtual-keyboard-open");
        root.style.removeProperty("--virtual-keyboard-svh");
        root.style.removeProperty("--visual-viewport-offset-top");
      }

      const top = root.querySelector<HTMLElement>('[data-virtual-keyboard-region="top"]');
      const bottom = root.querySelector<HTMLElement>('[data-virtual-keyboard-region="bottom"]');
      const scrollHeader = top?.querySelector<HTMLElement>("[data-scroll-header]");
      // ResizeObserver already has post-layout sizes. Reading offsetHeight here
      // would synchronously lay out the page again after other DOM updates.
      const resizeObserver = new ResizeObserver((entries) => {
        const sizes = entries.map((entry) => ({
          property:
            entry.target === scrollHeader
              ? "--scroll-header-height"
              : entry.target === top
                ? "--virtual-keyboard-top-height"
                : "--virtual-keyboard-bottom-height",
          // Match offsetHeight's integer border-box dimensions.
          value: `${Math.round(entry.borderBoxSize[0]?.blockSize ?? (entry.target instanceof HTMLElement ? entry.target.offsetHeight : entry.contentRect.height))}px`,
        }));
        for (const { property, value } of sizes) {
          if (root.style.getPropertyValue(property) !== value)
            root.style.setProperty(property, value);
        }
      });
      if (top) resizeObserver.observe(top, { box: "border-box" });
      if (scrollHeader) resizeObserver.observe(scrollHeader, { box: "border-box" });
      if (bottom) resizeObserver.observe(bottom, { box: "border-box" });

      const syncScroll = () => {
        const scrolled = (internalScroll ? root.scrollTop : window.scrollY) > 0;
        if (scrolled === root.hasAttribute("data-scrolled")) return;
        const currentPlacement = scrolled ? "inline" : "sticky";
        const nextPlacement = scrolled ? "sticky" : "inline";
        const focused = root.ownerDocument.activeElement;
        const action =
          focused &&
          root.contains(focused) &&
          focused.closest(`[data-scroll-actions="${currentPlacement}"]`)
            ? focused.getAttribute("data-scroll-action")
            : null;
        // When these rows replace each other, keep keyboard focus on the
        // equivalent control without pulling the scroller toward it.
        const target =
          action &&
          getComputedStyle(root).getPropertyValue("--article-topbar-inactive-actions").trim() ===
            "hidden"
            ? root.querySelector<HTMLElement>(
                `[data-scroll-actions="${nextPlacement}"] [data-scroll-action="${CSS.escape(action)}"]`,
              )
            : null;
        root.toggleAttribute("data-scrolled", scrolled);
        if (target && !(target instanceof HTMLButtonElement && target.disabled))
          target.focus({ preventScroll: true });
      };
      const scroller = internalScroll ? root : window;
      syncScroll();
      scroller.addEventListener("scroll", syncScroll, { passive: true });
      cleanup(() => {
        resizeObserver.disconnect();
        scroller.removeEventListener("scroll", syncScroll);
      });

      const visualViewport = window.visualViewport;
      const isIOS =
        /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      if (!visualViewport) return;
      const trackKeyboard = internalScroll && isIOS;

      let previousHeight: number | undefined;
      let previousOffsetTop: number | undefined;
      let animationFrame = 0;
      let resized = false;

      // iOS fires several viewport events per frame; one read and one write pass serve
      // them all, so a later callback never reads layout the earlier one just dirtied.
      const syncVisualViewport = (event?: Event) => {
        resized ||= event?.type === "resize";
        if (animationFrame) return;
        animationFrame = requestAnimationFrame(() => {
          animationFrame = 0;
          const wasResized = resized;
          resized = false;
          const actualHeight = visualViewport.height;
          const height = actualHeight * visualViewport.scale;
          const offsetTop = visualViewport.offsetTop;
          const keyboardOpen = height + 10 < document.documentElement.clientHeight;
          const focused = root.ownerDocument.activeElement;
          const notice = focused?.closest(".editor-error");
          for (const [property, size] of [
            ["--visual-viewport-height", actualHeight],
            ["--visual-viewport-notice-top", offsetTop],
            ["--visual-viewport-width", visualViewport.width],
            ["--visual-viewport-offset-left", visualViewport.offsetLeft],
          ] as const) {
            const value = `${size}px`;
            if (root.style.getPropertyValue(property) !== value)
              root.style.setProperty(property, value);
          }
          if (trackKeyboard) {
            if (previousHeight !== height) {
              previousHeight = height;
              root.style.setProperty("--virtual-keyboard-svh", `${height * 0.01}px`);
            }

            if (previousOffsetTop !== offsetTop) {
              const scrollOffset = offsetTop - (previousOffsetTop ?? offsetTop);
              previousOffsetTop = offsetTop;
              if (wasResized && scrollOffset) root.scrollBy(0, scrollOffset);
              root.style.setProperty("--visual-viewport-offset-top", `${offsetTop}px`);
            }

            if (keyboardOpen) {
              root.setAttribute("data-virtual-keyboard-open", "");
            } else {
              root.removeAttribute("data-virtual-keyboard-open");
            }
          }

          syncPannedRecovery(root, visualViewport);
          const strip = root.querySelector<HTMLElement>(".editor-recovery-strip");
          const stripSize = strip?.offsetHeight ? `${strip.offsetHeight + 4}px` : "";
          if (root.style.getPropertyValue("--editor-recovery-strip-size") !== stripSize)
            root.style.setProperty("--editor-recovery-strip-size", stripSize);
          syncNoticeRoom(root);
          const active = root.ownerDocument.activeElement;
          if (strip?.contains(active) && active instanceof HTMLElement) {
            // Reveal a focused action after resizing only within the recovery strip.
            const frame = strip.getBoundingClientRect();
            const target = active.getBoundingClientRect();
            const clipTop = frame.top + strip.clientTop;
            const clipBottom = clipTop + strip.clientHeight;
            if (target.top < clipTop) strip.scrollTop += target.top - clipTop;
            else if (target.bottom > clipBottom) strip.scrollTop += target.bottom - clipBottom;
          }
          if (
            notice &&
            root.contains(notice) &&
            getComputedStyle(notice).display === "none" &&
            (root.ownerDocument.activeElement === focused ||
              root.ownerDocument.activeElement === root.ownerDocument.body)
          ) {
            const placement = root.hasAttribute("data-scrolled") ? "sticky" : "inline";
            const row = root.querySelector(`[data-scroll-actions="${placement}"]`);
            const action = row?.querySelector("[data-save-login]") ? "login" : "retry";
            const target = root.hasAttribute(`data-${action}-offscreen`)
              ? root.querySelector<HTMLElement>(`[data-viewport-recovery="${action}"]`)
              : row?.querySelector<HTMLElement>(`[data-scroll-action="${action}"]`);
            target?.focus({ preventScroll: true });
          }
        });
      };

      const recoveryObserver = new MutationObserver(() => syncVisualViewport());
      for (const row of root.querySelectorAll("[data-scroll-actions]"))
        recoveryObserver.observe(row, { subtree: true, childList: true, characterData: true });
      const syncPannedScroll = () => {
        if (
          visualViewport.scale !== 1 ||
          root.matches("[data-retry-offscreen], [data-login-offscreen]")
        )
          syncVisualViewport();
      };
      scroller.addEventListener("scroll", syncPannedScroll, { passive: true });
      syncVisualViewport();
      visualViewport.addEventListener("resize", syncVisualViewport);
      visualViewport.addEventListener("scroll", syncVisualViewport);
      cleanup(() => {
        cancelAnimationFrame(animationFrame);
        recoveryObserver.disconnect();
        scroller.removeEventListener("scroll", syncPannedScroll);
        visualViewport.removeEventListener("resize", syncVisualViewport);
        visualViewport.removeEventListener("scroll", syncVisualViewport);
      });
    },
    { strategy: "document-ready" },
  );

  return (
    <div
      ref={viewportRef}
      data-virtual-keyboard-viewport
      tabIndex={-1}
      css={virtualKeyboardViewportStyles}
    >
      <div data-virtual-keyboard-region="top">
        <Slot name="top" />
      </div>
      <div data-virtual-keyboard-region="content">
        <Slot />
      </div>
      <div data-virtual-keyboard-region="bottom">
        <Slot name="bottom" />
      </div>
      <Slot name="overlay" />
    </div>
  );
});
