import { expect, test as playwrightTest, type Page } from "@playwright/test";
import type { RegisteredTool } from "../../src/webmcp/browser";
import { isRecord } from "../../src/content/record";

declare global {
  interface Window {
    webMcpTestTools: Map<string, RegisteredTool>;
  }
}

async function editorState(page: Page) {
  await page.waitForFunction(() => window.webMcpTestTools?.has("get_editor_state"));
  const result = await page.evaluate(async () =>
    window.webMcpTestTools.get("get_editor_state")!.execute({}),
  );
  if (!isRecord(result) || !result.ok || !isRecord(result.data))
    throw new Error(`Invalid editor state: ${JSON.stringify(result)}`);
  return result.data;
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-virtual-keyboard-viewport]")!;
    return {
      scroll: root.hasAttribute("data-internal-scroll") ? root.scrollTop : window.scrollY,
      rects: [
        ".article-topbar",
        ".article-header-edit",
        ".article-sticky-edit",
        "main.paper header",
        "article",
        "article .ProseMirror > :first-child",
        ".page-footer",
      ].map((selector) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height];
      }),
    };
  });
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

async function caretPosition(page: Page) {
  return page.evaluate(() => {
    const selection = window.getSelection()!;
    const { x, y } = selection.getRangeAt(0).getBoundingClientRect();
    return { x, y, offset: selection.anchorOffset };
  });
}

function sameLayout(before: Awaited<ReturnType<typeof layout>>, after: typeof before) {
  expect(Math.abs(after.scroll - before.scroll), "scroll").toBeLessThanOrEqual(1);
  before.rects.forEach((rect, i) =>
    rect.forEach((value, j) =>
      expect(Math.abs(after.rects[i][j] - value), `element ${i}, axis ${j}`).toBeLessThanOrEqual(1),
    ),
  );
}

async function expectTopbarTextAligned(page: Page, sticky: boolean, compareSite = true) {
  const topbar = page.locator(sticky ? "[data-site-header] .site-topbar" : ".article-topbar");
  const positions = await topbar.evaluate((bar) => {
    const center = (element: Element) => {
      const range = bar.ownerDocument.createRange();
      range.selectNodeContents(element);
      const { y, height } = range.getBoundingClientRect();
      return y + height / 2;
    };
    return {
      site: center(bar.querySelector(".site-link")!),
      controls: [...bar.querySelectorAll(".article-edit-controls > *")].map(
        (control) =>
          [
            control.textContent.trim(),
            center(control.querySelector("[data-save-status]") ?? control),
          ] as const,
      ),
    };
  });
  const edit = positions.controls.at(-1)![1];
  if (compareSite)
    expect(Math.abs(edit - positions.site), "site name to edit label center").toBeLessThanOrEqual(
      1,
    );
  for (const [label, y] of positions.controls)
    expect(Math.abs(y - edit), `${label} to edit label center`).toBeLessThan(1);
}

async function expectHeaderActionsUnobstructed(page: Page, sticky: boolean, stacked: boolean) {
  const bar = page.locator(sticky ? "[data-site-header] .site-topbar" : ".article-topbar");
  const geometry = await bar.evaluate((row) => {
    const brand = row.querySelector(".site-link")!.getBoundingClientRect();
    const status = row.querySelector("[data-save-status]")!.getBoundingClientRect();
    const targets = [...row.querySelectorAll(".article-edit-controls button")].map((button) => {
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const reachable = [0, 21, -21].every(
        (delta) =>
          button.contains(row.ownerDocument.elementFromPoint(x + delta, y)) &&
          button.contains(row.ownerDocument.elementFromPoint(x, y + delta)),
      );
      return { x, reachable, bottom: Math.max(rect.bottom, y + 22) };
    });
    return {
      brand: { right: brand.right, bottom: brand.bottom },
      status: { left: status.left, top: status.top },
      targets,
      coarse: row.ownerDocument.defaultView!.matchMedia("(pointer: coarse)").matches,
      bottom: row.getBoundingClientRect().bottom,
    };
  });
  if (geometry.coarse) expect(geometry.targets.every((target) => target.reachable)).toBe(true);
  if (stacked) {
    expect(geometry.status.top).toBeGreaterThanOrEqual(geometry.brand.bottom);
    for (let i = 1; i < geometry.targets.length; i++)
      expect(geometry.targets[i].x - geometry.targets[i - 1].x).toBeGreaterThanOrEqual(44);
  } else {
    expect(geometry.status.left).toBeGreaterThanOrEqual(geometry.brand.right);
  }
  return Math.max(geometry.bottom, ...geometry.targets.map((target) => target.bottom));
}

