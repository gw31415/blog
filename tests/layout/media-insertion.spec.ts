import { Buffer } from "node:buffer";
import { test, expect } from "@playwright/test";
import { insertControl, openEditorFixture } from "./editor-fixture";

for (const width of [1280, 390]) {
  test(`compact table and direct image insertion at ${width}px`, async ({ page, baseURL }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 641 });
    await openEditorFixture(page, baseURL);
    const body = page.locator("article .ProseMirror");
    await expect(body).toBeVisible({ timeout: 45000 });
    const imageBase64 = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 4;
      canvas.height = 4;
      canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const firstParagraph = body.locator("p").first();
    await firstParagraph.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowRight");
    const paragraphText = await firstParagraph.textContent();
    const tables = await body.locator("table").count();
    const headingCells = await body.locator("th").count();
    const dataCells = await body.locator("td").count();
    await (await insertControl(page, "表を挿入")).click();
    const trigger = page.getByRole("toolbar", { name: "本文の書式" }).getByRole("button", {
      name: width <= 600 ? "挿入" : "表を挿入",
      exact: true,
    });
    const popup = page.getByRole("dialog", { name: "表を挿入", exact: true });
    await expect(popup).toBeVisible();
    await popup.screenshot({ path: `.cache/table-popover-${width}.png` });
    const box = await popup.boundingBox();
    const anchor = await trigger.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(280);
    expect(box!.height).toBeLessThan(180);
    expect(Math.abs(box!.y + box!.height + 8 - anchor!.y)).toBeLessThan(2);
    const cols = popup.getByLabel("列数", { exact: true });
    const rows = popup.getByLabel("データ行数");
    expect((await cols.boundingBox())!.y).toBe((await rows.boundingBox())!.y);
    const apply = popup.getByRole("button", { name: "表を挿入", exact: true });
    await expect(popup.getByRole("status")).toHaveText("2列・全3行（うち見出し1行）");
    await cols.fill("0");
    await rows.fill("");
    await apply.click();
    await expect(popup.getByRole("alert")).toHaveText("列数は1〜30の整数で入力してください");
    await expect(cols).toBeFocused();
    await cols.fill("3");
    await expect(cols).not.toHaveAttribute("aria-invalid");
    await apply.click();
    await expect(popup.getByRole("alert")).toHaveText("データ行数は0〜100の整数で入力してください");
    await expect(rows).toBeFocused();
    await expect(body.locator("table")).toHaveCount(tables);
    await rows.fill("0");
    await expect(popup.getByRole("status")).toHaveText("3列・全1行（うち見出し1行）");
    await page.keyboard.press("Enter");
    await expect(body.locator("table")).toHaveCount(tables + 1);
    await expect(body.locator("th")).toHaveCount(headingCells + 3);
    await expect(body.locator("td")).toHaveCount(dataCells);
    await expect(firstParagraph).toHaveText(paragraphText!);
    await expect(body).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(body.locator("table")).toHaveCount(tables);
    await expect(firstParagraph).toHaveText(paragraphText!);
    await expect(page.getByText("未確定のまま下書き保存", { exact: true })).toHaveCount(0);
    await body.locator("p").first().click();
    await page.route("**/api/images", (route) =>
      route.fulfill({ json: { url: "/test-upload.png" } }),
    );
    await page.route("**/test-upload.png", (route) =>
      route.fulfill({
        contentType: "image/png",
        body: Buffer.from(imageBase64, "base64"),
      }),
    );
    const chooserPromise = page.waitForEvent("filechooser");
    await (await insertControl(page, "画像をアップロード")).click();
    const chooser = await chooserPromise;
    await expect(page.locator(".document-command-dialog")).toHaveCount(0);
    await chooser.setFiles({
      name: "image.png",
      mimeType: "image/png",
      buffer: Buffer.from(imageBase64, "base64"),
    });
    const figures = body
      .locator("figure")
      .filter({ has: page.locator('img[src="/test-upload.png"]') });
    await expect(figures).toHaveCount(1);
    const decoded = figures.first().locator("img");
    await expect(decoded).toHaveAttribute("width", "4");
    await expect(decoded).toHaveAttribute("height", "4");
    await figures.first().locator("figcaption p").click();
    await page.keyboard.type("Direct caption");
    await expect(figures.first().locator("figcaption")).toHaveText("Direct caption");
    const data = await page.evaluateHandle((base64) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], "dropped.png", {
          type: "image/png",
        }),
      );
      return transfer;
    }, imageBase64);
    const paragraph = body.locator("p").first();
    await paragraph.scrollIntoViewIfNeeded();
    const target = await paragraph.boundingBox();
    await paragraph.dispatchEvent("drop", {
      dataTransfer: data,
      clientX: target!.x + 10,
      clientY: target!.y + 10,
    });
    await expect(figures).toHaveCount(2);
    await page.route("**/api/images", (route) =>
      route.fulfill({ status: 400, json: { error: "画像の形式が不正です" } }),
    );
    await paragraph.dispatchEvent("drop", {
      dataTransfer: data,
      clientX: target!.x + 10,
      clientY: target!.y + 10,
    });
    await expect(page.getByRole("status").filter({ hasText: "画像の形式が不正です" })).toHaveText(
      "画像の形式が不正です",
    );
    const retry = page.getByRole("button", { name: "画像を選び直す" });
    await expect(retry).toBeVisible();
    if (width <= 600) {
      const notice = page.locator(".document-upload-status");
      const originalNotice = (await notice.boundingBox())!;
      await page.evaluate(() => {
        const visual = window.visualViewport!;
        Object.defineProperties(visual, {
          height: { value: 325, configurable: true },
          offsetTop: { value: 90, configurable: true },
          width: { value: 220, configurable: true },
          offsetLeft: { value: 120, configurable: true },
        });
        visual.dispatchEvent(new Event("resize"));
      });
      await expect
        .poll(async () => {
          const current = (await notice.boundingBox())!;
          return (
            current.y >= 97 && current.y + current.height <= 408 && current.y < originalNotice.y
          );
        })
        .toBe(true);
      await expect(retry).toBeVisible();
      const insertToggle = page
        .getByRole("toolbar", { name: "本文の書式" })
        .getByRole("button", { name: "挿入", exact: true });
      const pannedMenu = page.getByRole("group", { name: "挿入", exact: true });
      await insertToggle.click();
      await expect(pannedMenu).toBeVisible();
      await expect
        .poll(async () => {
          const panel = (await pannedMenu.boundingBox())!;
          const recovery = (await notice.boundingBox())!;
          return (
            panel.x >= 127 &&
            panel.x + panel.width <= 333 &&
            panel.y >= 97 &&
            panel.x < recovery.x + recovery.width &&
            panel.y + panel.height <= recovery.y - 7
          );
        })
        .toBe(true);
      for (const choice of [...(await pannedMenu.getByRole("button").all()), retry]) {
        const pannedHit = await choice.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          );
        });
        expect(pannedHit).toBe(true);
      }
      const pannedChooser = page.waitForEvent("filechooser");
      await retry.click();
      await (await pannedChooser).setFiles([]);
      await page.evaluate(() => {
        const visual = window.visualViewport!;
        Reflect.deleteProperty(visual, "height");
        Reflect.deleteProperty(visual, "offsetTop");
        Reflect.deleteProperty(visual, "width");
        Reflect.deleteProperty(visual, "offsetLeft");
        visual.dispatchEvent(new Event("scroll"));
      });
      await expect.poll(async () => (await notice.boundingBox())!.y).toBe(originalNotice.y);
      const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
      await toolbar.getByRole("button", { name: "挿入", exact: true }).click();
      const menu = page.getByRole("group", { name: "挿入", exact: true });
      await expect(menu.getByRole("button")).toHaveCount(3);
      const close = page.locator(".document-upload-status").getByRole("button", { name: "閉じる" });
      for (const control of [...(await menu.getByRole("button").all()), retry, close]) {
        const hit = await control.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          );
        });
        expect(hit).toBe(true);
      }
      await retry.evaluate((button) => {
        for (const type of ["pointerdown", "pointerup", "click"]) {
          button.addEventListener(
            type,
            () => {
              button.dataset.testPointerPath = [button.dataset.testPointerPath, type]
                .filter(Boolean)
                .join(" ");
            },
            { once: true },
          );
        }
      });
      const retryPicker = page.waitForEvent("filechooser");
      await retry.click();
      await (await retryPicker).setFiles([]);
      await expect(retry).toHaveAttribute("data-test-pointer-path", "pointerdown pointerup click");
      await expect(menu).toBeHidden();
      await expect(close).toBeVisible();

      await paragraph.click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/heading-3");
      await expect(page.getByRole("listbox", { name: "本文コマンド" })).toBeVisible();
      await page.route("**/api/images", (route) =>
        route.fulfill({ json: { url: "/test-retried.png" } }),
      );
      await page.route("**/test-retried.png", (route) =>
        route.fulfill({ contentType: "image/png", body: Buffer.from(imageBase64, "base64") }),
      );
      const validRetry = page.waitForEvent("filechooser");
      await retry.click();
      await (
        await validRetry
      ).setFiles({
        name: "retried.png",
        mimeType: "image/png",
        buffer: Buffer.from(imageBase64, "base64"),
      });
      await expect(body.locator('img[src="/test-retried.png"]')).toHaveCount(1);
      await expect(body).toContainText("/heading-3");
      await expect(page.locator(".document-upload-status")).toHaveCount(0);
    }
    await expect(figures).toHaveCount(2);
    await expect(page.locator(".document-command-dialog")).toHaveCount(0);
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a pending image upload does not take over a later command or keyboard focus", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  await body.fill("Pending upload anchor");
  await expect(body.locator("p")).toHaveText("Pending upload anchor");
  const imageBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 4;
    canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const pending = deferred();
  const respond = deferred();
  await page.route("**/api/images", async (route) => {
    pending.resolve();
    await respond.promise;
    await route.fulfill({ json: { url: "/test-deferred.png" } });
  });
  await page.route("**/test-deferred.png", (route) =>
    route.fulfill({ contentType: "image/png", body: Buffer.from(imageBase64, "base64") }),
  );
  const chooser = page.waitForEvent("filechooser");
  await (await insertControl(page, "画像をアップロード")).click();
  await (
    await chooser
  ).setFiles({
    name: "pending.png",
    mimeType: "image/png",
    buffer: Buffer.from(imageBase64, "base64"),
  });
  try {
    await pending.promise;
    await body.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    const pendingDirectives = ["```mermaid", "$$", ":::{dropdown}", ":::{figure}"];
    for (const [index, directive] of pendingDirectives.entries()) {
      await page.keyboard.insertText(directive);
      await expect(body.locator("p").last()).toHaveText(directive);
      await page.keyboard.press("Enter");
      const next = `Separate paragraph ${index + 1}`;
      await page.keyboard.type(next);
      const paragraphs = await body.locator("p").allTextContents();
      expect(paragraphs).toEqual(expect.arrayContaining([directive, next]));
      await page.keyboard.press("Enter");
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.type("/heading-3");
    await expect(page.getByRole("listbox", { name: "本文コマンド" })).toHaveCount(0);
    await expect(body).toContainText("/heading-3");

    const linkDuringUpload = await insertControl(page, "リンクを挿入");
    await expect(linkDuringUpload).toHaveAttribute("aria-disabled", "true");
    await expect(linkDuringUpload).toHaveAttribute("aria-description", /画像を処理中/);
    await linkDuringUpload.dispatchEvent("click");
    await expect(page.getByRole("dialog", { name: "リンクを挿入" })).toHaveCount(0);

    const undo = page.getByRole("button", { name: "元に戻す" });
    await undo.focus();
    respond.resolve();
    await expect(body.locator('img[src="/test-deferred.png"]')).toHaveCount(1);
    await expect(body).toContainText("/heading-3");
    await expect(undo).toBeFocused();
    await (await insertControl(page, "リンクを挿入")).click();
    await expect(page.getByRole("dialog", { name: "リンクを挿入" })).toBeVisible();
  } finally {
    respond.resolve();
  }
});

