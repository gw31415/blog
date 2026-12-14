import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";
import { CONTENT_SCHEMA_VERSION } from "../../src/content/document";

const tinyFixture = "/assets/materials/fiber-paper-9142573283.avif";
const largeFixture = "tests/layout/fixtures/reader-diagram.avif";
const largeLauncherName = /^図を拡大：「小さな文字も読み取れるか確かめるための/;
const largeViewerName = /^図の拡大表示\s+「小さな文字も読み取れるか確かめるための/;
const tinyLauncherName = "図を拡大：題名なしの画像 1";
const tinyViewerName = "図の拡大表示 題名なしの画像 1";
const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const figure = (src: string, alt: string, caption: string) => ({
  type: "figure",
  attrs: { src, alt },
  content: [caption ? paragraph(caption) : { type: "paragraph" }],
});

async function upload(
  page: Page,
  origin: string,
  id: string,
  file: string,
  width: number,
  height: number,
) {
  const bytes = readFileSync(file);
  const response = await page.request.post("/api/images", {
    headers: { Origin: origin },
    multipart: {
      postId: id,
      width: String(width),
      height: String(height),
      image: { name: "delivery.avif", mimeType: "image/avif", buffer: bytes },
      original: { name: "original.avif", mimeType: "image/avif", buffer: bytes },
    },
  });
  expect(response.status()).toBe(201);
  const { url } = await response.json();
  return new URL(url, origin).pathname;
}

async function swipe(touch: CDPSession, x: number, y: number, dx: number, dy: number) {
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (const step of [0.3, 0.6, 1]) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + dx * step, y: y + dy * step }],
    });
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

function scrollSnapshot(launcher: Locator) {
  return launcher.evaluate((trigger) => {
    const scroll = [window.scrollY];
    for (let element = trigger.parentElement; element; element = element.parentElement)
      if (element.scrollHeight > element.clientHeight) scroll.push(element.scrollTop);
    const box = trigger.getBoundingClientRect();
    return { scroll, top: Math.round(box.top), left: Math.round(box.left) };
  });
}

async function capture(page: Page, name: string) {
  if (process.env.BLOG_FIGURE_ZOOM_CAPTURE !== "1") return;
  const path = test.info().outputPath("proof-" + name + ".jpeg");
  await page.screenshot({ type: "jpeg", quality: 72, path });
  await test.info().attach(name, { path, contentType: "image/jpeg" });
}

