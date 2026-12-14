import { expect, test, type Locator } from "@playwright/test";

import { openEditorFixture } from "./editor-fixture";

const source = 'let g:sample = "墨"\nlet g:wide = "' + "x".repeat(210) + '"\nset number';
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const fixture = {
  type: "doc",
  content: [
    paragraph("Some text before the sample"),
    { type: "codeBlock", attrs: { language: "vim" }, content: [{ type: "text", text: source }] },
    {
      type: "codeBlock",
      attrs: { language: "javascript" },
      content: [{ type: "text", text: 'const ink = "paper";' }],
    },
    ...Array.from({ length: 20 }, (_, index) => paragraph(`Paragraph ${index + 1} after the code`)),
  ],
};

async function measure(locator: Locator) {
  return locator.evaluate((pre) => {
    const code = pre.querySelector<HTMLElement>("code")!;
    const token = code.querySelector<HTMLElement>(".hljs-string")!;
    const control = pre.querySelector<HTMLElement>('[data-blog-role="language-control"]')!;
    const select = control.querySelector("select")!;
    const parent = pre.closest("[data-virtual-keyboard-viewport]")!;
    const [block, label, picker, firstToken, following, header] = [
      pre,
      control,
      select,
      token,
      pre.nextElementSibling!,
      document.querySelector(".article-sticky-header")!,
    ].map((e) => {
      const { x, y, width, height, bottom } = e.getBoundingClientRect();
      return { x, y, width, height, bottom };
    });
    return {
      block,
      control: label,
      select: picker,
      token: firstToken,
      following,
      header,
      scroll: parent.hasAttribute("data-internal-scroll") ? parent.scrollTop : window.scrollY,
      tokenColor: getComputedStyle(token).webkitTextFillColor,
      textColor: getComputedStyle(code).webkitTextFillColor,
      scrolledCode: code.scrollWidth > code.clientWidth,
    };
  });
}

for (const width of [320, 1280]) {
  test(`a Vim block keeps its language above the code and aligned across modes at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 760 });
    await openEditorFixture(page, baseURL, fixture);
    const block = page.locator('article .ProseMirror pre[data-code-language="vim"]');
    const code = block.locator("code");
    const control = block.locator('[data-blog-role="language-control"]');
    const select = block.getByRole("combobox", { name: "コード言語" });
    const article = page.locator("article.article-content");
    const scroller = page.locator("[data-virtual-keyboard-viewport][data-internal-scroll]");
    const toggleAt = (offset: number) =>
      page.locator(offset ? ".article-sticky-edit" : ".article-header-edit");
    const switchMode = async (offset: number, mode: "edit" | "view") => {
      const toggle = toggleAt(offset);
      await expect(toggle).toHaveText(mode === "edit" ? "編集" : "完了");
      await expect(toggle).toBeVisible();
      const box = (await toggle.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(article).toHaveAttribute("data-editor-mode", mode);
      await expect(scroller).toHaveCount(mode === "edit" ? 1 : 0);
    };
    await expect(scroller).toHaveCount(1);
    await expect(select).toBeVisible();
    await expect(select).toHaveValue("vim");
    await expect(code.locator(".hljs-string").first()).toContainText("墨");
    const javascript = page.locator('article .ProseMirror pre[data-code-language="javascript"]');
    const knownKeyword = javascript.locator(".hljs-keyword");
    await expect(knownKeyword).toHaveText("const");
    const editorKeywordColor = await knownKeyword.evaluate(
      (e) => getComputedStyle(e).webkitTextFillColor,
    );
    const javascriptInk = await javascript
      .locator("code")
      .evaluate((e) => getComputedStyle(e).webkitTextFillColor);
    expect(editorKeywordColor).not.toBe(javascriptInk);
    await switchMode(0, "view");
    await expect(knownKeyword).toHaveText("const");
    expect(await knownKeyword.evaluate((e) => getComputedStyle(e).webkitTextFillColor)).toBe(
      editorKeywordColor,
    );

    for (const offset of [0, 250]) {
      await page.evaluate((y) => window.scrollTo(0, y), offset);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
      if (offset) {
        await expect
          .poll(() =>
            page
              .locator(".article-sticky-header")
              .evaluate((header) => Math.abs(header.getBoundingClientRect().top)),
          )
          .toBeLessThan(0.5);
      }
      const reader = await measure(block);
      expect(reader.token.y).toBeGreaterThanOrEqual(reader.control.bottom);
      expect(reader.tokenColor).not.toBe(reader.textColor);
      expect(reader.scrolledCode).toBe(true);

      await switchMode(offset, "edit");
      await expect(select).toBeVisible();
      const author = await measure(block);
      expect(author.select.width).toBeGreaterThanOrEqual(44);
      expect(author.select.height).toBeGreaterThanOrEqual(44);
      expect(author.token.y).toBeGreaterThanOrEqual(author.control.bottom);
      expect(author.tokenColor).toBe(reader.tokenColor);
      expect(Math.abs(author.scroll - reader.scroll)).toBeLessThanOrEqual(1);
      for (const part of ["block", "control", "token", "following", "header"] as const) {
        for (const axis of ["x", "y", "width", "height"] as const) {
          expect(
            Math.abs(author[part][axis] - reader[part][axis]),
            `${part} ${axis}`,
          ).toBeLessThanOrEqual(1);
        }
      }

      await code.evaluate((e) => (e.scrollLeft = 120));
      await expect.poll(() => code.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
      expect(Math.abs((await control.boundingBox())!.x - author.control.x)).toBeLessThanOrEqual(1);
      await switchMode(offset, "view");
      expect(Math.abs((await measure(block)).scroll - reader.scroll)).toBeLessThanOrEqual(1);
    }
    expect(await code.textContent()).toBe(source);
  });
}
