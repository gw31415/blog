import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";

export async function openEditorFixture(
  page: Page,
  baseURL: string | undefined,
  initialBody?: object,
) {
  if (!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) {
    throw new Error("Editor mutation tests require the disposable local database");
  }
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
  // Autosave is real in these tests; reusing the sample would carry history and
  // partially edited content between different viewport cases.
  const original = await call("get_post", { identifier: "document-showcase" });
  const draft = await call("create_draft", { requestId: randomUUID() });
  const version = await call("get_draft", { identifier: draft.id });
  await call("save_draft", {
    identifier: draft.id,
    expectedVersion: version.version,
    title: original.title,
    body: initialBody ?? original.body,
  });
  await page.goto("/blog/" + draft.id + "?edit=1");
}

export async function insertControl(page: Page, label: string) {
  const toolbar = page.getByRole("toolbar", { name: "本文の書式" });
  await expect(toolbar).toBeVisible({ timeout: 45_000 });
  const toggle = toolbar.getByRole("button", { name: "挿入", exact: true });
  if (await toggle.isVisible()) {
    await toggle.click();
    return page.getByRole("group", { name: "挿入", exact: true }).getByRole("button", {
      name: label,
      exact: true,
    });
  }
  return toolbar.getByRole("button", { name: label, exact: true });
}

export async function reopenSavedFixture(page: Page) {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost"].includes(url.hostname))
    throw new Error("Draft round trips require the disposable local database");
  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>("[data-virtual-keyboard-viewport]");
    if (viewport?.hasAttribute("data-internal-scroll")) viewport.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  const header = page.locator(".article-header-edit");
  await expect(header).toHaveText("完了");
  await expect
    .poll(() =>
      header.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        );
      }),
    )
    .toBe(true);
  const rect = (await header.boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
  url.searchParams.delete("edit");
  await page.goto(url.toString());
  await expect(page.locator("article")).toBeVisible();
  // The fresh reader is initially SSR-only and does not set the editor runtime's view marker.
  await expect(page.locator('article .ProseMirror[contenteditable="true"]')).toHaveCount(0);
}
