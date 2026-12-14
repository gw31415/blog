import { expect, test } from "@playwright/test";
import { openEditorFixture, reopenSavedFixture } from "./editor-fixture";

test("explicit image and figure commands preserve the surrounding authored callout", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      {
        type: "callout",
        attrs: { kind: "note", title: "残す補足" },
        content: [{ type: "paragraph", content: [{ type: "text", text: "補足本文の目印" }] }],
      },
    ],
  });
  await page.route("**/synthetic-media-target-*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    }),
  );

  const editor = page.locator('article .ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible({ timeout: 45_000 });
  const callout = page.locator('article [data-article-node="callout"]');
  const paragraph = callout.getByText("補足本文の目印", { exact: true });
  await expect(paragraph).toBeVisible();
  for (const [query, label] of [
    ["linked-image", "URLから画像"],
    ["figure", "図"],
  ]) {
    await paragraph.evaluate((element) => {
      element.closest<HTMLElement>(".ProseMirror")!.focus();
      const text = element.firstChild!;
      window
        .getSelection()!
        .setBaseAndExtent(text, text.textContent!.length, text, text.textContent!.length);
    });
    await expect(editor).toBeFocused();
    await page.keyboard.press("ControlOrMeta+/");
    await page.getByRole("textbox", { name: "コマンド検索" }).fill(query);
    await page.getByRole("option").getByText(label, { exact: true }).click();
    const dialog = page.getByRole("dialog");
    const source = dialog.locator('input[name="src"]');
    await expect(source).toHaveValue("");
    await source.fill(`/synthetic-media-target-${query}.svg`);
    if (query === "figure") await dialog.locator('textarea[name="caption"]').fill("図の説明");
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0);
    await expect(callout).toContainText("残す補足");
    await expect(paragraph).toBeVisible();
    await expect(
      page.locator(`article img[src="/synthetic-media-target-${query}.svg"]`),
    ).toHaveCount(1);
  }
  await reopenSavedFixture(page);
  await expect(callout).toContainText("補足本文の目印");
  await expect(page.locator('article img[src^="/synthetic-media-target-"]')).toHaveCount(2);
});
