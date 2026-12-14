import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`draft preview shows actual metadata without an empty-field annotation at ${width}px`, async ({
    page,
    baseURL,
  }, testInfo) => {
    if (!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) {
      throw new Error("Draft preview requires a disposable local database");
    }
    await page.setViewportSize({ width, height: 900 });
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
    const { id } = await call("create_draft", { requestId: randomUUID() });
    const { version } = await call("get_draft", { identifier: id });
    await call("save_draft", {
      identifier: id,
      expectedVersion: version,
      title: "読み返すための下書き",
      subtitle: "",
      description: "",
      tags: ["検証"],
      body: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "下書き本文。" }] }],
      },
    });
    await page.goto(`/blog/${id}`);
    await expect(page.getByText("検証", { exact: true })).toBeVisible();
    const article = page.locator(".article-content");
    await expect(article).toContainText("下書き本文。");
    const misleading = "副題・説明・タグなし";
    const expectNoAnnotation = async () => {
      expect(
        await article.evaluate((el) => getComputedStyle(el, "::before").content),
      ).not.toContain(misleading);
      await expect(page.getByText(misleading, { exact: true })).toHaveCount(0);
      await expect(article).toHaveCSS("box-shadow", "none");
    };
    const capture = async (name: string) => {
      if (process.env.REI_CAPTURE_DRAFT_UI)
        await page.screenshot({ path: testInfo.outputPath(name) });
    };
    await capture("01-draft-preview.png");
    await expectNoAnnotation();

    for (let turn = 0; turn < 2; turn++) {
      const before = await article.boundingBox();
      const edit = page.locator(".article-header-edit");
      await edit.click();
      await expect(page.locator('[data-article-field="title"]')).toHaveAttribute(
        "contenteditable",
        "true",
        { timeout: 20000 },
      );
      if (!turn) await capture("02-editing.png");
      await edit.click();
      await expect(page.locator('[data-article-field="title"]')).toHaveAttribute(
        "contenteditable",
        "false",
      );
      await expect(page.getByText("検証", { exact: true })).toBeVisible();
      await expectNoAnnotation();
      expect(Math.abs((await article.boundingBox())!.y - before!.y)).toBeLessThanOrEqual(1);
    }
    await capture("03-after-editing.png");
  });
}
