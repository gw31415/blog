import { expect, test } from "@playwright/test";
import { openEditorFixture } from "./editor-fixture";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

for (const viewport of [
  { width: 320, height: 700 },
  { width: 1280, height: 900 },
]) {
  test(`paragraph-end marks stay attached during scrolling at ${viewport.width}px`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(70_000);
    await page.setViewportSize(viewport);
    const wrapped = "紙に文字を組むときは行の終わりと次の行の始まりを確かめます。".repeat(5);

    await openEditorFixture(page, baseURL, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "改行前の文" },
            { type: "hardBreak" },
            { type: "text", text: "別の行" },
            { type: "softBreak" },
            { type: "text", text: "末尾" },
          ],
        },
        { type: "bulletList", content: [{ type: "listItem", content: [paragraph(wrapped)] }] },
        {
          type: "details",
          attrs: { title: "折りたたみ" },
          content: [paragraph("開いたときだけ見える本文")],
        },
        ...Array.from({ length: 25 }, (_, index) => paragraph(`試験用の本文 ${index + 1}`)),
      ],
    });
    const editor = page.locator("article .ProseMirror[contenteditable=true]");
    const gutter = page.locator("article .editor-invisible-characters");
    const viewportRoot = page.locator("[data-virtual-keyboard-viewport][data-internal-scroll]");
    await expect(editor).toBeVisible({ timeout: 35_000 });
    await expect(viewportRoot).toBeVisible();
    await expect(gutter.locator('[data-glyph*="↵"]')).toHaveCount(1);
    await expect(gutter.locator('[data-glyph*="↩"]')).toHaveCount(1);
    await expect(gutter.locator('[data-glyph*="¶"]')).toHaveCount(27);
    await expect(gutter).toHaveText("");

    // Opening and closing a disclosure changes the set of visible lines without
    // requiring a scroll event or a document edit.
    const disclosure = editor.locator("details");
    await expect(disclosure).not.toHaveAttribute("open", "");
    await disclosure.evaluate((element: HTMLDetailsElement) => (element.open = true));
    await expect(gutter.locator('[data-glyph*="¶"]')).toHaveCount(28);
    await disclosure.evaluate((element: HTMLDetailsElement) => (element.open = false));
    await expect(gutter.locator('[data-glyph*="¶"]')).toHaveCount(27);

    const wrappedParagraph = editor.locator("li > p").filter({ hasText: wrapped });
    await wrappedParagraph.scrollIntoViewIfNeeded();
    await expect(wrappedParagraph).toBeVisible();
    const positions = await wrappedParagraph.evaluate(async (p) => {
      await document.fonts.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const article = p.closest("article")!;
      const layer = article.querySelector(".editor-invisible-characters")!;
      const scroller = article.closest<HTMLElement>("[data-internal-scroll]")!;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let text: Text | undefined;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node instanceof Text && node.length) text = node;
      }
      if (!text) throw new Error("No rendered text in the wrapped paragraph");
      const range = document.createRange();
      range.setStart(text, text.length - 1);
      range.setEnd(text, text.length);
      const lastChar = range.getBoundingClientRect();
      const lastCharY = lastChar.y + lastChar.height / 2;
      const marker = [...layer.querySelectorAll('[data-glyph*="¶"]')]
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { element, distance: Math.abs(box.y + box.height / 2 - lastCharY) };
        })
        .toSorted((a, b) => a.distance - b.distance)[0].element;
      const before = marker.getBoundingClientRect();
      const scrollBefore = scroller.scrollTop;
      // Read within the same task: a fixed layer that waits for scroll/RAF fails here.
      scroller.scrollTop += 83;
      const after = marker.getBoundingClientRect();
      const nextChar = range.getBoundingClientRect();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const settled = marker.getBoundingClientRect();
      const settledChar = range.getBoundingClientRect();
      return {
        scrolled: scroller.scrollTop - scrollBefore,
        wrapped: p.getBoundingClientRect().height > 2 * lastChar.height,
        alignBefore: Math.abs(lastCharY - (before.y + before.height / 2)),
        alignAfter: Math.abs(nextChar.y + nextChar.height / 2 - (after.y + after.height / 2)),
        glyphMovesWithText: Math.abs(after.y - before.y - (nextChar.y - lastChar.y)),
        stableThroughNextFrames:
          marker.isConnected && Math.abs(settled.y - after.y - (settledChar.y - nextChar.y)) <= 1,
        outsideText: before.left > article.getBoundingClientRect().right,
        visibleGlyph: getComputedStyle(marker, "::before").content,
        editorContainsMarkers: p.parentElement?.closest(".ProseMirror")?.contains(layer),
      };
    });
    expect(positions.wrapped).toBe(true);
    expect(positions.scrolled).toBeGreaterThan(50);
    expect(positions.alignBefore).toBeLessThanOrEqual(2);
    expect(positions.alignAfter).toBeLessThanOrEqual(2);
    expect(positions.glyphMovesWithText).toBeLessThanOrEqual(1);
    expect(positions.stableThroughNextFrames).toBe(true);
    expect(positions.outsideText).toBe(true);
    expect(positions.visibleGlyph).toContain("¶");
    expect(positions.editorContainsMarkers).toBe(false);

    const liveParagraph = page.locator("article li > p").filter({ hasText: wrapped });
    const placement = () =>
      liveParagraph.evaluate((element) => {
        const articleBounds = element.closest("article")!.getBoundingClientRect();
        const { x, y, width, height } = element.getBoundingClientRect();
        const scroller = element.closest<HTMLElement>("[data-internal-scroll]");
        return [
          x - articleBounds.x,
          y - articleBounds.y,
          width,
          height,
          scroller?.scrollTop ?? window.scrollY,
        ];
      });
    const header = page.locator(".article-sticky-header");
    for (let cycle = 0; cycle < 2; cycle++) {
      if (cycle > 0) {
        await header.getByRole("button", { name: "編集" }).click();
        await expect(wrappedParagraph).toBeVisible({ timeout: 35_000 });
        await expect(gutter.locator('[data-glyph*="¶"]')).toHaveCount(27);
      }
      const editing = await placement();
      await header.getByRole("button", { name: "完了" }).click();
      await expect(gutter.locator("span")).toHaveCount(0);
      await expect(wrappedParagraph).not.toBeVisible();
      await expect(liveParagraph).toBeVisible();
      await expect
        .poll(async () =>
          Math.max(...(await placement()).map((value, index) => Math.abs(value - editing[index]))),
        )
        .toBeLessThanOrEqual(1);
    }
  });
}
