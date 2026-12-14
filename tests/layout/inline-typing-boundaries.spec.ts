import { expect, test } from "@playwright/test";

test("inline delimiters work after Japanese text while retaining ASCII boundaries", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto("/");
  await page.getByRole("button", { name: "新規記事" }).click();
  const editor = page.locator("article .ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  const reset = async () => {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
  };
  for (const [delimiter, tag] of [
    ["**", "strong"],
    ["*", "b"],
    ["_", "i"],
    ["__", "u"],
    ["==", "mark"],
    ["~~", "s"],
  ]) {
    // Exercise boundary categories once, and every delimiter with Japanese and ASCII text.
    for (const prefix of delimiter === "**" ? ["日本語", "𠮷", "😀", "", " "] : ["日本語"]) {
      await reset();
      await page.keyboard.type(prefix + delimiter + "文字" + delimiter);
      await expect(editor.locator(tag)).toHaveText("文字");
      await expect(editor).toHaveText(prefix + "文字");
    }
    for (const prefix of delimiter === "**" ? ["a", ")", "\\"] : ["a"]) {
      await reset();
      const source = prefix + delimiter + "文字" + delimiter;
      await page.keyboard.type(source);
      await expect(editor.locator(tag)).toHaveCount(0);
      await expect(editor).toHaveText(source);
    }
  }
  for (const [delimiter, tag] of [
    ["**", "strong"],
    ["__", "u"],
  ]) {
    await reset();
    await page.keyboard.type("日本語" + delimiter + "文字" + delimiter[0]);
    await expect(editor.locator("strong,b,i,u")).toHaveCount(0);
    await page.keyboard.type(delimiter[1]);
    await expect(editor.locator(tag)).toHaveText("文字");
    await page.keyboard.press("Backspace");
    await expect(editor).toHaveText("日本語" + delimiter + "文字" + delimiter);
  }
});

test("text inserted over a browser select-all replaces the selection even without ink CSS", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60000);
  await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL! }]);
  const call = async (name: string, input: object) =>
    (
      await (
        await page.request.post(`${baseURL}/api/webmcp`, {
          headers: { Origin: baseURL! },
          data: { name, input },
        })
      ).json()
    ).data;
  const { id } = await call("create_draft", { requestId: `select-all-${Date.now()}` });
  try {
    await page.goto(`/blog/${id}?edit=1`);
    const editor = page.locator("article .ProseMirror");
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await editor.click();
    await page.keyboard.type("one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    // 墨のCSSが無いと、ブラウザーは段落の内容DOM（span.ink）を消してその外に文字を置く。
    await page.addStyleTag({ content: ".ink { all: unset !important; }" });
    for (const [label, select] of [
      [
        "document",
        () => {
          document.execCommand("selectAll");
        },
      ],
      [
        "paragraph",
        () => {
          const range = document.createRange();
          range.selectNodeContents(document.querySelector("article .ProseMirror p .ink")!);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        },
      ],
    ] as const) {
      await page.evaluate(select);
      // キー操作を伴わない入力（音声入力・絵文字・locator.fill と同じ経路）。
      await page.keyboard.insertText(`replaced ${label}`);
      await expect(editor).toContainText(`replaced ${label}`);
    }
    await expect(editor).toHaveText(/^replaced paragraph/);
  } finally {
    const post = await call("get_post", { identifier: id });
    await call("delete_post", { identifier: id, expectedVersion: post.version });
  }
});
