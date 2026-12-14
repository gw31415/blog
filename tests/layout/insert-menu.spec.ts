import { expect, test } from "@playwright/test";
import { openEditorFixture } from "./editor-fixture";

type InsertFocusEvent = { type: string; focused: boolean; prevented: boolean };

declare global {
  interface Window {
    recordInsertFocusEvent: (event: InsertFocusEvent) => void;
  }
}

test.use({ hasTouch: true });

test("compact insert actions keep the selected text and the touch file picker", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
  const toggle = toolbar.getByRole("button", { name: "挿入", exact: true });
  const group = page.getByRole("group", { name: "挿入", exact: true });
  const table = group.getByRole("button", { name: "表を挿入" });
  const link = group.getByRole("button", { name: "リンクを挿入" });
  const image = group.getByRole("button", { name: "画像をアップロード" });
  await expect(toolbar.getByRole("button")).toHaveCount(5);

  const paragraph = body.locator("p").first();
  await paragraph.click({ position: { x: 2, y: 2 } });
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
  const selection = () => page.evaluate(() => window.getSelection()?.toString());
  const text = await selection();
  expect(text).toBeTruthy();
  await expect(body).toBeFocused();
  const events: InsertFocusEvent[] = [];
  await page.exposeFunction("recordInsertFocusEvent", (event: (typeof events)[number]) => {
    events.push(event);
  });
  await toggle.evaluate((button) => {
    const editor = document.activeElement!;
    const record = (event: Event) =>
      window.recordInsertFocusEvent({
        type: event.type,
        focused: document.activeElement === editor,
        prevented: event.defaultPrevented,
      });
    for (const type of ["pointerdown", "mousedown", "click"])
      button.addEventListener(type, record, { once: true });
    editor.addEventListener("blur", record, { once: true });
  });
  await toggle.tap();
  await expect(group).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(body).toBeFocused();
  expect(await selection()).toBe(text);
  await expect
    .poll(() => events.filter(({ type }) => type !== "mousedown").map(({ type }) => type))
    .toEqual(["pointerdown", "click"]);
  expect(events.every(({ focused }) => focused)).toBe(true);
  const compatibilityMousedown = events.find(({ type }) => type === "mousedown");
  if (compatibilityMousedown) expect(compatibilityMousedown.prevented).toBe(true);
  console.log("Insert tap focus events", events);
  await toggle.tap();
  await expect(group).toBeHidden();
  // Some touch compatibility sequences report click detail 0.
  const canceled = await toggle.evaluate((button) => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 0 });
    const defaultSuppressed = !button.dispatchEvent(mousedown);
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    return defaultSuppressed;
  });
  expect(canceled).toBe(true);
  await expect(group).toBeVisible();
  await expect(body).toBeFocused();
  expect(await selection()).toBe(text);
  const bounds = (await group.boundingBox())!;
  const trigger = (await toggle.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThan(trigger.y);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  for (const control of [toggle, table, link, image]) {
    const hit = await control.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
      );
    });
    expect(hit).toBe(true);
    const size = (await control.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    expect(size.width).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: ".cache/insert-390-open.png" });
  await link.tap();
  const popup = page.getByRole("dialog", { name: "リンクを挿入" });
  await expect(group).toBeHidden();
  await expect(popup.getByLabel("文章")).toHaveValue(text!);
  await expect(popup.getByLabel("URL")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(body).toBeFocused();

  const undo = toolbar.getByRole("button", { name: "元に戻す" });
  await undo.focus();
  await page.keyboard.press("End");
  await expect(toggle).toBeFocused();
  await toggle.evaluate((button) => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    button.dispatchEvent(
      new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch" }),
    );
  });
  await page.keyboard.press("Enter");
  await expect(table).toBeFocused();
  await page.keyboard.press("End");
  await expect(group.getByRole("button", { name: "区切り線" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(group).toBeHidden();
  await expect(toggle).toBeFocused();

  await toggle.tap();
  await paragraph.tap();
  await expect(group).toBeHidden();

  await toggle.tap();
  const picker = page.waitForEvent("filechooser");
  await image.tap();
  await (await picker).setFiles([]);
  await expect(group).toBeHidden();
  await expect(body.locator('img[src="/test-upload.png"]')).toHaveCount(0);

  await page.setViewportSize({ width: 600, height: 800 });
  await expect(toggle).toBeVisible();
  await toggle.tap();
  await expect(group).toBeVisible();
  const alignedMenu = (await group.boundingBox())!;
  const alignedToggle = (await toggle.boundingBox())!;
  expect(
    Math.abs(alignedMenu.x + alignedMenu.width - alignedToggle.x - alignedToggle.width),
  ).toBeLessThan(2);
  await table.tap();
  const tableForm = page.getByRole("dialog", { name: "表を挿入" });
  const columns = tableForm.getByLabel("列数", { exact: true });
  await expect(columns).toBeFocused();

  await page.setViewportSize({ width: 601, height: 800 });
  await expect(toggle).toBeHidden();
  await expect(group).toBeHidden();
  await expect(toolbar.getByRole("button")).toHaveCount(5);
  await expect(toolbar.getByRole("button", { name: "画像をアップロード" })).toBeVisible();
  const desktopTable = toolbar.getByRole("button", { name: "表を挿入" });
  const positionGap = async (anchor: typeof toggle) => {
    const form = (await tableForm.boundingBox())!;
    const button = (await anchor.boundingBox())!;
    return Math.abs(form.y + form.height + 8 - button.y);
  };
  await expect.poll(() => positionGap(desktopTable)).toBeLessThan(2);
  await expect(columns).toBeFocused();

  await page.setViewportSize({ width: 600, height: 800 });
  await expect(toggle).toBeVisible();
  await expect.poll(() => positionGap(toggle)).toBeLessThan(2);
  await expect(columns).toBeFocused();
  const tableCount = await body.locator("table").count();
  await columns.fill("17");
  await toggle.tap();
  await expect(tableForm).toBeHidden();
  await expect(group).toBeVisible();
  await expect(body.locator("table")).toHaveCount(tableCount);
  await table.tap();
  await expect(columns).toHaveValue("2");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(tableForm).toBeHidden();
  await expect(table).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(group).toBeHidden();

  const tabStop = toolbar.locator('button:visible[tabindex="0"]');
  await toggle.focus();
  await page.setViewportSize({ width: 601, height: 800 });
  await expect(desktopTable).toBeFocused();
  await expect(tabStop).toHaveCount(1);
  await expect(tabStop).toHaveAccessibleName("表を挿入");
  await page.keyboard.press("End");
  await expect(toolbar.getByRole("button", { name: "リンクを挿入" })).toBeFocused();
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(toggle).toBeFocused();
  await expect(tabStop).toHaveCount(1);
  await expect(tabStop).toHaveAccessibleName("挿入");

  await page.keyboard.press("Enter");
  await expect(table).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(image).toBeFocused();
  await page.setViewportSize({ width: 601, height: 800 });
  await expect(group).toBeHidden();
  await expect(toolbar.getByRole("button", { name: "画像をアップロード" })).toBeFocused();

  await body.focus();
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(body).toBeFocused();
  await expect(tabStop).toHaveCount(1);
});

test("starting a slash command replaces pointer-open insertion", async ({ page, baseURL }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const paragraph = body.locator("p").first();
  await paragraph.click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Home");
  const toggle = page.getByRole("button", { name: "挿入", exact: true });
  const group = page.getByRole("group", { name: "挿入", exact: true });
  await toggle.click();
  await expect(group).toBeVisible();
  await expect(body).toBeFocused();
  await page.keyboard.type("/heading");
  const suggestions = page.getByRole("listbox", { name: "本文コマンド" });
  await expect(suggestions).toBeVisible();
  await expect(group).toBeHidden();
  await expect(body).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(suggestions).toBeHidden();
  await expect(body).toBeFocused();
});

test("keyboard keeps the focused item visible in a short insert panel", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 180 });
  await openEditorFixture(page, baseURL);
  const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
  const toggle = toolbar.getByRole("button", { name: "挿入", exact: true });
  const menu = page.getByRole("group", { name: "挿入", exact: true });
  const first = menu.getByRole("button", { name: "表を挿入" });
  const last = menu.getByRole("button", { name: "区切り線" });
  const viewport = page.locator("[data-virtual-keyboard-viewport]");
  const dockHeight = () =>
    viewport.evaluate((root) =>
      parseFloat(root.style.getPropertyValue("--virtual-keyboard-bottom-height")),
    );
  await expect.poll(dockHeight).toBeGreaterThanOrEqual(46);
  const beforeInset = await dockHeight();
  await page.locator(".editor-dock").evaluate((dock) => {
    dock.style.setProperty("--editor-dock-safe-bottom", "34px");
  });
  await expect.poll(dockHeight).toBe(beforeInset + 34);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(first).toBeFocused();
  const centerIsReachable = (locator: typeof first) =>
    locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const visual = window.visualViewport!;
      return (
        y >= visual.offsetTop &&
        y <= visual.offsetTop + visual.height &&
        element.contains(document.elementFromPoint(x, y))
      );
    });
  await expect.poll(() => centerIsReachable(first)).toBe(true);
  expect(await menu.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  const before = await viewport.evaluate((element) => element.scrollTop);
  await page.keyboard.press("End");
  await expect(last).toBeFocused();
  await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const visibleItem = await last.evaluate((element) => {
    const panel = element.parentElement!;
    const top = panel.getBoundingClientRect().top + panel.clientTop;
    const item = element.getBoundingClientRect();
    return item.top >= top - 1 && item.bottom <= top + panel.clientHeight + 1;
  });
  expect(visibleItem).toBe(true);
  expect(await centerIsReachable(last)).toBe(true);
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(before);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  // A two-row sticky alert may leave less vertical room than one touch target.
  const sticky = viewport.locator("[data-scroll-header]");
  await sticky.evaluate((header) => header.style.setProperty("--sticky-header-height", "96px"));
  await expect
    .poll(() =>
      viewport.evaluate((root) =>
        parseFloat(root.style.getPropertyValue("--scroll-header-height")),
      ),
    )
    .toBeGreaterThanOrEqual(94);
  await toggle.tap();
  await expect(menu).toHaveAttribute("data-overlay-header", "");
  await expect.poll(() => centerIsReachable(first)).toBe(true);
  await first.tap();
  await expect(page.getByRole("dialog", { name: "表を挿入" })).toBeVisible();
});

