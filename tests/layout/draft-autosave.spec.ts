import { expect, test, type Page } from "@playwright/test";

// 自動保存は入力の約2秒後、送信どうしは約10秒空ける。保存を待つ確認はその間隔より長く待つ。
const SAVE_WAIT = { timeout: 25_000 };

/**
 * 本文を locator.fill で置き換え、エディターの内容まで確かめる。fill は編集領域全体をブラウザーの
 * 「すべて選択」と同じDOM範囲で選び、キー入力なしで文字を入れる（音声入力・絵文字の挿入と同じ経路）。
 * devでqstyleのCSSが404だった間、この操作で段落の内容DOM（span.ink）が消えて本文全体が空になり、
 * 空の本文が公開されていた。
 */
async function replaceBody(page: Page, text: string) {
  const body = page.locator("article .ProseMirror");
  await body.fill(text);
  await expect(body).toHaveText(text);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function publicationDialog(page: Page) {
  return page.getByRole("dialog", {
    name: /^(記事を公開しますか|変更を公開に反映しますか)$/,
  });
}

for (const width of [1280, 390]) {
  test(`autosaves drafts and only explicitly updates public content at ${width}px`, async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL! }]);
    const call = async (name: string, input: object) => {
      const response = await page.request.post(`${baseURL}/api/webmcp`, {
        headers: { Origin: baseURL! },
        data: { name, input },
      });
      const payload = await response.json();
      expect(payload.ok, JSON.stringify(payload)).toBe(true);
      return payload.data;
    };
    const created = await call("create_draft", { requestId: `autosave-${width}-${Date.now()}` });
    const id = created.id;
    const reader = await browser.newContext({ baseURL });
    const publicPage = await reader.newPage();
    try {
      await page.goto(`/blog/${id}?edit=1`);
      await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit", {
        timeout: 30_000,
      });
      const title = page.locator('[data-article-field="title"]');
      await expect(title).toHaveAttribute("contenteditable", "true");
      await title.fill(`live-${id}`);
      await replaceBody(page, "public body");
      await expect
        .poll(async () => (await call("get_post", { identifier: id })).title, SAVE_WAIT)
        .toBe(`live-${id}`);
      await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit");
      expect((await publicPage.goto(`/blog/${id}`))?.status()).toBe(404);
      await expect(page.locator(".article-topbar [data-save-status]")).toHaveText("下書き保存済み");
      const publish = page.locator(".article-topbar [data-publish-post]");
      const inlineStatus = page.locator(".publication-status-button");
      const dialog = publicationDialog(page);
      const cancel = dialog.getByRole("button", { name: "キャンセル", exact: true });
      const draftVersion = (await call("get_post", { identifier: id })).version;
      for (const trigger of [publish, inlineStatus]) {
        await trigger.click();
        await expect(dialog).toHaveAccessibleName("記事を公開しますか");
        await expect(cancel).toBeFocused();
        expect((await publicPage.reload())?.status()).toBe(404);
        if (trigger === inlineStatus) await page.keyboard.press("Escape");
        else await cancel.click();
        await expect(dialog).not.toBeVisible();
        await expect(trigger).toBeFocused();
        expect((await call("get_post", { identifier: id })).version).toBe(draftVersion);
        expect((await publicPage.reload())?.status()).toBe(404);
      }
      const dispatched = deferred();
      const respond = deferred();
      await page.route(`**/api/posts/${id}`, async (route) => {
        if (route.request().postDataJSON()?.intent === "publish") {
          dispatched.resolve();
          await respond.promise;
        }
        await route.continue();
      });
      try {
        await publish.click();
        await dialog.getByRole("button", { name: "公開する", exact: true }).click();
        await dispatched.promise;
        await expect(dialog.getByRole("status")).toHaveText("公開処理中");
        await page.keyboard.press("Escape");
        await expect(dialog).toBeVisible();
        await expect(cancel).toBeDisabled();
      } finally {
        respond.resolve();
      }
      await expect
        .poll(async () => (await call("get_post", { identifier: id })).status, SAVE_WAIT)
        .toBe("published");
      await expect(dialog).not.toBeVisible();
      await expect(page.locator(".article-header-edit")).toBeFocused();
      await publicPage.goto(`/blog/${id}`);
      await expect(publicPage.locator("h1")).toHaveText(`live-${id}`);
      await title.fill(`secret-${id}`);
      await replaceBody(page, "private working body");
      // 題名だけでなく本文も作業下書きに届いたことを確かめる（公開時に送る本文の元になる）。
      await expect
        .poll(async () => {
          const post = await call("get_post", { identifier: id });
          return [post.title, JSON.stringify(post.body).includes("private working body")];
        }, SAVE_WAIT)
        .toEqual([`secret-${id}`, true]);
      await expect(page.locator(".article-topbar [data-save-status]")).toHaveText("下書き保存済み");
      await publicPage.reload();
      await expect(publicPage.locator("h1")).toHaveText(`live-${id}`);
      await expect(publicPage.locator("article")).toContainText("public body");
      expect(await (await publicPage.request.get(`/blog/${id}.md`)).text()).not.toContain(
        "private working body",
      );
      const search = await publicPage.request.post("/api/webmcp", {
        headers: { Origin: baseURL! },
        data: { name: "search_posts", input: { query: `secret-${id}` } },
      });
      expect((await search.json()).data.items).toHaveLength(0);
      await page.locator(".article-header-edit").click();
      await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
      await expect(page).toHaveURL(new RegExp(`/blog/${id}$`));
      await page.reload();
      await expect(page.locator(".article-header-edit")).toHaveText("編集");
      await expect(page.locator("h1")).toHaveText(`secret-${id}`);
      // 閲覧状態からも、確認するまでは作業下書きを公開しない。
      await expect(page.locator("article")).toContainText("private working body");
      await expect(publish).toHaveText("反映…");
      await publicPage.reload();
      await expect(publicPage.locator("h1")).toHaveText(`live-${id}`);
      await publish.click();
      await expect(dialog).toHaveAccessibleName("変更を公開に反映しますか");
      await cancel.click();
      await expect(dialog).not.toBeVisible();
      await publicPage.reload();
      await expect(publicPage.locator("h1")).toHaveText(`live-${id}`);
      await publish.click();
      await dialog.getByRole("button", { name: "公開に反映する", exact: true }).click();
      await expect(page.locator(".editor-error")).toHaveCount(0);
      await expect
        .poll(async () => (await call("get_post", { identifier: id })).has_draft, SAVE_WAIT)
        .toBe(0);
      await expect(page.locator(".article-topbar [data-publish-post]")).toHaveCount(0);
      await expect(page.locator(".article-header-edit")).toBeEnabled();
      await publicPage.reload();
      await expect(publicPage.locator("h1")).toHaveText(`secret-${id}`);
      await expect(publicPage.locator("article")).toContainText("private working body");
      // Repeated edit/done cycles retain layout and do not create a dirty revision.
      const before = await page.locator("article").boundingBox();
      // ボタンは表示中の文言どおりに動く。描き替わるのを待ってから押す。
      const toggle = page.locator(".article-header-edit");
      for (let i = 0; i < 2; i++) {
        await expect(toggle).toHaveText("編集");
        await toggle.click();
        await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit");
        await expect(toggle).toHaveText("完了");
        await toggle.click();
        await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
      }
      const after = await page.locator("article").boundingBox();
      expect(Math.abs(before!.y - after!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(before!.height - after!.height)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `.cache/autosave-${width}.png`, fullPage: true });
    } finally {
      await reader.close();
      const post = await call("get_post", { identifier: id });
      await call("delete_post", { identifier: id, expectedVersion: post.version });
    }
  });
}

