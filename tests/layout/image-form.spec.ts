import { expect, test, type Page } from "@playwright/test";
import { openEditorFixture, reopenSavedFixture } from "./editor-fixture";

async function command(page: Page, query: string, option: string) {
  await page.keyboard.press("ControlOrMeta+/");
  await page.getByRole("textbox", { name: "コマンド検索" }).fill(query);
  await page.getByRole("option").getByText(option, { exact: true }).click();
}

async function stubImages(page: Page) {
  const requests: string[] = [];
  await page.route("**/test-image-form-*.svg", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    });
  });
  return requests;
}

test("URL image exposes the entry fields and preserves separate image and link details", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const requests = await stubImages(page);
  await body.locator(":scope > p").first().click();
  await command(page, "linked-image", "URLから画像");

  const dialog = page.getByRole("dialog", { name: "画像を挿入" });
  const source = dialog.getByRole("textbox", { name: "画像のURL" });
  await expect(source).toBeFocused();
  await dialog.getByRole("button", { name: "画像を挿入" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("画像のURLを入力してください");
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute("aria-invalid", "true");
  await source.fill("/test-image-form-inline.svg");
  const alt = dialog.getByRole("textbox", { name: "代替テキスト（任意）" });
  await expect(alt).toHaveAccessibleDescription("画像が伝える内容を短く。飾りだけなら空欄に");
  await alt.fill("画像の説明");
  const details = dialog.getByRole("group", { name: "画像の詳細（任意）" });
  await details.getByRole("textbox", { name: "画像のタイトル" }).fill("画像の補足");
  const href = details.getByRole("textbox", { name: "画像を押したときのリンク先" });
  await href.fill("//example.invalid/");
  await details.getByRole("textbox", { name: "リンクのタイトル" }).fill("リンクの補足");
  expect(requests).toEqual([]);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  const insert = dialog.getByRole("button", { name: "画像を挿入" });
  await insert.click();
  await expect(details.getByRole("alert")).toHaveText("リンク先のURLを確認してください");
  await expect(href).toBeFocused();
  await expect(href).toHaveAttribute("aria-invalid", "true");
  await expect(href).toHaveAccessibleDescription("リンク先のURLを確認してください");
  await expect(source).toHaveValue("/test-image-form-inline.svg");
  await alt.fill("更新した代替テキスト");
  await expect(details.getByRole("alert")).toHaveText("リンク先のURLを確認してください");
  await expect(href).toHaveAttribute("aria-invalid", "true");
  await href.fill("//another.invalid/");
  await expect(href).toHaveAttribute("aria-invalid", "true");
  expect(requests).toEqual([]);

  await href.fill("/test-image-destination");
  await expect(href).not.toHaveAttribute("aria-invalid");
  await expect(details.getByRole("alert")).toHaveCount(0);
  await insert.click();
  await expect(dialog).toHaveCount(0);
  const image = body.locator('img[src="/test-image-form-inline.svg"]');
  await expect(image).toHaveAttribute("alt", "更新した代替テキスト");
  await expect(image).toHaveAttribute("title", "画像の補足");
  const link = body.locator('a[href="/test-image-destination"]').filter({
    has: page.locator('img[src="/test-image-form-inline.svg"]'),
  });
  await expect(link).toHaveAttribute("title", "リンクの補足");
  await expect.poll(() => requests).toContain("/test-image-form-inline.svg");
});

test("figure caption stays separate when editing source and opening the native replacement picker", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  await stubImages(page);
  await body.locator(":scope > p").first().click();
  await command(page, "figure", "図");

  const insert = page.getByRole("dialog", { name: "図を挿入" });
  const source = insert.getByRole("textbox", { name: "画像のURL" });
  await source.fill("/test-image-form-figure.svg");
  await insert.getByRole("textbox", { name: "代替テキスト（任意）" }).fill("代替の説明");
  await insert
    .getByRole("textbox", { name: "キャプション（インラインMarkdown）" })
    .fill("公開する説明");
  await expect(insert.getByRole("group", { name: "画像の詳細（任意）" })).toHaveCount(0);
  await insert.getByRole("button", { name: "図を挿入" }).click();

  const figure = body.locator("figure").filter({
    has: page.locator('img[src="/test-image-form-figure.svg"]'),
  });
  const caption = figure.locator("figcaption p");
  await expect(caption).toHaveText("公開する説明");
  await caption.click();
  await command(page, "edit-element", "選択要素を編集");

  const update = page.getByRole("dialog", { name: "図の設定" });
  await expect(update.getByRole("button", { name: "図の設定を更新" })).toBeVisible();
  await expect(update.getByRole("textbox", { name: "代替テキスト（任意）" })).toHaveValue(
    "代替の説明",
  );
  await expect(
    update.getByRole("textbox", { name: "キャプション（インラインMarkdown）" }),
  ).toHaveValue("公開する説明");
  const updateSource = update.getByRole("textbox", { name: "画像のURL" });
  await updateSource.fill("");
  await update.getByRole("button", { name: "図の設定を更新" }).click();
  await expect(update.getByRole("alert")).toHaveText("画像のURLを入力してください");
  await expect(updateSource).toBeFocused();
  await expect(figure).toHaveCount(1);
  await expect(caption).toHaveText("公開する説明");
  await updateSource.fill("/test-image-form-update.svg");
  await expect(update.getByRole("alert")).toHaveCount(0);
  await update.getByRole("button", { name: "図の設定を更新" }).click();
  await expect(figure).toHaveCount(0);
  const updatedFigure = body.locator("figure").filter({
    has: page.locator('img[src="/test-image-form-update.svg"]'),
  });
  const updatedCaption = updatedFigure.locator("figcaption p");
  await expect(updatedCaption).toHaveText("公開する説明");
  await updatedCaption.click();
  await command(page, "edit-element", "選択要素を編集");

  const replace = update.getByRole("button", { name: "画像ファイルを差し替え" });
  const alt = update.getByRole("textbox", { name: "代替テキスト（任意）" });
  const captionField = update.getByRole("textbox", {
    name: "キャプション（インラインMarkdown）",
  });
  await alt.fill("更新した代替の説明");
  await captionField.fill("更新した公開説明");
  await expect(replace).toBeDisabled();
  await expect(replace).toHaveAccessibleDescription("差し替える前に設定を更新してください");
  let blockedChooser = false;
  const unexpectedPicker = () => {
    blockedChooser = true;
  };
  page.on("filechooser", unexpectedPicker);
  await replace.evaluate((button) => {
    if (button instanceof HTMLButtonElement) button.click();
  });
  await expect(update).toBeVisible();
  await expect(alt).toHaveValue("更新した代替の説明");
  await expect(captionField).toHaveValue("更新した公開説明");
  await expect(updatedCaption).toHaveText("公開する説明");
  expect(blockedChooser).toBe(false);
  page.off("filechooser", unexpectedPicker);

  await update.getByRole("button", { name: "図の設定を更新" }).click();
  await expect(updatedCaption).toHaveText("更新した公開説明");
  await updatedCaption.click();
  await command(page, "edit-element", "選択要素を編集");

  const picker = page.waitForEvent("filechooser");
  await replace.click();
  const chooser = await picker;
  expect(chooser.isMultiple()).toBe(false);
  await chooser.setFiles([]);
  await expect(update).toBeVisible();
  await expect(alt).toHaveValue("更新した代替の説明");
  await expect(captionField).toHaveValue("更新した公開説明");
  await expect(updatedCaption).toHaveText("更新した公開説明");
  await expect(updatedFigure.locator("img")).toHaveAttribute("alt", "更新した代替の説明");
  await page.keyboard.press("Escape");
  await expect(update).toHaveCount(0);
  await reopenSavedFixture(page);
  const savedFigure = page.locator("article figure").filter({
    has: page.locator('img[src="/test-image-form-update.svg"]'),
  });
  await expect(savedFigure).toHaveCount(1);
  await expect(savedFigure.locator("img")).toHaveAttribute("alt", "更新した代替の説明");
  await expect(savedFigure.locator("figcaption")).toHaveText("更新した公開説明");
});