async function expectAlertJustBelowInlineTargets(page: Page, hitBottom: number) {
  const notice = page.locator(".editor-error");
  await expect(notice).toBeVisible();
  const gap = (await notice.boundingBox())!.y - hitBottom;
  expect(gap).toBeGreaterThanOrEqual(4);
  expect(gap).toBeLessThanOrEqual(8);
}

const touchTest = playwrightTest.extend({ hasTouch: true });

for (const width of [1280, 390, 320]) {
  const test = width <= 390 ? touchTest : playwrightTest;
  test(`fresh editor keeps saved state and original control geometry at ${width}px`, async ({
    page,
    baseURL,
    browserName,
  }) => {
    test.setTimeout(90000);
    page.setDefaultNavigationTimeout(15000);
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL! }]);
    if (width === 320) {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "platform", { configurable: true, get: () => "MacIntel" });
        Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
      });
    }
    await page.addInitScript(() => {
      window.webMcpTestTools = new Map<string, RegisteredTool>();
      Object.defineProperty(document, "modelContext", {
        configurable: true,
        value: {
          registerTool(tool: RegisteredTool, options?: { signal?: AbortSignal }) {
            window.webMcpTestTools.set(tool.name, tool);
            options?.signal?.addEventListener("abort", () =>
              window.webMcpTestTools.delete(tool.name),
            );
          },
        },
      });
    });
    const remote = async (name: string, input: object) => {
      const response = await page.request.post("/api/webmcp", {
        headers: { Origin: baseURL! },
        data: { name, input },
      });
      const result = await response.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return result.data;
    };
    const { id } = await remote("create_draft", { requestId: `clean-${width}-${Date.now()}` });
    const original = await remote("get_post", { identifier: id });
    const response = await page.request.post(`/api/posts/${id}`, {
      headers: { Origin: baseURL! },
      data: {
        expectedVersion: original.version,
        intent: "publish",
        title: "折り返しを含む長い記事タイトルでDraft更新と編集ボタンの位置を確認する",
        subtitle: "",
        description: "",
        tags: ["検証", "下書き", "編集"],
        publishedAt: "2026-09-30",
        alias: "",
        editingState: null,
        body: {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [{ type: "text", text: "保存状態" }],
            },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "リンクと太字の本文",
                  marks: [
                    { type: "bold" },
                    { type: "link", attrs: { href: "https://example.com" } },
                  ],
                },
              ],
            },
            ...Array.from({ length: 32 }, (_, i) => ({
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `段落${i + 1}。変更のない編集切替とスクロール位置を確認する。`,
                },
              ],
            })),
          ],
        },
        formatVersion: 2,
        bodyFormat: "tiptap-json",
        contentSchemaVersion: 1,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const saved = await remote("get_post", { identifier: id });
    const requests: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith(`/api/posts/${id}`))
        requests.push(request.postDataJSON());
    });
    try {
      await page.goto(`/blog/${id}`);
      await page.evaluate(() => document.fonts.ready);
      expect((await editorState(page)).dirty).toBe(false);
      const alignment = await page.evaluate(() => {
        const button = document.querySelector(".article-header-edit")!;
        const range = document.createRange();
        range.selectNodeContents(button);
        const text = range.getBoundingClientRect();
        const inkSample = document.createElement("span");
        inkSample.hidden = true;
        inkSample.style.color = "var(--ink)";
        button.appendChild(inkSample);
        const ink = getComputedStyle(inkSample).color;
        inkSample.remove();
        return {
          right: text.right - document.querySelector("article")!.getBoundingClientRect().right,
          padding: getComputedStyle(button).paddingRight,
          color: getComputedStyle(button).color,
          weight: getComputedStyle(button).fontWeight,
          ink,
          muted: getComputedStyle(button.parentElement!).color,
        };
      });
      expect(Math.abs(alignment.right)).toBeLessThanOrEqual(1);
      expect(alignment.padding).toBe("6px");
      expect(alignment.color).toBe(alignment.ink);
      expect(alignment.color).not.toBe(alignment.muted);
      expect(alignment.weight).toBe("600");
      await page.screenshot({ path: `.cache/draft-fixed-${browserName}-${width}-view.png` });
      for (const scroll of [0, 400]) {
        await page.evaluate((y) => window.scrollTo(0, y), scroll);
        const button = page.locator(scroll ? ".article-sticky-edit" : ".article-header-edit");
        if (scroll) await expect(page.locator("[data-site-header]")).toHaveCSS("opacity", "1");
        for (let cycle = 0; cycle < 2; cycle++) {
          const before = await layout(page);
          await expectTopbarTextAligned(page, Boolean(scroll));
          await button.click();
          await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit");
          await expect(page.locator('[data-article-field="title"]')).toHaveAttribute(
            "contenteditable",
            "true",
          );
          await expect(page.locator(".article-topbar [data-save-status]")).toHaveText(
            "下書き保存済み",
          );
          if (!scroll)
            await page.locator('[data-article-field="subtitle"]').evaluate((element) => {
              if (element instanceof HTMLElement) element.focus({ preventScroll: true });
            });
          expect((await editorState(page)).dirty).toBe(false);
          sameLayout(before, await layout(page));
          await expectTopbarTextAligned(page, Boolean(scroll));
          if (cycle === 0)
            await page.screenshot({
              path: `.cache/draft-fixed-${browserName}-${width}-edit-${scroll}.png`,
            });
          if (scroll) {
            // Locator.click scrolls the sticky control's inner scroller before
            // clicking it, even when the visible control is already under the pointer.
            const box = (await button.boundingBox())!;
            const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            expect(
              await button.evaluate(
                (element, { x, y }) =>
                  element.contains(element.ownerDocument.elementFromPoint(x, y)),
                point,
              ),
            ).toBe(true);
            await page.mouse.click(point.x, point.y);
          } else {
            await button.click();
          }
          await expect(button).toHaveText("編集");
          await expect(page.locator("[data-internal-scroll]")).toHaveCount(0);
          sameLayout(before, await layout(page));
          await expectTopbarTextAligned(page, Boolean(scroll));
          expect((await editorState(page)).dirty).toBe(false);
        }
      }
      expect(requests).toHaveLength(0);
      const unchanged = await remote("get_post", { identifier: id });
      expect(unchanged.version).toBe(saved.version);
      expect(unchanged.has_draft).toBe(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator(".article-header-edit").click();
      await expect(page.locator('[data-article-field="title"]')).toHaveAttribute(
        "contenteditable",
        "true",
      );
      if (width === 320) {
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
      }
      let failedSaves = 0;
      let failureStatus = 500;
      const firstError = deferred();
      const keyboardRetryError = deferred();
      await page.route(`**/api/posts/${id}`, async (route) => {
        failedSaves++;
        if (failedSaves === 1) await firstError.promise;
        if (width === 390 && failedSaves === 3) await keyboardRetryError.promise;
        return route.fulfill({
          status: failureStatus,
          contentType: "application/json",
          body: JSON.stringify({
            message:
              "保存できませんでした。通信状況を確認してから、もう一度お試しください。入力した内容はこの画面に残っています。",
          }),
        });
      });
      await page.locator('[data-article-field="title"]').fill("実際の変更");
      const state = page.locator(".article-topbar [data-save-status]");
      const titleField = page.locator('[data-article-field="title"]');
      await expect(state).toHaveAttribute("data-save-state", "pending");
      const pendingLayout = await layout(page);
      const pendingCaret = await caretPosition(page);
      expect(pendingLayout.scroll).toBe(0);
      const initialRetry = page.locator(".article-topbar").getByRole("button", { name: "再試行" });
      if (width === 390) {
        // Let the first scheduled save encounter the real offline branch;
        // no previous HTTP rejection can leave this edit stalled.
        await page.context().setOffline(true);
        try {
          await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
          await expect(page.locator(".editor-error")).toContainText(
            "オフラインです。接続が戻ると保存します。",
            { timeout: 15_000 },
          );
          expect(failedSaves).toBe(0);
          sameLayout(pendingLayout, await layout(page));
          await expect(titleField).toBeFocused();
          expect(await caretPosition(page)).toEqual(pendingCaret);
          await initialRetry.focus();
          await expect(initialRetry).toBeFocused();
        } finally {
          await page.context().setOffline(false);
        }
      }
      // 自動保存は入力の約2秒後に送る。
      try {
        await expect(state).toHaveAttribute("data-save-state", "saving");
        sameLayout(pendingLayout, await layout(page));
        if (width === 390) {
          await expect(initialRetry).toBeFocused();
          await expect(initialRetry).toHaveAttribute("aria-disabled", "true");
        }
      } finally {
        firstError.resolve();
      }
      await expect(state).toHaveText("保存失敗", { timeout: 15_000 });
      sameLayout(pendingLayout, await layout(page));
      if (width === 390) {
        await expect(initialRetry).toBeFocused();
      } else {
        await expect(titleField).toBeFocused();
        expect(await caretPosition(page)).toEqual(pendingCaret);
      }
      await expectTopbarTextAligned(page, false);
      const hitBottom = await expectHeaderActionsUnobstructed(page, false, false);
      if (width === 390) {
        await expectAlertJustBelowInlineTargets(page, hitBottom);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        for (const viewportWidth of [390, 360]) {
          await page.setViewportSize({ width: viewportWidth, height: 900 });
          await expectTopbarTextAligned(page, false);
          const enlargedHitBottom = await expectHeaderActionsUnobstructed(page, false, false);
          await expectAlertJustBelowInlineTargets(page, enlargedHitBottom);
          await page.screenshot({ path: `.cache/draft-inline-long-error-${viewportWidth}.png` });
        }
        const inlineRetry = page.locator(".article-topbar").getByRole("button", { name: "再試行" });
        const lowerTarget = (await inlineRetry.boundingBox())!;
        await page.touchscreen.tap(
          lowerTarget.x + lowerTarget.width / 2,
          lowerTarget.y + lowerTarget.height / 2 + 21,
        );
        await expect.poll(() => failedSaves).toBe(2);
        await expect(state).toHaveText("保存失敗");

        const scroller = page.locator("[data-internal-scroll]");
        await scroller.evaluate((element) => {
          element.scrollTop = 20;
        });
        const sticky = page.locator("[data-site-header]");
        const stickyState = sticky.locator("[data-save-status]");
        const stickyRetry = sticky.getByRole("button", { name: "再試行" });
        const publish = page.getByRole("button", { name: "公開に反映する前に確認" });
        await expect(sticky).toHaveCSS("opacity", "1");
        await expect(page.getByRole("button", { name: "再試行" })).toHaveCount(1);
        await expect(publish).toHaveCount(1);
        await expectHeaderActionsUnobstructed(page, true, false);
        await stickyRetry.focus();
        await page.keyboard.press("Enter");
        try {
          await expect(stickyState).toHaveText("保存中…");
          await expect(stickyRetry).toBeFocused();
          await expect(stickyRetry).toHaveAttribute("aria-disabled", "true");
          await expect(publish).toHaveCount(1);
          await page.keyboard.press("Enter");
          await expect.poll(() => failedSaves).toBe(3);
        } finally {
          keyboardRetryError.resolve();
        }
        await expect(stickyState).toHaveText("保存失敗");
        await expect(stickyRetry).toBeFocused();
        await expect(publish).toHaveCount(1);
      }
      if (width === 320) {
        const notice = page.locator(".editor-error");
        await expectAlertJustBelowInlineTargets(page, hitBottom);
        await page.screenshot({ path: ".cache/draft-narrow-save-error-inline.png" });
        const scroller = page.locator("[data-virtual-keyboard-viewport][data-internal-scroll]");
        const sticky = page.locator("[data-site-header]");
        const inline = page.locator(".article-topbar");
        const inlineRetry = inline.getByRole("button", { name: "再試行" });
        const stickyRetry = sticky.getByRole("button", { name: "再試行" });
        await inlineRetry.focus();
        const bodyTop = (await page.locator("main.paper header").boundingBox())!.y;
        for (const offset of [1, 20, 40, 20, 0]) {
          await scroller.evaluate((element, y) => {
            element.scrollTop = y;
          }, offset);
          await expect(sticky).toHaveCSS("opacity", offset ? "1" : "0");
          await expect(page.getByRole("button", { name: "再試行" })).toHaveCount(1);
          await expect(offset ? stickyRetry : inlineRetry).toBeFocused();
          await expectHeaderActionsUnobstructed(page, offset > 0, false);
          const scrollAndBody = await scroller.evaluate((element) => ({
            scroll: element.scrollTop,
            body: element.querySelector("main.paper header")!.getBoundingClientRect().top,
          }));
          expect(scrollAndBody.scroll).toBe(offset);
          expect(Math.abs(scrollAndBody.body + offset - bodyTop)).toBeLessThanOrEqual(1);
          await expect(notice).toBeVisible();
        }
        await scroller.evaluate((element) => {
          element.scrollTop = 400;
        });
        await expect(sticky).toHaveCSS("opacity", "1");
        await expectTopbarTextAligned(page, true);
        await expectHeaderActionsUnobstructed(page, true, false);
        await expect(notice).toBeVisible();
        const ordinaryNoticeTop = (await notice.boundingBox())!.y;
        const viewportSize = await page.evaluate(() => window.visualViewport!.height);
        const field = page.locator('[data-article-field="title"]');
        await field.evaluate((element) => element.focus({ preventScroll: true }));
        const setViewport = async (
          height: number,
          top: number,
          visualWidth = 320,
          left = 0,
          scale = 1,
        ) => {
          await page.evaluate(
            ([vvHeight, vvTop, vvWidth, vvLeft, vvScale]) => {
              const viewport = window.visualViewport!;
              Object.defineProperties(viewport, {
                height: { configurable: true, get: () => vvHeight },
                offsetTop: { configurable: true, get: () => vvTop },
                width: { configurable: true, get: () => vvWidth },
                offsetLeft: { configurable: true, get: () => vvLeft },
                scale: { configurable: true, get: () => vvScale },
              });
              viewport.dispatchEvent(new Event("resize"));
            },
            [height, top, visualWidth, left, scale],
          );
        };
        await setViewport(260, 100);
        await expect(scroller).toHaveAttribute("data-virtual-keyboard-open", "");
        await expect
          .poll(async () => (await notice.boundingBox())!.y)
          .toBe(ordinaryNoticeTop + 100);
        await expectHeaderActionsUnobstructed(page, true, false);
        await expect(field).toBeFocused();
        const details = notice.locator("p");
        const scrollable = await details.evaluate((element) => {
          const { clientHeight, scrollHeight } = element;
          element.scrollTop = scrollHeight;
          return clientHeight > 0 && scrollHeight > clientHeight && element.scrollTop > 0;
        });
        expect(scrollable).toBe(true);
        const close = notice.getByRole("button", { name: "閉じる" });
        const closeTarget = (await close.boundingBox())!;
        const dock = (await page.locator(".editor-dock").boundingBox())!;
        expect(closeTarget.y + closeTarget.height).toBeLessThanOrEqual(dock.y);
        await page.screenshot({ path: ".cache/draft-narrow-save-error-keyboard.png" });
        await close.tap();
        await expect(notice).toHaveCount(0);
        const retry = sticky.getByRole("button", { name: "再試行" });
        const box = (await retry.boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await expect.poll(() => failedSaves).toBe(2);
        await expect(sticky.locator("[data-save-status]")).toHaveText("保存失敗");
        await expect(notice).toBeVisible();

        // The scroller uses normalized CSS size, but the notice must fit the actual panned view.
        await setViewport(250, 100, 230, 60, 1.5);
        await expect.poll(async () => (await scroller.boundingBox())!.height).toBe(375);
        const panned = (await notice.boundingBox())!;
        expect(panned.x).toBeGreaterThanOrEqual(60);
        expect(panned.x + panned.width).toBeLessThanOrEqual(290);
        expect(panned.y).toBeGreaterThanOrEqual(100);
        expect(panned.y + panned.height).toBeLessThanOrEqual(350);
        await close.focus();
        await setViewport(150, 100, 230, 60, 1.5);
        await expect(notice).toBeHidden();
        await expect(retry).toBeFocused();
        failureStatus = 401;
        await page.keyboard.press("Enter");
        await expect(sticky.locator("[data-save-status]")).toHaveText("要ログイン");
        await expect(notice).toBeHidden();
        const login = sticky.getByRole("link", { name: "ログイン" });
        await expect(login).toHaveAttribute("href", "/auth/login");
        await expect(login).toHaveAttribute("target", "_blank");
        await expect(login).toBeVisible();
        expect(
          await login.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(
              el.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
            );
          }),
        ).toBe(true);

        const strip = page.locator(".editor-recovery-strip");
        const visibleLogin = strip.getByRole("link", { name: "ログイン" });
        const visibleRetry = strip.getByRole("button", { name: "再試行" });
        await login.evaluate((element) => element.focus({ preventScroll: true }));
        const headerLogin = (await login.boundingBox())!;
        // Keep the center visible but clip the end of the actual target.
        await setViewport(150, 100, Math.floor(headerLogin.x + headerLogin.width * 0.75), 0, 2);
        await expect(visibleLogin).toBeFocused();
        await setViewport(250, 0, 320, 0, 4);
        await expect(login).toBeFocused();
        const restoredLogin = (await login.boundingBox())!;
        const verticalCrop = Math.ceil(restoredLogin.y + restoredLogin.height * 0.25);
        await setViewport(250, verticalCrop, 320, 0, 4);
        await expect(visibleLogin).toBeFocused();

        // At fourfold zoom both recovery controls must fit the left 80 CSS px.
        await setViewport(150, 100, 80, 0, 4);
        await expect(visibleLogin).toBeFocused();
        await expect(visibleLogin).toHaveAttribute("href", "/auth/login");
        await expect(page.getByRole("link", { name: "ログイン" })).toHaveCount(1);
        await expect(page.getByRole("button", { name: "再試行" })).toHaveCount(1);
        for (const action of [visibleLogin, visibleRetry]) {
          const rect = (await action.boundingBox())!;
          expect(rect.width, (await action.textContent()) || "").toBeGreaterThanOrEqual(44);
          expect(rect.height, (await action.textContent()) || "").toBeGreaterThanOrEqual(44);
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual(80);
          expect(rect.y).toBeGreaterThanOrEqual(100);
          expect(rect.y + rect.height).toBeLessThanOrEqual(250);
          const sample = await action.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const x = r.x + r.width / 2;
            const y = r.y + r.height / 2;
            const range = el.ownerDocument.createRange();
            range.selectNodeContents(el);
            const label = range.getBoundingClientRect();
            return {
              oneLine:
                label.height <= 1.7 * Number.parseFloat(getComputedStyle(el).fontSize) &&
                label.left >= r.left &&
                label.right <= r.right,
              reachable: [-21, 0, 21].every(
                (d) =>
                  el.contains(el.ownerDocument.elementFromPoint(x + d, y)) &&
                  el.contains(el.ownerDocument.elementFromPoint(x, y + d)),
              ),
            };
          });
          expect(sample).toEqual({ oneLine: true, reachable: true });
        }
        const [loginBox, retryBox] = await Promise.all([
          visibleLogin.boundingBox(),
          visibleRetry.boundingBox(),
        ]);
        expect(loginBox!.y + loginBox!.height).toBeLessThanOrEqual(retryBox!.y);
        await page.screenshot({ path: ".cache/draft-narrow-panned-recovery.png" });

        // With the keyboard and this pan, the strip must scroll independently.
        await setViewport(82, 100, 80, 0, 4);
        await expect(scroller).toHaveAttribute("data-virtual-keyboard-open");
        await expect
          .poll(() => strip.evaluate((el) => el.scrollHeight > el.clientHeight))
          .toBe(true);
        const clippedLayout = await layout(page);
        await page.keyboard.press("Tab");
        await expect(visibleRetry).toBeFocused();
        const reachRetry = () =>
          visibleRetry.evaluate((el) => {
            const container = el.parentElement!;
            const rect = el.getBoundingClientRect();
            const frame = container.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            return {
              movedInsideStrip: container.scrollTop > 0,
              frameInsideViewport: frame.top >= 100 && frame.bottom <= 182,
              targetInsideFrame:
                rect.top >= frame.top + container.clientTop &&
                rect.bottom <= frame.top + container.clientTop + container.clientHeight,
              hit: [-21, 21].every((d) =>
                el.contains(el.ownerDocument.elementFromPoint(x, rect.top + rect.height / 2 + d)),
              ),
            };
          });
        await expect.poll(reachRetry).toEqual({
          movedInsideStrip: true,
          frameInsideViewport: true,
          targetInsideFrame: true,
          hit: true,
        });
        sameLayout(clippedLayout, await layout(page));
        await page.screenshot({ path: ".cache/draft-narrow-panned-keyboard.png" });
        failureStatus = 500;
        await visibleRetry.tap();
        await expect.poll(() => failedSaves).toBe(4);
        await expect(sticky.locator("[data-save-status]")).toHaveText("保存失敗");

        await setViewport(260, 100);
        await expect(notice).toBeVisible();
        await expect(strip).toBeHidden();
        await expect(retry).toBeVisible();
        await setViewport(viewportSize, 0);
        await expect(scroller).not.toHaveAttribute("data-virtual-keyboard-open");
        await expect.poll(async () => (await notice.boundingBox())!.y).toBe(ordinaryNoticeTop);
        await page.screenshot({ path: ".cache/draft-narrow-save-error-sticky.png" });
        await scroller.evaluate((element) => {
          element.scrollTop = 0;
        });
        await expect(sticky).toHaveCSS("opacity", "0");
        await expectHeaderActionsUnobstructed(page, false, false);
        await notice.getByRole("button", { name: "閉じる" }).tap();
        await expect(notice).toHaveCount(0);
        await expect(page.locator(".article-topbar [data-save-status]")).toHaveText("保存失敗");
      }
      const failedLayout = await layout(page);
      const retryResponse = deferred();
      const routePattern = `**/api/posts/${id}`;
      await page.unroute(routePattern);
      await page.route(routePattern, async (route) => {
        await retryResponse.promise;
        await route.continue();
      });
      const activeBar = page.locator(width === 390 ? "[data-site-header]" : ".article-topbar");
      const retry = activeBar.getByRole("button", { name: "再試行" });
      const activeState = activeBar.locator("[data-save-status]");
      const publish = page.getByRole("button", { name: "公開に反映する前に確認" });
      if (width <= 390) {
        await retry.focus();
        await page.keyboard.press("Enter");
      } else await retry.click();
      try {
        await expect(activeState).toHaveAttribute("data-save-state", "saving");
        sameLayout(failedLayout, await layout(page));
        if (width <= 390) {
          await expect(retry).toBeFocused();
          await expect(publish).toHaveCount(1);
        }
        if (width === 390) {
          await publish.evaluate((element) => element.focus({ preventScroll: true }));
          sameLayout(failedLayout, await layout(page));
        }
      } finally {
        retryResponse.resolve();
      }
      await expect(activeState).toHaveText("下書き保存済み");
      sameLayout(failedLayout, await layout(page));
      if (width === 320)
        await expect(activeBar.getByRole("button", { name: "完了" })).toBeFocused();
      if (width === 390) {
        await expect(publish).toHaveCount(1);
        await expect(publish).toBeFocused();
      }
      await page.unroute(routePattern);
      expect((await editorState(page)).dirty).toBe(false);
      const savedDraft = await remote("get_post", { identifier: id });
      expect(savedDraft.title).toBe("実際の変更");
      if (width === 320) {
        await page.addInitScript(
          ({ postId, version }) => {
            localStorage.setItem(
              `blog:draft-backup:${postId}`,
              JSON.stringify({
                postId,
                baseVersion: version,
                savedAt: Date.now(),
                draft: {
                  title: "端末からの合成テスト",
                  tags: [],
                  body: { type: "doc", content: [{ type: "paragraph" }] },
                },
              }),
            );
          },
          { postId: id, version: savedDraft.version },
        );
        await page.reload();
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        const inlineBar = page.locator(".article-topbar");
        await expect(inlineBar.getByRole("button", { name: "端末の写し" })).toBeVisible();
        await expect(inlineBar.locator("[data-save-status]")).toHaveText("下書き保存済み");
        await expectTopbarTextAligned(page, false, false);
        await expectHeaderActionsUnobstructed(page, false, true);
      }
    } finally {
      const post = await remote("get_post", { identifier: id });
      await remote("delete_post", { identifier: id, expectedVersion: post.version });
    }
  });
}