test("keeps failed saves in place and retries; stale tab cannot overwrite", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120000);
  await context.addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL! }]);
  const call = async (name: string, input: object) =>
    (
      await (
        await page.request.post(`${baseURL}/api/webmcp`, {
          headers: { Origin: baseURL! },
          data: { name, input },
        })
      ).json()
    ).data;
  const { id } = await call("create_draft", { requestId: `error-${Date.now()}` });
  try {
    await page.goto(`/blog/${id}?edit=1`);
    await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit");
    await page.route(`**/api/posts/${id}`, (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "test offline" }),
      }),
    );
    await expect(page.locator('[data-article-field="title"]')).toHaveAttribute(
      "contenteditable",
      "true",
    );
    await page.locator('[data-article-field="title"]').fill("retained offline");
    await expect(page.locator(".editor-error")).toContainText("test offline", SAVE_WAIT);
    await expect(page.locator('[data-article-field="title"]')).toHaveText("retained offline");
    await page.unroute(`**/api/posts/${id}`);
    await page.locator(".article-topbar").getByRole("button", { name: "再試行" }).click();
    await expect
      .poll(async () => (await call("get_post", { identifier: id })).title, SAVE_WAIT)
      .toBe("retained offline");
    const other = await context.newPage();
    await other.goto(`/blog/${id}?edit=1`);
    await expect(other.locator("article")).toHaveAttribute("data-editor-mode", "edit");
    await expect(other.locator('[data-article-field="title"]')).toHaveAttribute(
      "contenteditable",
      "true",
    );
    await other.locator('[data-article-field="title"]').fill("other tab winner");
    await expect
      .poll(async () => (await call("get_post", { identifier: id })).title, SAVE_WAIT)
      .toBe("other tab winner");
    await page.locator('[data-article-field="title"]').fill("stale retained input");
    await expect(page.locator(".editor-error")).toContainText("CONFLICT", SAVE_WAIT);
    expect((await call("get_post", { identifier: id })).title).toBe("other tab winner");
    await expect(page.locator('[data-article-field="title"]')).toHaveText("stale retained input");
    await other.close();
  } finally {
    const post = await call("get_post", { identifier: id });
    await call("delete_post", { identifier: id, expectedVersion: post.version });
  }
});

