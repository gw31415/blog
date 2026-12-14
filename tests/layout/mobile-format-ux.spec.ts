import { expect, test } from "@playwright/test";
import { openEditorFixture, reopenSavedFixture } from "./editor-fixture";

test.use({ hasTouch: true });

const sample = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "日本語と Latin" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "境界Edge", marks: [{ type: "b" }] },
        { type: "text", text: " 後続 plain" },
      ],
    },
  ],
};

for (const width of [320, 390]) {
  test(`touch bold applies to a range and future typing, and survives save at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ width, height: 760 });
    await openEditorFixture(page, baseURL, sample);
    const body = page.locator("article .ProseMirror[contenteditable=true]");
    await expect(body).toBeVisible({ timeout: 45_000 });
    const first = body.locator("p").first();
    const second = body.locator("p").nth(1);
    const bold = page.getByRole("button", { name: "太字", exact: true });
    await first.tap();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("日本語と Latin");
    await bold.tap();
    await expect(body).toBeFocused();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await expect(first.locator("b")).toHaveText("日本語と Latin");
    await expect(first.locator("b")).toHaveCSS("font-weight", "700");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("日本語と Latin");

    await bold.tap();
    await expect(bold).toHaveAttribute("aria-pressed", "false");
    await expect(first.locator("b")).toHaveCount(0);
    await page.keyboard.press("End");
    await bold.tap();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    // Unicode bookends verify the text that reaches the document; this is not a native IME test.
    await page.keyboard.insertText("追加Bold");
    await expect(first.locator("b")).toHaveText("追加Bold");
    await bold.tap();
    await expect(bold).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.insertText("通常Plain");
    await expect(first).toHaveText("日本語と Latin追加Bold通常Plain");
    await expect(first.locator("b")).toHaveText("追加Bold");
    await expect(second.locator("b")).toHaveText("境界Edge");

    await reopenSavedFixture(page);
    const reader = page.locator("article");
    await expect(reader.locator("b").filter({ hasText: "追加Bold" })).toHaveCSS(
      "font-weight",
      "700",
    );
    await expect(
      reader.locator("p").filter({ hasText: "日本語と Latin追加Bold通常Plain" }),
    ).toBeVisible();
  });
}

test("touch bold does not act on an old body selection while editing the plain title", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 390, height: 760 });
  await openEditorFixture(page, baseURL, sample);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  const first = body.locator("p").first();
  const title = page.locator('[data-article-field="title"][contenteditable="true"]');
  await expect(title).toBeVisible({ timeout: 45_000 });
  const bold = page.getByRole("button", { name: "太字", exact: true });
  // Playwright's locator.tap refuses aria-disabled controls before dispatch.
  // A real hit here proves the app vetoes a delivered touch, not Playwright.
  const actualTouch = async (control: typeof bold) => {
    const box = (await control.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };
  await first.tap();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("日本語と Latin");

  await title.tap();
  await expect(title).toBeFocused();
  await actualTouch(bold);
  const observed = await page.evaluate(() => ({
    active:
      document.activeElement?.getAttribute("data-article-field") ??
      (document.activeElement?.classList.contains("ProseMirror") ? "body" : "other"),
    bodyBold: document.querySelector(".ProseMirror > p:first-of-type b")?.textContent ?? null,
  }));
  expect(observed).toEqual({ active: "title", bodyBold: null });

  await expect(bold).toHaveAttribute("aria-disabled", "true");
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".editor-dock-context-status")).toHaveText(
    "本文をタップしてから使えます",
  );
  for (const name of ["書式", "挿入", "元に戻す", "やり直す"]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control).toHaveAttribute("aria-disabled", "true");
    await actualTouch(control);
    await expect(title).toBeFocused();
  }
  await expect(page.getByRole("group", { name: "書式", exact: true })).toBeHidden();
  await expect(page.getByRole("group", { name: "挿入", exact: true })).toBeHidden();
  await bold.focus();
  await page.keyboard.press("Enter");
  await expect(bold).toBeFocused();
  await expect(first.locator("b")).toHaveCount(0);

  await first.tap();
  await expect(body).toBeFocused();
  await expect(bold).toHaveAttribute("aria-disabled", "false");
  await expect(page.locator(".editor-dock-context-status")).toBeEmpty();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 継続");
  const undo = page.getByRole("button", { name: "元に戻す", exact: true });
  const redo = page.getByRole("button", { name: "やり直す", exact: true });
  await expect(undo).toHaveAttribute("aria-disabled", "false");
  await title.tap();
  await actualTouch(undo);
  await expect(first).toHaveText("日本語と Latin 継続");
  await expect(title).toBeFocused();

  await first.tap();
  await undo.tap();
  await expect(first).toHaveText("日本語と Latin");
  await expect(redo).toHaveAttribute("aria-disabled", "false");
  await title.tap();
  await actualTouch(redo);
  await expect(first).toHaveText("日本語と Latin");
  await expect(title).toBeFocused();

  await first.tap();
  await redo.tap();
  await expect(first).toHaveText("日本語と Latin 継続");
});