test("open link form follows a smaller shifted visual viewport without losing edits", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  await body
    .locator("p")
    .first()
    .click({ position: { x: 2, y: 2 } });
  await page.getByRole("button", { name: "挿入", exact: true }).tap();
  await page.getByRole("button", { name: "リンクを挿入", exact: true }).tap();
  const form = page.getByRole("dialog", { name: "リンクを挿入" });
  const url = form.getByLabel("URL", { exact: true });
  await url.fill("https://example.com/not-applied");
  const before = (await form.boundingBox())!.y;

  const updateVisualViewport = (
    nextHeight: number,
    nextTop: number,
    notification: "resize" | "scroll",
  ) =>
    page.evaluate(
      ({ height, offsetTop, event }) => {
        const visual = window.visualViewport!;
        Object.defineProperties(visual, {
          height: { value: height, configurable: true },
          offsetTop: { value: offsetTop, configurable: true },
        });
        visual.dispatchEvent(new Event(event));
      },
      { height: nextHeight, offsetTop: nextTop, event: notification },
    );
  const visibleWithin = async (top: number, height: number) => {
    const bounds = (await form.boundingBox())!;
    return bounds.y >= top + 7 && bounds.y + bounds.height <= top + height - 7;
  };

  const viewport = page.locator("[data-virtual-keyboard-viewport]");
  const initialScroll = await viewport.evaluate((root) => root.scrollTop);
  await updateVisualViewport(110, 210, "resize");
  await expect.poll(() => visibleWithin(210, 110)).toBe(true);
  expect((await form.boundingBox())!.y).toBeLessThan(before);
  expect(await form.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  await updateVisualViewport(110, 280, "scroll");
  await expect.poll(() => visibleWithin(280, 110)).toBe(true);
  await expect(url).toBeFocused();
  await expect(url).toHaveValue("https://example.com/not-applied");
  const scrollUnchanged = await viewport.evaluate((root) => root.scrollTop);
  expect(scrollUnchanged).toBe(initialScroll);
  await url.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
  await expect(form).toBeVisible();
  await expect(url).toBeFocused();
  await expect(url).toHaveValue("https://example.com/not-applied");
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(body.locator('a[href="https://example.com/not-applied"]')).toHaveCount(0);
  await expect(body).toBeFocused();

  await page.evaluate(() => {
    const visual = window.visualViewport!;
    Object.defineProperties(visual, {
      width: { value: 130, configurable: true },
      offsetLeft: { value: 170, configurable: true },
      height: { value: 320, configurable: true },
      offsetTop: { value: 140, configurable: true },
    });
    visual.dispatchEvent(new Event("resize"));
  });
  // The synthetic hit coordinates remain in the full layout viewport.
  await page.getByRole("button", { name: "挿入", exact: true }).tap();
  await page.getByRole("button", { name: "リンクを挿入", exact: true }).tap();
  await expect(form).toBeVisible();
  await url.focus();
  await page.keyboard.press("Tab");
  const cancel = form.getByRole("button", { name: "キャンセル", exact: true });
  const apply = form.getByRole("button", { name: "適用", exact: true });
  await expect(cancel).toBeFocused();
  const [panel, dismiss, confirm] = await Promise.all([
    form.boundingBox(),
    cancel.boundingBox(),
    apply.boundingBox(),
  ]);
  expect(panel!.width).toBeLessThanOrEqual(115);
  expect(dismiss!.height).toBeGreaterThanOrEqual(44);
  expect(dismiss!.x).toBeGreaterThanOrEqual(panel!.x);
  expect(dismiss!.x + dismiss!.width).toBeLessThanOrEqual(panel!.x + panel!.width);
  expect(confirm!.y).toBeGreaterThanOrEqual(dismiss!.y + dismiss!.height - 1);
  await cancel.tap();
  await expect(form).toBeHidden();
  await expect(body).toBeFocused();
});