test("captures metadata immediately before publish and Done while input handlers resume", async ({
  page,
  browser,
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
  const { id } = await call("create_draft", { requestId: `immediate-${Date.now()}` });
  const reader = await browser.newContext({ baseURL });
  const publicTitle = async () =>
    (
      await (
        await reader.request.post("/api/webmcp", {
          headers: { Origin: baseURL! },
          data: { name: "get_post", input: { identifier: id } },
        })
      ).json()
    ).data?.title;
  try {
    await page.goto(`/blog/${id}?edit=1`);
    const title = page.locator('[data-article-field="title"]');
    await expect(title).toHaveAttribute("contenteditable", "true");
    await title.fill("immediate publication");
    await page.locator(".article-topbar [data-publish-post]").click();
    await publicationDialog(page).getByRole("button", { name: "公開する", exact: true }).click();
    await expect
      .poll(async () => (await call("get_post", { identifier: id })).status, SAVE_WAIT)
      .toBe("published");
    expect((await call("get_post", { identifier: id })).title).toBe("immediate publication");
    await expect.poll(publicTitle).toBe("immediate publication");
    await expect(page.locator(".article-header-edit")).toBeEnabled();
    await title.fill("immediate draft");
    await page.locator(".article-header-edit").click();
    await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
    expect((await call("get_post", { identifier: id })).title).toBe("immediate draft");
    expect(await publicTitle()).toBe("immediate publication");
    await expect(page).toHaveURL(new RegExp(`/blog/${id}$`));
    await page.reload();
    await expect(title).toHaveText("immediate draft");
  } finally {
    await reader.close();
    const post = await call("get_post", { identifier: id });
    await call("delete_post", { identifier: id, expectedVersion: post.version });
  }
});

test("a local copy left by failed saves is chosen before editing, with a warning when the server moved on", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90000);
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
  const { id } = await call("create_draft", { requestId: `backup-${Date.now()}` });
  try {
    await page.route(`**/api/posts/${id}`, (route) => route.abort());
    await page.goto(`/blog/${id}?edit=1`);
    const body = page.locator("article .ProseMirror");
    await expect(body).toHaveAttribute("contenteditable", "true");
    await body.click();
    await page.keyboard.type("only on this device");
    await expect(page.locator(".editor-error")).toBeVisible(SAVE_WAIT);
    // 通知は閉じられ、状態は見出しに残る。
    await page.locator(".editor-error").getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator(".editor-error")).toHaveCount(0);
    await expect(page.locator(".article-topbar [data-save-status]")).toHaveText("保存失敗");
    // 写しを残したまま、別の場所で記事が更新される。
    const post = await call("get_post", { identifier: id });
    const other = await page.request.post(`${baseURL}/api/posts/${id}`, {
      headers: { Origin: baseURL! },
      data: {
        formatVersion: 2,
        bodyFormat: "tiptap-json",
        contentSchemaVersion: 1,
        title: "other device",
        subtitle: "",
        description: "",
        tags: [],
        publishedAt: "",
        alias: "",
        body: { type: "doc", content: [{ type: "paragraph" }] },
        intent: "save",
        expectedVersion: post.version,
        saveId: `other-${Date.now()}`,
        recoverSaveIds: [],
        renderArtifacts: [],
      },
    });
    expect(other.ok(), await other.text()).toBe(true);
    await page.unroute(`**/api/posts/${id}`);
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto(`/blog/${id}`);
    await page.locator(".article-header-edit").click();
    const dialog = page.locator(
      "dialog#restore-backup, dialog[aria-labelledby='restore-backup-title']",
    );
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("別の場所で更新");
    // 選ぶまでは編集を始めない。
    await expect(page.locator("article")).not.toHaveAttribute("data-editor-mode", "edit");
    await dialog.getByRole("button", { name: "復元" }).click();
    await expect(body).toContainText("only on this device");
    await expect
      .poll(
        async () => JSON.stringify((await call("get_post", { identifier: id })).body),
        SAVE_WAIT,
      )
      .toContain("only on this device");
    // 保存に成功したら写しは消え、次に開いても選択は出ない。
    await page.locator(".article-header-edit").click();
    await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "view");
    await page.reload();
    await page.locator(".article-header-edit").click();
    await expect(page.locator("article")).toHaveAttribute("data-editor-mode", "edit");
    await expect(dialog).toBeHidden();
  } finally {
    const post = await call("get_post", { identifier: id });
    await call("delete_post", { identifier: id, expectedVersion: post.version });
  }
});

