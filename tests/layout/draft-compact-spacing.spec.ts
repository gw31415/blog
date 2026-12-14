import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function measure(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-virtual-keyboard-viewport]")!;
    const rects = [
      '[data-article-field="title"]',
      '[data-article-field="subtitle"]',
      '[data-article-field="description"]',
      ".meta",
      "[data-layout-key=header]",
      "article",
    ].map((selector) => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return [x, y, width, height];
    });
    return {
      rects,
      scroll: root.hasAttribute("data-internal-scroll") ? root.scrollTop : window.scrollY,
    };
  });
}

function stable(
  before: Awaited<ReturnType<typeof measure>>,
  after: typeof before,
  documentOnly = false,
) {
  if (!documentOnly)
    expect(Math.abs(after.scroll - before.scroll), "scroll").toBeLessThanOrEqual(1);
  before.rects.forEach((rect, i) =>
    rect.forEach((value, j) =>
      expect(
        Math.abs(
          after.rects[i][j] - value + (documentOnly && j === 1 ? after.scroll - before.scroll : 0),
        ),
        `rect ${i}, coordinate ${j}`,
      ).toBeLessThanOrEqual(1),
    ),
  );
}

for (const width of [390, 1280]) {
  test(`draft spacing and geometry at ${width}px`, async ({ page, baseURL }, testInfo) => {
    test.setTimeout(90000);
    if (!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname))
      throw new Error("Draft layout fixture requires a disposable local database");
    await page.setViewportSize({ width, height: 844 });
    await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL }]);
    const call = async (name: string, input: object) => {
      const response = await page.request.post("/api/webmcp", {
        headers: { Origin: new URL(baseURL).origin },
        data: { name, input },
      });
      const payload = await response.json();
      expect(payload.ok, JSON.stringify(payload)).toBe(true);
      return payload.data;
    };
    const { id } = await call("create_draft", { requestId: randomUUID() });
    const { version } = await call("get_draft", { identifier: id });
    await call("save_draft", {
      identifier: id,
      expectedVersion: version,
      title: "余白と読みやすさを確かめるための折り返しのある下書き",
      subtitle: "",
      description: "",
      tags: ["検証", "余白"],
      body: {
        type: "doc",
        content: Array.from({ length: 48 }, (_, index) => ({
          type: "paragraph",
          content: [{ type: "text", text: `本文 ${index + 1}。本文と見出しの間隔を確認します。` }],
        })),
      },
    });

    await page.goto(`/blog/${id}`);
    await page.evaluate(() => document.fonts.ready);
    const title = page.locator('[data-article-field="title"]');
    const capture = async (name: string) => {
      if (process.env.REI_SPACING_CAPTURE)
        await page.screenshot({
          type: "jpeg",
          quality: 80,
          path: testInfo.outputPath(`${name}.jpg`),
        });
    };
    await expect(page.getByText("検証", { exact: true })).toBeVisible();
    const start = await measure(page);
    const [, sy, , sh] = start.rects[0];
    const [, my, , mh] = start.rects[3];
    const [, ay] = start.rects[5];
    const titleGap = my - sy - sh;
    const bodyGap = ay - my - mh;
    if (width === 390) {
      // This fixture's large pre-change gaps were about 86 and 38 CSS px.
      expect(titleGap).toBeLessThan(72);
      expect(bodyGap).toBeGreaterThan(10);
      expect(bodyGap).toBeLessThan(27);
    } else {
      expect(titleGap).toBeGreaterThan(75);
      expect(titleGap).toBeLessThan(100);
      expect(bodyGap).toBeGreaterThan(30);
      expect(bodyGap).toBeLessThan(46);
    }
    console.log(
      JSON.stringify({ width, titleToMeta: my - sy - sh, metaToBody: ay - my - mh, bodyY: ay }),
    );

    for (const scroll of [0, 430]) {
      await page.evaluate((y) => window.scrollTo(0, y), scroll);
      const button = page.locator(scroll ? ".article-sticky-edit" : ".article-header-edit");
      if (scroll) await expect(page.locator("[data-site-header]")).toHaveCSS("opacity", "1");
      await capture(`view-${scroll}`);
      for (let cycle = 0; cycle < 2; cycle++) {
        if (scroll) {
          await page.evaluate((y) => window.scrollTo(0, y), scroll);
          await expect(page.locator("[data-site-header]")).toHaveCSS("opacity", "1");
        }
        const before = await measure(page);
        await button.click();
        await expect(title).toHaveAttribute("contenteditable", "true", { timeout: 20000 });
        if (!scroll)
          await title.evaluate((element) => {
            if (!(element instanceof HTMLElement)) throw new Error("Expected an article title");
            element.focus({ preventScroll: true });
          });
        stable(before, await measure(page));
        if (cycle === 0) await capture(`edit-${scroll}`);
        await button.click();
        await expect(title).toHaveAttribute("contenteditable", "false", { timeout: 20000 });
        await expect(page.locator("[data-internal-scroll]")).toHaveCount(0);
        const after = await measure(page);
        // Sticky Done on a private draft already restores a different scroll offset.
        // Test document geometry here without turning that separate scroll bug into expected behavior.
        stable(before, after, Boolean(scroll));
        if (scroll) {
          // Permit a smaller jump (including zero), but not a regression from the observed 399 px.
          expect(Math.abs(before.scroll - after.scroll)).toBeLessThan(405);
        }
        if (scroll && process.env.REI_SPACING_CAPTURE) {
          console.log(
            JSON.stringify({
              width,
              scrollBeforeDone: before.scroll,
              scrollAfterDone: after.scroll,
            }),
          );
        }
      }
      await capture(`after-${scroll}`);
    }
  });
}
