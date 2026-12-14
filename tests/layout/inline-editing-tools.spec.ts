import { test, expect } from "@playwright/test";
import { insertControl, openEditorFixture, reopenSavedFixture } from "./editor-fixture";

for (const width of [1280, 390]) {
  test(`inline editing tools at ${width}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 800 });
    await openEditorFixture(page, baseURL);
    const body = page.locator("article .ProseMirror");
    await expect(body).toHaveAttribute("contenteditable", "true", { timeout: 45000 });
    const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
    const names =
      width <= 600
        ? ["元に戻す", "やり直す", "太字", "書式", "挿入"]
        : ["元に戻す", "やり直す", "表を挿入", "画像をアップロード", "リンクを挿入"];
    await expect(toolbar.getByRole("button")).toHaveCount(names.length);
    for (const name of names) {
      const button = toolbar.getByRole("button", { name, exact: true });
      if (name === "太字" || name === "書式") {
        await expect(button).toHaveText(name);
        await expect(button.locator("svg")).toHaveCount(0);
      } else {
        if (name !== "挿入") await expect(button).toHaveAttribute("title", name);
        await expect(button.locator("svg")).toHaveCount(1);
      }
    }
    await expect(toolbar).not.toContainText("コマンド");
    const undo = toolbar.getByRole("button", { name: "元に戻す" });
    const redo = toolbar.getByRole("button", { name: "やり直す" });
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    const paragraph = body.locator("p").first();
    await paragraph.click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("/heading-3");
    const list = page.getByRole("listbox", { name: "本文コマンド" });
    await expect(list).toBeVisible();
    await expect(page.getByRole("dialog", { name: "本文コマンド" })).toHaveCount(0);
    expect(await body.evaluate((e) => e === document.activeElement)).toBe(true);
    expect((await list.boundingBox())!.width).toBeLessThan(230);
    await expect(list.getByRole("option")).toHaveCount(1);
    await page.screenshot({ path: `.cache/inline-completion-${width}.png` });
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(body.locator("h3").first()).not.toContainText("/heading");
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(paragraph).toContainText("/heading-3");
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(body.locator("h3").first()).not.toContainText("/heading");
    await undo.click();
    await expect(paragraph).toContainText("/heading-3");
    await paragraph.click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("ArrowLeft");
    for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
    const selected = await page.evaluate(() => window.getSelection()?.toString());
    await (await insertControl(page, "リンクを挿入")).click();
    const link = page.getByRole("dialog", { name: "リンクを挿入" });
    await expect(link.getByLabel("文章")).toHaveValue(selected!);
    await expect(link.getByLabel("URL")).toBeFocused();
    await link.getByLabel("URL").fill("invalid url");
    await link.getByRole("button", { name: "作成" }).click();
    await expect(link.getByRole("alert")).toContainText("URLの形式を確認してください");
    await expect(link.getByLabel("URL")).toBeFocused();
    await expect(link.getByLabel("文章")).toHaveValue(selected!);
    await expect
      .poll(async () => {
        const bounds = (await link.boundingBox())!;
        return (await toolbar.boundingBox())!.y - bounds.y - bounds.height;
      })
      .toBeGreaterThanOrEqual(6);
    const selectedHref = "https://example.com/selected-" + width;
    await link.getByLabel("URL").fill(selectedHref);
    expect((await link.boundingBox())!.width).toBeLessThanOrEqual(280);
    await link.getByRole("button", { name: "作成" }).click();
    await expect(body.locator('a[href="' + selectedHref + '"]')).toHaveText(selected!);
    await page.keyboard.press("ArrowRight");
    await (await insertControl(page, "リンクを挿入")).click();
    await link.getByLabel("文章").fill("新しいリンク");
    const newHref = "https://example.com/new-" + width;
    await link.getByLabel("URL").fill(newHref);
    await link.getByRole("button", { name: "作成" }).click();
    await expect(body.locator('a[href="' + newHref + '"]')).toHaveText("新しいリンク");
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.press("ControlOrMeta+b");
    await (await insertControl(page, "リンクを挿入")).click();
    await page.keyboard.press("Escape");
    await expect(link).toBeHidden();
    await expect(body).toBeFocused();
    await page.keyboard.type("Bold after closing link");
    await expect(body.locator("b").filter({ hasText: "Bold after closing link" })).toHaveCount(1);
    const markers = page.locator(".editor-invisible-characters span");
    await expect(markers.first()).toBeVisible();
    const right = (await body.boundingBox())!.x + (await body.boundingBox())!.width;
    await expect
      .poll(async () => {
        const xs = await markers.evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().x),
        );
        return xs.length > 0 && xs.every((x) => x > right);
      })
      .toBe(true);
    const language = body.locator(".code-language-control").first();
    await expect(language).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.getByText("未確定のまま下書き保存", { exact: true })).toHaveCount(0);
  });
}

test("keyboard and mobile link controls update and unlink one formatted link", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 320, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror");
  await expect(body).toHaveAttribute("contenteditable", "true", { timeout: 45_000 });
  const paragraph = body.locator("p").first();
  await paragraph.click({ position: { x: 3, y: 3 } });
  await expect(body).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("Linked");
  await expect(paragraph.locator("b").filter({ hasText: "Linked" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+b");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Linked");
  await page.keyboard.press("ControlOrMeta+k");
  const insert = page.getByRole("dialog", { name: "リンクを挿入" });
  await expect(insert.getByLabel("文章")).toHaveValue("Linked");
  const url = insert.getByLabel("URL");
  await expect(url).toBeFocused();
  await expect(url).toHaveAttribute("inputmode", "url");
  await expect(insert.getByRole("button", { name: "リンクを解除" })).toHaveCount(0);
  await url.fill("/journal");
  await insert.getByRole("button", { name: "作成" }).click();
  let linked = paragraph.locator('a[href="/journal"]');
  await expect(linked).toHaveText("Linked");
  await expect(paragraph.locator("b").filter({ hasText: "Linked" })).toBeVisible();

  const selectInsideLink = (count: number) =>
    linked.evaluate((link, selected) => {
      const text = document.createTreeWalker(link, NodeFilter.SHOW_TEXT).nextNode();
      if (!text) throw new Error("Missing synthetic link text");
      link.closest<HTMLElement>(".ProseMirror")!.focus({ preventScroll: true });
      window.getSelection()!.setBaseAndExtent(text, 2, text, 2 + selected);
      document.dispatchEvent(new Event("selectionchange"));
    }, count);
  // Use a point inside the mark, not an ambiguous boundary after closing the form.
  await selectInsideLink(1);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(insert).toBeVisible();
  await expect(insert.getByRole("button", { name: "リンクを解除" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await selectInsideLink(0);
  await (await insertControl(page, "リンクを挿入")).click();
  const edit = page.getByRole("dialog", { name: "リンクを編集" });
  await expect(edit.getByLabel("URL")).toHaveValue("/journal");
  await edit.getByLabel("URL").fill("#journal");
  await edit.getByRole("button", { name: "更新" }).click();
  linked = paragraph.locator('a[href="#journal"]');
  await expect(linked).toHaveText("Linked");

  await selectInsideLink(0);
  await page.keyboard.press("ControlOrMeta+k");
  const remove = edit.getByRole("button", { name: "リンクを解除" });
  const bounds = (await remove.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  await remove.click();
  await expect(linked).toHaveCount(0);
  await expect(paragraph.locator("b").filter({ hasText: "Linked" })).toBeVisible();
  await reopenSavedFixture(page);
  const savedLabel = page.locator("article b").filter({ hasText: "Linked" });
  await expect(savedLabel).toBeVisible();
  await expect(page.locator("article a").filter({ hasText: "Linked" })).toHaveCount(0);
});

test("canceling a link update leaves the caret inside the formatted link", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  const href = "https://example.com/caret-link";
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "abcdef",
            marks: [{ type: "b" }, { type: "link", attrs: { href } }],
          },
        ],
      },
    ],
  });
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const form = page.getByRole("dialog", { name: "リンクを編集" });
  const link = body.locator(`a[href="${href}"]`);
  await expect(link).toHaveText("abcdef");
  await expect(body.locator("b")).toHaveText("abcdef");
  const setCaret = async (offset: number) => {
    await link.evaluate((anchor, targetOffset) => {
      const text = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT).nextNode();
      const editor = anchor.closest<HTMLElement>(".ProseMirror");
      const selection = window.getSelection();
      if (!text || !editor || !selection) throw new Error("Test caret requires an existing link");
      editor.focus({ preventScroll: true });
      selection.setBaseAndExtent(text, targetOffset, text, targetOffset);
    }, offset);
    await expect
      .poll(() =>
        link.evaluate((anchor) => {
          const selection = window.getSelection();
          return selection?.isCollapsed && anchor.contains(selection.anchorNode)
            ? selection.anchorOffset
            : -1;
        }),
      )
      .toBe(offset);
  };
  await setCaret(3);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(form.getByLabel("文章")).toHaveValue("abcdef");
  await form.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(body).toBeFocused();
  await page.keyboard.insertText("X");
  await expect(link).toHaveText("abcXdef");
  await expect(body.locator("b")).toHaveText("abcXdef");

  await setCaret(2);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(form.getByLabel("文章")).toHaveValue("abcXdef");
  await page.keyboard.press("Escape");
  await expect(body).toBeFocused();
  await page.keyboard.insertText("Y");
  await expect(link).toHaveText("abYcXdef");
  await expect(body.locator("b")).toHaveText("abYcXdef");
});

test("updating only the URL from inside a mixed-format link preserves its text and marks", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 320, height: 800 });
  const oldHref = "/older-citation";
  const newHref = "#new-citation";
  const title = "Source title";
  const mark = { type: "link", attrs: { href: oldHref, title } };
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Bold", marks: [{ type: "b" }, mark] },
          { type: "text", text: " then plain", marks: [mark] },
        ],
      },
    ],
  });
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const original = body.locator(`a[href="${oldHref}"]`).first();
  await original.evaluate((anchor) => {
    const text = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT).nextNode();
    const editor = anchor.closest<HTMLElement>(".ProseMirror");
    const selection = window.getSelection();
    if (!text || !editor || !selection) throw new Error("Expected the existing mixed-format link");
    editor.focus({ preventScroll: true });
    selection.setBaseAndExtent(text, 2, text, 2);
  });
  await expect
    .poll(() =>
      original.evaluate((anchor) => {
        const selection = window.getSelection();
        return selection?.isCollapsed && anchor.contains(selection.anchorNode)
          ? selection.anchorOffset
          : -1;
      }),
    )
    .toBe(2);
  await page.keyboard.press("ControlOrMeta+k");
  const form = page.getByRole("dialog", { name: "リンクを編集" });
  await expect(form.getByLabel("文章")).toHaveValue("Bold then plain");
  await expect(form.getByLabel("URL")).toHaveValue(oldHref);
  await form.getByLabel("URL").fill(newHref);
  await form.getByRole("button", { name: "更新", exact: true }).click();

  const expectUpdatedLink = async () => {
    const article = page.locator("article");
    const updated = article.locator(`a[href="${newHref}"]`);
    await expect
      .poll(() =>
        updated.evaluateAll((anchors) => anchors.map((anchor) => anchor.textContent).join("")),
      )
      .toBe("Bold then plain");
    await expect(article.locator(`a[href="${oldHref}"]`)).toHaveCount(0);
    await expect(article.locator("b")).toHaveText("Bold");
    expect(
      await updated.evaluateAll((anchors) =>
        anchors.every((anchor) => anchor.getAttribute("title") === "Source title"),
      ),
    ).toBe(true);
  };
  await expectUpdatedLink();
  await reopenSavedFixture(page);
  await expectUpdatedLink();
});

test("a stale unlink keeps the prior link and unapplied form values", async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Original link",
            marks: [{ type: "link", attrs: { href: "/original" } }],
          },
        ],
      },
    ],
  });
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const original = body.locator('a[href="/original"]');
  await original.evaluate((anchor) => {
    const text = anchor.firstChild!;
    anchor.closest<HTMLElement>(".ProseMirror")!.focus({ preventScroll: true });
    window.getSelection()!.setBaseAndExtent(text, 3, text, 3);
  });
  await expect
    .poll(() =>
      original.evaluate((anchor) => {
        const selection = window.getSelection();
        return selection?.isCollapsed && anchor.contains(selection.anchorNode)
          ? selection.anchorOffset
          : -1;
      }),
    )
    .toBe(3);
  await page.keyboard.press("ControlOrMeta+k");
  const form = page.getByRole("dialog", { name: "リンクを編集" });
  const url = form.getByLabel("URL");
  await url.fill("/pending");
  // Simulate a second document transaction such as a background upload finishing.
  await body.evaluate((element) => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes the callback into the browser.
    const isEditorHost = (
      node: HTMLElement | SVGElement,
    ): node is HTMLElement & { editor: import("@tiptap/core").Editor } =>
      node instanceof HTMLElement &&
      "editor" in node &&
      typeof node.editor === "object" &&
      node.editor !== null &&
      "state" in node.editor &&
      "view" in node.editor;
    if (!isEditorHost(element)) throw new Error("Expected Tiptap to own the editor DOM");
    const { editor } = element;
    const { state } = editor;
    editor.view.dispatch(
      state.tr.insert(
        state.doc.content.size,
        state.schema.nodes.paragraph.create(null, state.schema.text("Second transaction")),
      ),
    );
  });
  await form.getByRole("button", { name: "リンクを解除" }).click();
  await expect(form).toBeVisible();
  await expect(url).toHaveValue("/pending");
  await expect(form.getByRole("alert")).toContainText("本文が変わりました");
  await expect(original).toHaveText("Original link");
  await expect(body.getByText("Second transaction")).toBeVisible();
});