for (const changed of [true, false]) {
  test(`publication after a pending autosave with ${changed ? "changed visibility" : "identical content"}`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname));
    await page.context().addCookies([{ name: "blog_dev_manager", value: "1", url: baseURL! }]);
    const call = async (name: string, input: object) => {
      const response = await page.request.post("/api/webmcp", {
        headers: { Origin: baseURL! },
        data: { name, input },
      });
      const payload = await response.json();
      expect(payload.ok, JSON.stringify(payload)).toBe(true);
      return payload.data;
    };
    const { id } = await call("create_draft", { requestId: `intent-race-${Date.now()}` });
    const pending = deferred();
    const release = deferred();
    const intents: string[] = [];
    try {
      await page.goto(`/blog/${id}?edit=1`);
      await page.route(`**/api/posts/${id}`, async (route) => {
        const intent = route.request().postDataJSON()?.intent;
        intents.push(intent);
        if (intent !== "save") {
          if (changed) await route.abort();
          else await route.continue();
          return;
        }
        const response = await route.fetch();
        const saved = await response.json();
        pending.resolve();
        await release.promise;
        await route.fulfill({
          response,
          json: changed ? { ...saved, status: "published" } : saved,
        });
      });
      const title = page.locator('[data-article-field="title"]');
      await expect(title).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
      await title.fill("local pending draft");
      await pending.promise;
      await page.locator(".article-topbar [data-publish-post]").click();
      const dialog = publicationDialog(page);
      await dialog.getByRole("button", { name: "公開する", exact: true }).click();
      await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeDisabled();
      release.resolve();
      if (changed) {
        await expect(dialog.getByRole("alert")).toContainText("公開状態が変わりました");
        expect(intents).toEqual(["save"]);
        expect((await call("get_post", { identifier: id })).status).toBe("draft");
      } else {
        await expect(dialog).toBeHidden();
        expect(intents).toEqual(["save", "publish"]);
        expect((await call("get_post", { identifier: id })).status).toBe("published");
      }
    } finally {
      release.resolve();
      const post = await call("get_post", { identifier: id });
      await call("delete_post", { identifier: id, expectedVersion: post.version });
    }
  });
}