test("a stale link form keeps its draft fields instead of editing a different passage", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  await body.locator("p").first().click();
  await page.getByRole("button", { name: "挿入", exact: true }).tap();
  await page.getByRole("button", { name: "リンクを挿入", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "リンクを挿入" });
  const label = dialog.getByLabel("文章");
  const url = dialog.getByLabel("URL", { exact: true });
  await label.fill("Keep this pending text");
  await url.fill("https://example.com/stale-target");
  // Programmatic focus models keyboard navigation without an outside pointer dismissal.
  await body.focus();
  await page.keyboard.press("Home");
  await page.keyboard.type("New body text ");
  await expect(body).toContainText("New body text");
  await dialog.getByRole("button", { name: "適用", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("本文が変わりました");
  await expect(label).toHaveValue("Keep this pending text");
  await expect(url).toHaveValue("https://example.com/stale-target");
  await expect(body.locator('a[href="https://example.com/stale-target"]')).toHaveCount(0);
  await expect(body).toContainText("New body text");
});

test("phone tools preserve text focus and separate formatting from insertion", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 320, height: 740 });
  await openEditorFixture(page, baseURL);
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
  const bold = toolbar.getByRole("button", { name: "太字", exact: true });
  const format = toolbar.getByRole("button", { name: "書式", exact: true });
  const insert = toolbar.getByRole("button", { name: "挿入", exact: true });
  const formatMenu = page.getByRole("group", { name: "書式", exact: true });
  const insertMenu = page.getByRole("group", { name: "挿入", exact: true });

  const dock = await toolbar.boundingBox();
  expect(dock).not.toBeNull();
  for (const button of await toolbar.getByRole("button").all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y).toBeGreaterThanOrEqual(dock!.y);
    expect(box.y + box.height).toBeLessThanOrEqual(dock!.y + dock!.height);
  }

  const paragraph = body.locator("p").first();
  await paragraph.click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Home");
  await bold.tap();
  await expect(body).toBeFocused();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.insertText("Mobile bold");
  await expect(paragraph.locator("b")).toContainText("Mobile bold");
  await bold.tap();
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.insertText(" plain");
  await expect(paragraph.locator("b")).not.toContainText("plain");
  await page.keyboard.press("Shift+Home");
  await expect(bold).toHaveAttribute("aria-pressed", "mixed");
  const mixedIndicator = await bold.evaluate(
    (element) => getComputedStyle(element, "::after").borderBlockEndWidth,
  );
  expect(mixedIndicator).toBe("1px");
  await bold.tap();
  expect(await bold.evaluate((element) => getComputedStyle(element, "::after").content)).toBe(
    "none",
  );
  await expect(paragraph.locator("b")).toContainText("Mobile bold plain");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(paragraph.locator("b")).toContainText("Mobile bold");
  await expect(paragraph.locator("b")).not.toContainText("plain");

  await format.tap();
  await expect(formatMenu).toBeVisible();
  await expect(body).toBeFocused();
  await insert.tap();
  await expect(formatMenu).toBeHidden();
  await expect(insertMenu).toBeVisible();
  await expect(body).toBeFocused();
  await format.tap();
  await expect(insertMenu).toBeHidden();
  await expect(formatMenu).toBeVisible();
  await formatMenu.getByRole("button", { name: "見出し H2" }).tap();
  await expect(formatMenu).toBeHidden();
  await expect(body.locator("h2").filter({ hasText: "Mobile bold" })).toBeVisible();

  await format.focus();
  await format.press("Enter");
  await expect(formatMenu.getByRole("button", { name: "本文", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(format).toBeFocused();
  const done = page.getByRole("button", { name: "完了", exact: true }).filter({ visible: true });
  await done.first().click();
  await expect(body).toHaveCount(0);
  await page.reload();
  const saved = page.locator("article h2").filter({ hasText: "Mobile bold" });
  await expect(saved.locator("b")).toContainText("Mobile bold");
  await expect(saved.locator("b")).not.toContainText("plain");
});

test("phone caption explains the unavailable heading without changing the document", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 320, height: 670 });
  const src = "https://example.com/synthetic-toolkit-caption.png";
  await page.route(src, (route) => route.abort());
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      {
        type: "figure",
        attrs: { src, alt: "Synthetic example" },
        content: [{ type: "paragraph", content: [{ type: "text", text: "Caption text" }] }],
      },
    ],
  });
  const body = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(body).toBeVisible({ timeout: 45_000 });
  const caption = body.locator("figure figcaption");
  await caption.tap();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const dock = page.getByRole("toolbar", { name: "本文の書式" });
  const toggle = dock.getByRole("button", { name: "書式", exact: true });
  const group = page.getByRole("group", { name: "書式", exact: true });
  const heading = group.getByRole("button", { name: "見出し H2", exact: true });
  await toggle.tap();
  await expect(heading).toHaveAttribute("aria-disabled", "true");
  await heading.tap({ force: true });
  await expect(heading.getByText("図の説明は段落のまま編集してください")).toBeVisible();
  await expect(body).toBeFocused();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("Caption text");
  await expect(body.locator("figure img")).toHaveAttribute("src", src);
  await expect(body.locator("h2")).toHaveCount(0);
  await group.getByRole("button", { name: "斜体", exact: true }).tap();
  await expect(caption.locator("i")).toHaveText("Caption text");
});