for (const width of [320, 390, 1280]) {
  test(
    width + "px: public figure dialog and its native rendition fallback",
    async ({ page, browser, baseURL }) => {
      test.setTimeout(90_000);
      test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname));
      const origin = new URL(baseURL!).origin;
      const headers = { Origin: origin };
      const viewport = { width, height: 844 };
      await page.setViewportSize(viewport);
      await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: origin }]);
      const call = async (name: string, input: object) => {
        const response = await page.request.post("/api/webmcp", { headers, data: { name, input } });
        const result = await response.json();
        expect(result.ok, JSON.stringify(result)).toBe(true);
        return result.data;
      };
      const { id } = await call("create_draft", { requestId: randomUUID() });
      const plain = await browser.newContext({
        baseURL: origin,
        javaScriptEnabled: false,
        viewport,
      });
      const live = await browser.newContext({ baseURL: origin, viewport, hasTouch: width < 600 });
      try {
        const articlePath = "/blog/" + id;
        expect((await plain.request.get(articlePath)).status()).toBe(404);
        const large = await upload(page, origin, id, largeFixture, 1600, 2400);
        const tiny = await upload(page, origin, id, "public" + tinyFixture, 32, 32);
        const caption =
          "小さな文字も読み取れるか確かめるための、折り返しが必要な長い図の説明".repeat(3);
        const current = await call("get_post", { identifier: id });
        const published = await page.request.post("/api/posts/" + id, {
          headers,
          data: {
            expectedVersion: current.version,
            intent: "publish",
            status: "published",
            formatVersion: 2,
            bodyFormat: "tiptap-json",
            contentSchemaVersion: CONTENT_SCHEMA_VERSION,
            title: "図版の閲覧テスト",
            subtitle: "",
            description: "",
            tags: [],
            publishedAt: "2026-09-30",
            alias: "",
            editingState: null,
            body: {
              type: "doc",
              content: [
                ...Array.from({ length: 22 }, () => paragraph("図の前に表示される普通の文章です")),
                figure(tinyFixture, "既定の素材", "配信画像ではない素材"),
                figure(large, "詳細な合成図版", caption),
                figure(tiny, "小さな合成図版", ""),
                figure(
                  "/assets/figure-fixture-missing.avif",
                  "見つからない素材",
                  "欠落している画像",
                ),
                ...Array.from({ length: 6 }, () => paragraph("図の後に表示される普通の文章です")),
              ],
            },
          },
        });
        expect(published.ok(), await published.text()).toBe(true);

        const reader = await plain.newPage();
        const initialRequests: string[] = [];
        reader.on("request", (request) => initialRequests.push(new URL(request.url()).pathname));
        expect((await reader.goto(articlePath))?.status()).toBe(200);
        const figures = reader.locator("article figure");
        await expect(figures).toHaveCount(4);
        const link = reader.getByRole("link", { name: largeLauncherName });
        await expect(reader.locator("article [data-blog-role=figure-enlarge]")).toHaveCount(2);
        await expect(link).toHaveAttribute("href", large);
        await link.focus();
        await expect(link).toBeFocused();
        const action = (await link.boundingBox())!;
        const figcaption = figures.nth(1).locator("figcaption");
        const captionBounds = (await figcaption.boundingBox())!;
        expect(action.height).toBeGreaterThanOrEqual(44);
        expect(action.x + action.width).toBeLessThanOrEqual(width);
        expect(captionBounds.y + captionBounds.height).toBeLessThanOrEqual(action.y + 1);
        await expect(figcaption).toHaveText(caption);
        await expect.poll(() => initialRequests.filter((path) => path === large).length).toBe(1);
        expect(initialRequests.some((path) => path.startsWith("/api/images/originals/"))).toBe(
          false,
        );
        const navigation = reader.waitForEvent(
          "response",
          (response) =>
            response.request().isNavigationRequest() && new URL(response.url()).pathname === large,
        );
        await link.press("Enter");
        expect((await navigation).headers()["content-type"]).toContain("image/avif");
        await reader.goBack();
        await expect(reader).toHaveURL(origin + articlePath);

        const local = await live.newPage();
        const requests: string[] = [];
        local.on("request", (request) => requests.push(new URL(request.url()).pathname));
        await local.goto(articlePath);
        const launcher = local.getByRole("link", { name: largeLauncherName });
        const tinyLauncher = local.getByRole("link", { name: tinyLauncherName });
        const viewer = local.locator("dialog[data-reader-figure-viewer]");
        const close = viewer.getByRole("button", { name: "閉じる" });
        const openRendition = viewer.getByRole("link", { name: "画像だけ開く" });
        const zoom = viewer.getByRole("button", { name: "拡大" });
        const fit = viewer.getByRole("button", { name: "全体" });
        const pane = viewer.getByRole("region", { name: "拡大した図の表示領域" });
        await expect(viewer).toHaveCount(1);
        await expect(viewer).toBeHidden();
        await launcher.scrollIntoViewIfNeeded();
        await expect.poll(() => requests.filter((path) => path === large).length).toBe(1);
        const inlineImage = local.locator("article figure img").nth(1);
        await inlineImage.evaluate(async (element) => {
          if (element instanceof HTMLImageElement) await element.decode();
        });
        const before = await scrollSnapshot(launcher);
        expect(before.scroll.some((value) => value > 0)).toBe(true);
        await capture(local, width + "-01-article-before");
        if (width < 600) await launcher.tap();
        else await launcher.press("Enter");
        await expect(viewer).toHaveAccessibleName(largeViewerName);
        await expect(close).toBeFocused();
        await expect(openRendition).toHaveAttribute("href", large);
        const image = viewer.getByRole("img", { name: "詳細な合成図版" });
        await expect(image).toBeVisible();
        expect(
          await image.evaluate((el) => (el instanceof HTMLImageElement ? el.naturalWidth : 0)),
        ).toBe(1600);
        const fitWidth = (await image.boundingBox())!.width;
        await expect(zoom).toBeEnabled();
        if (width < 600) await zoom.tap();
        else await zoom.press("Enter");
        await expect(zoom).toHaveAttribute("aria-pressed", "true");
        const enlargedWidth = (await image.boundingBox())!.width;
        expect(Math.abs(enlargedWidth - fitWidth * 2)).toBeLessThan(2);
        const overflow = await pane.evaluate((el) => ({
          x: el.scrollWidth - el.clientWidth,
          y: el.scrollHeight - el.clientHeight,
        }));
        if (width < 600) expect(overflow.x).toBeGreaterThan(10);
        expect(overflow.y).toBeGreaterThan(10);
        if (overflow.x <= 10) {
          const fittedWidth = await image.evaluate((el) => {
            const canvas = el.closest("[data-reader-figure-pane]")!;
            const area = canvas.getBoundingClientRect();
            const bounds = el.getBoundingClientRect();
            return {
              paneWidth: canvas.clientWidth,
              imageWidth: bounds.width,
              left: bounds.left - area.left - canvas.clientLeft,
              right: area.left + canvas.clientLeft + canvas.clientWidth - bounds.right,
            };
          });
          expect(fittedWidth.imageWidth).toBeLessThanOrEqual(fittedWidth.paneWidth);
          expect(fittedWidth.left).toBeGreaterThanOrEqual(-1);
          expect(fittedWidth.right).toBeGreaterThanOrEqual(-1);
          expect(Math.abs(fittedWidth.left - fittedWidth.right)).toBeLessThan(2);
        }
        await capture(local, width + "-02-zoomed");
        await pane.focus();

        const touch =
          width < 600 && browser.browserType().name() === "chromium"
            ? await live.newCDPSession(local)
            : undefined;
        try {
          for (const axis of ["x", "y"] as const) {
            if (overflow[axis] <= 10) continue;
            const position = () =>
              pane.evaluate((el, dir) => (dir === "x" ? el.scrollLeft : el.scrollTop), axis);
            const initial = await position();
            await pane.press(
              axis === "x"
                ? initial > 1
                  ? "ArrowLeft"
                  : "ArrowRight"
                : initial > 1
                  ? "ArrowUp"
                  : "ArrowDown",
            );
            await expect.poll(position).not.toBe(initial);
            if (touch) {
              const beforeTouch = await position();
              const bounds = (await pane.boundingBox())!;
              const travel = beforeTouch > 25 ? 70 : -70;
              await swipe(
                touch,
                bounds.x + bounds.width / 2,
                bounds.y + bounds.height / 2,
                axis === "x" ? travel : 0,
                axis === "y" ? travel : 0,
              );
              await expect.poll(position).not.toBe(beforeTouch);
            }
          }
          const panel = (await viewer.boundingBox())!;
          const topBar = (await viewer.locator("header").boundingBox())!;
          for (const { x, y } of [
            { x: topBar.x + 18, y: topBar.y + 20 },
            { x: panel.x / 2, y: viewport.height / 2 },
          ]) {
            await local.mouse.move(x, y);
            await local.mouse.wheel(0, 260);
            if (touch) await swipe(touch, x, y, 0, 78);
            await local.evaluate(
              () =>
                new Promise<void>((resolve) => {
                  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
                }),
            );
            expect(await scrollSnapshot(launcher)).toEqual(before);
          }
        } finally {
          await touch?.detach();
        }
        await local.keyboard.press("Escape");
        await expect(viewer).toBeHidden();
        await expect(launcher).toBeFocused();
        expect(await scrollSnapshot(launcher)).toEqual(before);
        await expect(local).toHaveURL(origin + articlePath);
        await capture(local, width + "-03-article-after-escape");

        await tinyLauncher.press("Enter");
        await expect(viewer).toHaveAccessibleName(tinyViewerName);
        await expect(openRendition).toHaveAttribute("href", tiny);
        await expect(viewer.getByRole("img", { name: "小さな合成図版" })).toBeVisible();
        await expect(zoom).toBeDisabled();
        await close.click();
        await expect(tinyLauncher).toBeFocused();
        await launcher.press("Enter");
        await expect(viewer).toHaveAccessibleName(largeViewerName);
        await expect(openRendition).toHaveAttribute("href", large);
        await expect(image).toBeVisible();
        await expect(fit).toHaveAttribute("aria-pressed", "true");
        await expect(zoom).toHaveAttribute("aria-pressed", "false");
        expect(Math.abs((await image.boundingBox())!.width - fitWidth)).toBeLessThan(2);
        const beforeTouchClose = await scrollSnapshot(launcher);
        if (width < 600) await close.tap();
        else await close.click();
        await expect(launcher).toBeFocused();
        expect(await scrollSnapshot(launcher)).toEqual(beforeTouchClose);
        await capture(local, width + "-04-article-after-close");
        expect(requests.some((path) => path.startsWith("/api/images/originals/"))).toBe(false);

        if (width === 390) {
          const compact = await live.newPage();
          try {
            await compact.setViewportSize({ width: 320, height: 256 });
            await compact.goto(articlePath);
            await compact.addStyleTag({
              content: "dialog[data-reader-figure-viewer] { font-size: 200% }",
            });
            const compactLauncher = compact.getByRole("link", { name: largeLauncherName });
            await compactLauncher.scrollIntoViewIfNeeded();
            const compactBefore = await scrollSnapshot(compactLauncher);
            await compactLauncher.tap();
            const compactViewer = compact.getByRole("dialog", { name: largeViewerName });
            const compactClose = compactViewer.getByRole("button", { name: "閉じる" });
            const compactFallback = compactViewer.getByRole("link", { name: "画像だけ開く" });
            const compactImage = compactViewer.getByRole("img", { name: "詳細な合成図版" });
            await expect(compactClose).toBeInViewport({ ratio: 1 });
            await expect(compactImage).toBeInViewport({ ratio: 0.9 });
            const initiallyVisibleHeight = await compactImage.evaluate((element) => {
              const imageBounds = element.getBoundingClientRect();
              let top = Math.max(0, imageBounds.top);
              let bottom = Math.min(innerHeight, imageBounds.bottom);
              for (let parent = element.parentElement; parent; parent = parent.parentElement) {
                if (getComputedStyle(parent).overflowY === "visible") continue;
                const bounds = parent.getBoundingClientRect();
                const edge = bounds.top + parent.clientTop;
                top = Math.max(top, edge);
                bottom = Math.min(bottom, edge + parent.clientHeight);
              }
              return bottom - top;
            });
            expect(initiallyVisibleHeight).toBeGreaterThanOrEqual(96);
            await capture(compact, "320x256-200pct-01-fitted");

            const compactPane = compactViewer.getByRole("region", { name: "拡大した図の表示領域" });
            const compactFit = compactViewer.getByRole("button", { name: "全体" });
            const compactZoom = compactViewer.getByRole("button", { name: "拡大" });
            await expect(compactClose).toBeFocused();
            await compact.keyboard.press("Tab");
            await expect(compactPane).toBeFocused();
            await compact.keyboard.press("Tab");
            await expect(compactFit).toBeFocused();
            await compact.keyboard.press("Tab");
            await expect(compactZoom).toBeFocused();
            await compact.keyboard.press("Enter");
            await expect(compactZoom).toHaveAttribute("aria-pressed", "true");
            await compactPane.focus();
            const beforePan = await compactPane.evaluate((el) => el.scrollTop);
            await compact.keyboard.press(beforePan > 1 ? "ArrowUp" : "ArrowDown");
            await expect.poll(() => compactPane.evaluate((el) => el.scrollTop)).not.toBe(beforePan);
            await capture(compact, "320x256-200pct-02-pan");
            await expect(compactClose).toBeInViewport({ ratio: 1 });
            for (const control of [compactClose, compactFit, compactZoom, compactFallback]) {
              const bounds = (await control.boundingBox())!;
              expect(bounds.width).toBeGreaterThanOrEqual(44);
              expect(bounds.height).toBeGreaterThanOrEqual(44);
            }
            await compactFallback.focus();
            await expect(compactFallback).toHaveText("画像だけ");
            await expect(compactFallback).toBeInViewport({ ratio: 1 });
            expect(await scrollSnapshot(compactLauncher)).toEqual(compactBefore);
            await compactFallback.press("Enter");
            await expect(compact).toHaveURL(origin + large);
            await compact.goBack();
            await expect(compact).toHaveURL(origin + articlePath);
            await expect(compactViewer).toBeHidden();
            await expect(compactLauncher).toBeFocused();
            expect(await scrollSnapshot(compactLauncher)).toEqual(compactBefore);
            await capture(compact, "320x256-200pct-03-return");
            expect(
              await compact.evaluate(() => history.state?.blogReaderFigureReturn),
            ).toBeUndefined();

            await compactLauncher.tap();
            await compactFallback.tap();
            await expect(compact).toHaveURL(origin + large);
            await compact.goBack();
            await expect(compact).toHaveURL(origin + articlePath);
            await expect(compactViewer).toBeHidden();
            expect(
              await compact.evaluate(() => history.state?.blogReaderFigureReturn),
            ).toBeUndefined();
            await compact.reload();
            await expect(compactLauncher).not.toBeFocused();
          } finally {
            await compact.close();
          }
          const delayed = await live.newPage();
          let failImages: (() => void) | undefined;
          const release = new Promise<void>((resolve) => {
            failImages = resolve;
          });
          try {
            await delayed.route("**" + large, async (route) => {
              if (route.request().isNavigationRequest()) return await route.continue();
              await release;
              await route.fulfill({ status: 404, body: "synthetically unavailable" });
            });
            await delayed.goto(articlePath, { waitUntil: "domcontentloaded" });
            const delayedAnchor = delayed.getByRole("link", { name: largeLauncherName });
            await delayedAnchor.press("Enter");
            const delayedViewer = delayed.getByRole("dialog", { name: largeViewerName });
            const fallback = delayedViewer.getByRole("link", { name: "画像だけ開く" });
            await expect(fallback).toHaveAttribute("href", large);
            await expect(delayedViewer.getByRole("status")).toHaveText("読み込み中…");
            await expect(delayed).toHaveURL(origin + articlePath);
            failImages?.();
            await expect(delayedViewer.getByRole("status")).toHaveText("図を読み込めませんでした");
            await expect(delayed).toHaveURL(origin + articlePath);
            await fallback.press("Enter");
            await expect(delayed).toHaveURL(origin + large);
          } finally {
            failImages?.();
            await delayed.close();
          }
          await local.evaluate(() => {
            HTMLDialogElement.prototype.showModal = () => {
              throw new DOMException("Synthetic failed open");
            };
          });
          await launcher.press("Enter");
          await expect(local).toHaveURL(origin + large);
        }

        await page.goto(articlePath);
        await expect(page.locator("article figure")).toHaveCount(4);
        await expect(page.locator("[data-reader-figure-viewer]")).toHaveCount(0);
        await page.goto(articlePath + "?edit=1");
        await expect(page.locator("article .ProseMirror[contenteditable=true]")).toBeVisible();
        await expect(page.locator("article [data-blog-role=figure-enlarge]")).toHaveCount(0);
      } finally {
        await plain.close();
        await live.close();
        const current = await call("get_post", { identifier: id });
        await call("delete_post", { identifier: id, expectedVersion: current.version });
      }
    },
  );
}