test("file selection cannot insert into a different draft revision", async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const data = { name: "stale.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") };
  let requests = 0;
  await page.route("**/api/images", (route) => {
    requests++;
    return route.fulfill({ json: { url: "/test-fresh.png" } });
  });
  await page.route("**/test-fresh.png", (route) =>
    route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") }),
  );
  await body.locator("p").last().click();
  const stale = page.waitForEvent("filechooser");
  await (await insertControl(page, "画像をアップロード")).click();
  const stalePicker = await stale;
  // Model an edit on the document while the browser's chooser is pending.
  await body.fill("A shorter draft");
  await stalePicker.setFiles(data);
  await expect(
    page.getByRole("status").filter({ hasText: "ファイル選択中に本文が変わりました" }),
  ).toBeVisible();
  await expect(body).toHaveText("A shorter draft");
  expect(requests).toBe(0);

  const oldEdit = page.waitForEvent("filechooser");
  await (await insertControl(page, "画像をアップロード")).click();
  const oldEditPicker = await oldEdit;
  const modeButton = page
    .locator(".article-header-edit:visible, .article-sticky-edit:visible")
    .first();
  await expect(modeButton).toHaveText("完了");
  await modeButton.click();
  await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
  await expect(modeButton).toHaveText("編集");
  await modeButton.click();
  await expect(body).toBeVisible();
  await oldEditPicker.setFiles(data);
  await expect(
    page.getByRole("status").filter({ hasText: "ファイル選択中に編集を終了しました" }),
  ).toBeVisible();
  expect(requests).toBe(0);
  await expect(body).toHaveText("A shorter draft");

  const fresh = page.waitForEvent("filechooser");
  await (await insertControl(page, "画像をアップロード")).click();
  await (await fresh).setFiles(data);
  await expect(body.locator('img[src="/test-fresh.png"]')).toHaveCount(1);
  expect(requests).toBe(1);
});

