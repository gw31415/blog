import { expect, test } from "@playwright/test";
import { openEditorFixture, reopenSavedFixture } from "./editor-fixture";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

test("keeps figure and caption through slash, Markdown fence, and save", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 800 });
  const src = "https://example.com/synthetic-caption.png";
  await page.route(src, (route) => route.abort());
  await openEditorFixture(page, baseURL, {
    type: "doc",
    content: [
      paragraph("Ordinary line"),
      {
        type: "figure",
        attrs: { src, alt: "Synthetic example" },
        content: [paragraph("Caption text")],
      },
      paragraph("Another line"),
    ],
  });
  const editor = page.locator("article .ProseMirror[contenteditable=true]");
  await expect(editor).toBeVisible({ timeout: 45_000 });
  const figure = editor.locator("figure");
  const caption = figure.locator("figcaption p");
  const suggestions = page.getByRole("listbox", { name: "本文コマンド" });
  const search = page.getByRole("textbox", { name: "コマンド検索" });

  await caption.click();
  await page.keyboard.press("ControlOrMeta+Alt+2");
  await page.keyboard.press("ControlOrMeta+Shift+b");
  await expect(caption).toHaveText("Caption text");
  await page.keyboard.press("Home");
  await page.keyboard.type("/heading-2");
  await expect(suggestions).toBeVisible();
  await expect(suggestions.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(caption).toHaveText("/heading-2Caption text");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  for (const query of ["blockquote", "bullet-list", "ordered-list", "task-list", "paragraph"]) {
    await page.keyboard.press("ControlOrMeta+/");
    await search.fill(query);
    await expect(suggestions.getByRole("option")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();
  }
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("ControlOrMeta+/");
  await search.fill("bold");
  await suggestions.getByRole("option", { name: /太字/ }).click();
  await expect(caption.locator("b")).toHaveText("/heading-2Caption text");

  await caption.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("```vim");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Caption after literal fence");
  await expect(caption).toHaveText("```vimCaption after literal fence");
  await expect(caption.locator("br")).toHaveCount(1);
  await expect(figure.locator("img")).toHaveAttribute("src", src);
  await expect(editor.locator("pre")).toHaveCount(0);

  const first = editor.getByText("Ordinary line", { exact: true });
  await first.click();
  await page.keyboard.press("Home");
  await page.keyboard.type("/heading-2");
  await expect(suggestions.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(editor.locator("h2")).toHaveText("Ordinary line");

  await editor.evaluate((host) => {
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(
      host.querySelector("h2")!.firstChild!,
      0,
      host.querySelector("p:last-child")!.firstChild!,
      1,
    );
  });
  await page.keyboard.press("ControlOrMeta+/");
  await search.fill("heading-2");
  await expect(suggestions.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(figure.locator("img")).toHaveAttribute("src", src);

  await reopenSavedFixture(page);
  await expect(page.locator("article figure img")).toHaveAttribute("src", src);
  await expect(page.locator("article figure figcaption")).toHaveText(
    "```vimCaption after literal fence",
  );
  await expect(page.locator("article h2")).toHaveText("Ordinary line");
});
