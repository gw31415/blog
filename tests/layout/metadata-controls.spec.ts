import { test, expect } from "@playwright/test";
import { openEditorFixture } from "./editor-fixture";

test("mobile metadata stays single-line and native controls remain usable", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const title = page.locator("[data-article-field=title]");
  await expect(title).toHaveAttribute("contenteditable", "true", { timeout: 30000 });
  for (const field of ["title", "subtitle", "tags"]) {
    const input = page.locator(`[data-article-field=${field}]`);
    await input.fill("確認");
    await input.press("End");
    await input.press("Enter");
    await input.press("Shift+Enter");
    await expect(input.locator("br,div,p")).toHaveCount(0);
    await input.fill("");
    await expect
      .poll(() =>
        input.evaluate((el) => ({
          content: getComputedStyle(el, "::before").content,
          visibility: getComputedStyle(el, "::before").visibility,
        })),
      )
      .toEqual({
        content: `"${field === "title" ? "タイトルを入力" : field === "subtitle" ? "サブタイトルを入力" : "タグ"}"`,
        visibility: "visible",
      });
    await expect(input.locator("br,div,p")).toHaveCount(0);
    await input.evaluate((el) =>
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: (() => {
            const d = new DataTransfer();
            d.setData("text/plain", "第一行\n第二行");
            return d;
          })(),
        }),
      ),
    );
    await expect(input.locator("br,div,p")).toHaveCount(0);
  }
  const date = page.locator("input[type=date]");
  await date.evaluate((el) => {
    if (!(el instanceof HTMLInputElement)) throw new Error("Expected date input");
    el.showPicker = () => {
      el.setAttribute("data-picker-called", "true");
    };
  });
  await date.click();
  await expect(date).toHaveAttribute("data-picker-called", "true");
  const option = page.locator(".code-language-select option").first();
  expect(
    await option.evaluate((el) => {
      const color = getComputedStyle(el).color;
      const channels = color.match(/\d+/g)?.map(Number);
      return channels?.length === 3 && channels.every((channel) => channel < 90);
    }),
  ).toBe(true);
  const sticky = page.locator(".article-sticky-title");
  expect(await sticky.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
  await page.getByRole("button", { name: "1行目の操作", exact: true }).first().click();
  const checkbox = page.getByRole("checkbox", { name: "先頭行を見出しにする" });
  await expect(checkbox).toBeVisible();
  expect(await checkbox.evaluate((el) => getComputedStyle(el).appearance)).toBe("none");
  const iconMasks: string[] = [];
  for (const kind of ["note", "warning"]) {
    const icon = await page
      .locator(`.aside[data-kind="${kind}"] .aside-label`)
      .first()
      .evaluate((el) => {
        const style = getComputedStyle(el, "::before");
        return { content: style.content, mask: style.maskImage };
      });
    expect(icon.content).toBe('""');
    expect(icon.mask).toContain("data:image/svg+xml");
    iconMasks.push(icon.mask);
  }
  expect(iconMasks[0]).not.toBe(iconMasks[1]);
});