test("late image insertion preserves the editor's active bold typing", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const pending = deferred();
  const respond = deferred();
  await page.route("**/api/images", async (route) => {
    pending.resolve();
    await respond.promise;
    await route.fulfill({ json: { url: "/test-bold.png" } });
  });
  await page.route("**/test-bold.png", (route) =>
    route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") }),
  );
  await body.locator("p").first().click();
  const chooser = page.waitForEvent("filechooser");
  await (await insertControl(page, "画像をアップロード")).click();
  await (
    await chooser
  ).setFiles({
    name: "bold-timing.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  try {
    await pending.promise;
    const paragraph = body.locator("p").nth(1);
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+b");
    respond.resolve();
    await expect(body.locator('img[src="/test-bold.png"]')).toHaveCount(1);
    await expect(body).toBeFocused();
    await page.keyboard.type("Bold after upload");
    await expect(body.locator("b").filter({ hasText: "Bold after upload" })).toHaveCount(1);
  } finally {
    respond.resolve();
  }
});

test.describe("touch formatting", () => {
  test.use({ hasTouch: true });

  test("phone character formatting remains usable while an image upload is pending", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ width: 390, height: 800 });
    await openEditorFixture(page, baseURL);
    const body = page.locator("article .ProseMirror[contenteditable=true]");
    await expect(body).toBeVisible({ timeout: 45_000 });
    await body.fill("Original image anchor");
    const bytes = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 4;
      canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const pending = deferred();
    const resume = deferred();
    await page.route("**/api/images", async (route) => {
      pending.resolve();
      await resume.promise;
      await route.fulfill({ json: { url: "/toolkit-format-pending.png" } });
    });
    await page.route("**/toolkit-format-pending.png", (route) =>
      route.fulfill({ contentType: "image/png", body: Buffer.from(bytes, "base64") }),
    );
    const file = page.waitForEvent("filechooser");
    await page
      .getByRole("toolbar", { name: "本文の書式" })
      .getByRole("button", { name: "挿入", exact: true })
      .tap();
    await page
      .getByRole("group", { name: "挿入", exact: true })
      .getByRole("button", { name: "画像をアップロード", exact: true })
      .tap();
    await (
      await file
    ).setFiles({ name: "format.png", mimeType: "image/png", buffer: Buffer.from(bytes, "base64") });
    try {
      await pending.promise;
      await body.locator("p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
      const format = toolbar.getByRole("button", { name: "書式", exact: true });
      const bold = toolbar.getByRole("button", { name: "太字", exact: true });
      await expect(bold).toBeEnabled();
      await bold.tap();
      await expect(bold).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.insertText("Bold later");
      await format.tap();
      const menu = page.getByRole("group", { name: "書式", exact: true });
      const heading = menu.getByRole("button", { name: "見出し H2", exact: true });
      await expect(heading).toHaveAttribute("aria-disabled", "true");
      await expect(heading).toHaveAttribute("aria-description", /画像を処理中/);
      const reason = heading.getByText("画像を処理中です。完了後に使えます", { exact: true });
      await expect(reason).toBeHidden();
      const beforeUnavailable = await body.evaluate((host) => [
        host.textContent,
        window.getSelection()?.anchorOffset,
      ]);
      await heading.tap({ force: true });
      await expect(menu).toBeVisible();
      await expect(reason).toBeVisible();
      const [reasonBox, menuBox] = await Promise.all([reason.boundingBox(), menu.boundingBox()]);
      expect(reasonBox!.y).toBeGreaterThanOrEqual(menuBox!.y);
      expect(reasonBox!.y + reasonBox!.height).toBeLessThanOrEqual(menuBox!.y + menuBox!.height);
      await expect(body).toBeFocused();
      expect(
        await body.evaluate((host) => [host.textContent, window.getSelection()?.anchorOffset]),
      ).toEqual(beforeUnavailable);
      const italic = menu.getByRole("button", { name: "斜体", exact: true });
      await expect(italic).toBeEnabled();
      await italic.tap();
      await expect(menu).toBeHidden();
      await page.keyboard.insertText(" italic later");
      const selection = () =>
        body.evaluate(() => {
          const s = window.getSelection();
          return [s?.anchorNode?.textContent, s?.anchorOffset];
        });
      const before = await selection();
      resume.resolve();
      await expect(body.locator('img[src="/toolkit-format-pending.png"]')).toHaveCount(1);
      await expect(body.locator("p").filter({ hasText: "Original image anchor" })).toHaveCount(1);
      await expect(body.locator("b")).toContainText("Bold later");
      await expect(body.locator("i")).toContainText("italic later");
      expect(await selection()).toEqual(before);
      await expect(body).toBeFocused();
      await format.tap();
      await expect(heading).toBeEnabled();
    } finally {
      resume.resolve();
    }
  });
});
