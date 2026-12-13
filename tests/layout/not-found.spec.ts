import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Error pages (issue #8). Cases follow the numbered list in the design spec.
// Pure HTTP checks use the `request` fixture with an explicit Accept header so the
// result does not depend on what Playwright sends by default.
const BROWSER_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";
const html = { Accept: BROWSER_ACCEPT };
const missingPage = "/no-such-page";
const missingArticle = "/blog/no-such-article-for-the-error-page";
const STAMP = "あて所に尋ねあたりません";

/** Distinguishes the new error page from Qwik's built-in error box. */
async function expectErrorPage(page: Page, title: string, description?: string) {
  await expect(page.locator("#journal h1")).toHaveText(title);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page).toHaveTitle(`${title} - amas.dev`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  if (description) {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", description);
    await expect(page.locator("#journal .lead")).toHaveText(description);
  }
  const crumb = page.locator("[data-site-header]");
  await expect(crumb).toContainText(title);
  await expect(crumb.getByRole("link", { name: "amas.dev" })).toHaveAttribute("href", "/");
  await expect(
    page.locator("#journal .actions").getByRole("link", { name: "記事一覧へ" }),
  ).toHaveAttribute("href", "/");
  // The error page answers for whatever URL failed: no canonical link, no social card.
  await expect(page.locator('link[rel="canonical"], meta[property^="og:"]')).toHaveCount(0);
  // One way on: the admin entrance is not advertised to readers.
  await expect(page.locator("#journal .actions a")).toHaveCount(1);
  await expect(page.locator('a[href="/auth/login"]')).toHaveCount(0);
  // Neither the home page's column ids nor its list status block are reused here.
  await expect(page.locator("#articles, #articles-title, .more")).toHaveCount(0);
}

const NOT_FOUND_LEAD = "URLが間違っているか、ページが移動・削除された可能性があります。";
const ARTICLE_LEAD =
  "URLが間違っているか、記事のURLが変わった、または記事が削除・非公開になった可能性があります。";

/** The stamp is decoration: the heading and the status line already say it. */
async function expectStamp(page: Page, present: boolean) {
  const stamp = page.locator("#journal .postmark");
  if (!present) return expect(stamp).toHaveCount(0);
  await expect(stamp).toHaveText(STAMP);
  await expect(stamp).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("#journal .status")).toHaveText("HTTP 404");
}

test.describe("unmatched URLs", () => {
  test("1: /no-such-page renders the 404 page", async ({ page, request }) => {
    const response = await request.get(missingPage, { headers: html, maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).toContain("text/html");

    const navigated = await page.goto(missingPage);
    expect(navigated?.status()).toBe(404);
    await expectErrorPage(page, "ページが見つかりません", NOT_FOUND_LEAD);
    await expectStamp(page, true);
    await expect(page.locator("#journal .postmark")).not.toContainText("404");
  });

  test("the narrow error page puts recovery before the postal annotation", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto(missingPage);

    const recovery = page.getByRole("link", { name: "記事一覧へ" });
    const stamp = page.locator("#journal .postmark");
    const recoveryBox = await recovery.boundingBox();
    const stampBox = await stamp.boundingBox();
    expect(recoveryBox).not.toBeNull();
    expect(stampBox).not.toBeNull();
    if (!recoveryBox || !stampBox) return;
    expect(recoveryBox.height).toBeGreaterThanOrEqual(44);
    expect(recoveryBox.y + recoveryBox.height).toBeLessThanOrEqual(stampBox.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });

  test("2: a trailing slash is a 404, not a redirect", async ({ page, request }) => {
    const response = await request.get(`${missingPage}/`, { headers: html, maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["location"]).toBeUndefined();
    const navigated = await page.goto(`${missingPage}/`);
    expect(navigated?.status()).toBe(404);
    expect(new URL(page.url()).pathname).toBe(`${missingPage}/`);
    await expectErrorPage(page, "ページが見つかりません");
  });

  test("9: HEAD on an unmatched URL is a 404", async ({ request }) => {
    const response = await request.head(missingPage, { headers: html });
    expect(response.status()).toBe(404);
  });

  for (const path of ["/api/nope", "/build/missing.js", "/assets/missing.png"]) {
    test(`10: ${path} is a 404 (only the status is asserted: the body is not specified)`, async ({
      request,
    }) => {
      for (const accept of [BROWSER_ACCEPT, "*/*"]) {
        const response = await request.get(path, { headers: { Accept: accept } });
        expect(response.status()).toBe(404);
      }
    });
  }
});

test.describe("missing articles", () => {
  test("3: a browser GET of /blog/<missing> renders the article-not-found page", async ({
    page,
    request,
  }) => {
    const raw = await request.get(missingArticle, { headers: html });
    expect(raw.status()).toBe(404);
    expect(raw.headers()["cache-control"]).toBe("no-store");

    const navigated = await page.goto(missingArticle);
    expect(navigated?.status()).toBe(404);
    expect(navigated?.headers()["cache-control"]).toBe("no-store");
    await expectErrorPage(page, "記事が見つかりません", ARTICLE_LEAD);
    await expectStamp(page, true);
  });

  test("4: Accept */* keeps the qwik-json 404 that the editor tests rely on", async ({
    request,
  }) => {
    const response = await request.get(missingArticle, { headers: { Accept: "*/*" } });
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).toContain("application/qwik-json");
    const body = await response.text();
    expect(body).toContain("記事が見つかりません。");
    expect(body).not.toContain("<html");
  });

  test("5: /blog/<missing>.md is non-HTML for markdown/any Accept, the page for browsers", async ({
    page,
    request,
  }) => {
    for (const accept of ["text/markdown", "*/*"]) {
      const response = await request.get(`${missingArticle}.md`, { headers: { Accept: accept } });
      expect(response.status()).toBe(404);
      expect(response.headers()["content-type"]).not.toContain("text/html");
      expect(await response.text()).not.toContain("<html");
    }
    const navigated = await page.goto(`${missingArticle}.md`);
    expect(navigated?.status()).toBe(404);
    await expectErrorPage(page, "記事が見つかりません", ARTICLE_LEAD);
    await expectStamp(page, true);
  });

  test("7: client navigation to a missing article ends on the error page", async ({
    page,
    request,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    // The router fetches the route's loader data for a client navigation. Capture that
    // request (its file name differs between dev and a production build) instead of
    // guessing it.
    const loaderUrls: string[] = [];
    const documents: { url: string; status: number }[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (/^\/blog\/[^/]+\/q-loader-[^/]+\.json$/.test(url.pathname))
        loaderUrls.push(response.url());
      if (response.request().resourceType() === "document")
        documents.push({ url: url.pathname, status: response.status() });
    });
    // Make a header Link point at the missing article: the router treats the click as a
    // client navigation, and loads the article route's data.
    await page
      .locator(".site-link")
      .first()
      .evaluate((link, path) => link.setAttribute("href", path), missingArticle);
    await page.locator(`.site-link[href="${missingArticle}"]`).first().click();
    // Without the fallback the URL changes but the home page stays, with an uncaught error.
    await expect(page.locator("#journal h1")).toHaveText("記事が見つかりません");
    expect(new URL(page.url()).pathname).toBe(missingArticle);
    await expectErrorPage(page, "記事が見つかりません", ARTICLE_LEAD);
    await expectStamp(page, true);
    expect(documents).toContainEqual({ url: missingArticle, status: 404 });

    // The data endpoint itself: a browser-style Accept would get the page (see 3); the
    // router's own request carries no HTML Accept and gets the error inside a JSON envelope.
    expect(loaderUrls.length).toBeGreaterThan(0);
    const envelope = await request.get(loaderUrls[0], {
      headers: { Accept: "*/*" },
    });
    const body = await envelope.text();
    expect(envelope.headers()["content-type"]).toContain("application/json");
    expect(body).not.toContain("<html");
    expect(body).toContain("記事が見つかりません。");
  });

  test("7b: client navigation to a missing page and Back keep working", async ({ page }) => {
    await page.goto(missingPage, { waitUntil: "networkidle" });
    await page.evaluate(() => Reflect.set(window, "__spaMarker", true));
    await page.locator("[data-site-header]").getByRole("link", { name: "amas.dev" }).click();
    await expect(page.locator("#journal h1")).toHaveText("最近の記事");
    await page.goBack();
    await expectErrorPage(page, "ページが見つかりません", NOT_FOUND_LEAD);
    await expectStamp(page, true);
    expect(await page.evaluate(() => Reflect.get(window, "__spaMarker"))).toBe(true);
  });
});

test("14: an unsupported Markdown type is a 400 page that shows the allow-listed message", async ({
  page,
  request,
}) => {
  const path = `${missingArticle}.md?type=zzz`;
  const raw = await request.get(path, { headers: html });
  expect(raw.status()).toBe(400);
  const navigated = await page.goto(path);
  expect(navigated?.status()).toBe(400);
  await expect(page.locator("#journal h1")).toHaveText("リクエストを処理できません");
  await expect(page).toHaveTitle("リクエストを処理できません - amas.dev");
  await expect(page.locator("#journal .lead")).toHaveText(
    "URLの指定に誤りがある可能性があります。",
  );
  await expect(page.locator("#journal .detail")).toHaveText("未対応のMarkdown形式です。");
  await expect(page.locator("#journal .status")).toHaveText("HTTP 400");
  await expectStamp(page, false);
});

/** `pnpm dev` serves /@vite/client; a production build or preview does not. */
async function isDevServer(request: APIRequestContext) {
  return (await request.get("/@vite/client")).ok();
}

// 7c and 13 exercise the production build: the router prefetches and caches there, and a
// failed client navigation leaves a blank page rather than the old one (dev differs).
async function clickDeadLink(page: Page, path: string) {
  await page
    .locator(".site-link")
    .first()
    .evaluate((link, target) => link.setAttribute("href", target), path);
  await page.locator(`.site-link[href="${path}"]`).first().click();
}

test("7c: the same dead link, again and again, with Back and Forward between", async ({
  page,
  request,
}) => {
  test.skip(await isDevServer(request), "needs a production build: dev does not blank the page");
  await page.goto("/", { waitUntil: "networkidle" });
  for (const [path, title] of [
    [missingArticle, "記事が見つかりません"],
    [missingArticle, "記事が見つかりません"],
    ["/manage/images", "このページは表示できません"],
    ["/manage/images", "このページは表示できません"],
  ] as const) {
    await clickDeadLink(page, path);
    await expect(page.locator("#journal h1")).toHaveText(title);
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.locator("body")).not.toHaveText("");
    await page.goBack();
    await expect(page.locator("#journal h1")).toHaveText("最近の記事");
    await page.waitForLoadState("networkidle");
  }
  // Forward lands on the last dead URL and renders its page, not a blank one.
  await page.goForward();
  await expect(page.locator("#journal h1")).toHaveText("このページは表示できません");
});

test("7d: an error after a finished client navigation is not turned into a reload", async ({
  page,
}) => {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.evaluate(() => Reflect.set(window, "__spaMarker", true));
  // A client navigation that works: the fallback has seen pushState, and must forget it
  // once the router has rendered.
  await clickDeadLink(page, missingPage);
  await expect(page.locator("#journal h1")).toHaveText("ページが見つかりません");
  await page.waitForLoadState("networkidle");
  // The fallback keeps its window open briefly after the router reports done (an error from
  // the navigation itself arrives in that tick): wait it out.
  await page.waitForTimeout(2500);
  // What a failed action or server$ call looks like: a ServerError-shaped rejection.
  await page.evaluate(() => {
    void Promise.reject(Object.assign(new Error("forbidden"), { status: 403, data: {} }));
  });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => Reflect.get(window, "__spaMarker"))).toBe(true);
  expect(new URL(page.url()).pathname).toBe(missingPage);
});

test("7e: Back over a hash-only change does not open the reload window", async ({ page }) => {
  await page.goto(missingPage, { waitUntil: "networkidle" });
  await page.evaluate(() => Reflect.set(window, "__spaMarker", true));
  await page.evaluate(() => {
    location.hash = "#journal";
  });
  await page.goBack();
  await page.evaluate(() => {
    void Promise.reject(Object.assign(new Error("forbidden"), { status: 403, data: {} }));
  });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => Reflect.get(window, "__spaMarker"))).toBe(true);
});

test("6: endpoints keep their status and never get the page", async ({ request }) => {
  const cases: { method: "GET" | "POST"; path: string; status: number; headers?: object }[] = [
    { method: "GET", path: "/images/variants/bad-id", status: 404 },
    { method: "GET", path: "/media/variants/bad-id", status: 404 },
    { method: "GET", path: "/api/images/originals/bad-id", status: 403 },
    { method: "GET", path: "/mcp", status: 405 },
    {
      method: "POST",
      path: "/api/webmcp",
      status: 403,
      headers: { Origin: "https://wrong-origin.example" },
    },
  ];
  for (const accept of ["*/*", BROWSER_ACCEPT]) {
    for (const { method, path, status, headers } of cases) {
      const response = await request.fetch(path, {
        method,
        data: method === "POST" ? "{}" : undefined,
        headers: { Accept: accept, ...headers },
      });
      const label = `${method} ${path} (${accept})`;
      expect(response.status(), label).toBe(status);
      if (accept === "*/*")
        expect(response.headers()["content-type"], label).toContain("application/qwik-json");
      const body = await response.text();
      expect(body, label).not.toContain("error-title");
      expect(body, label).not.toContain("postmark");
      expect(body, label).not.toContain("journal");
    }
  }
});

test("8: /manage/images without access shows the 403 page without the Access wording", async ({
  page,
  request,
}) => {
  // `pnpm dev` grants manager only with the blog_dev_manager cookie, so a fresh
  // context is anonymous and /manage/images throws 403 just as it does without an
  // Access session.
  const raw = await request.get("/manage/images", { headers: html });
  expect(raw.status()).toBe(403);
  const navigated = await page.goto("/manage/images");
  expect(navigated?.status()).toBe(403);
  await expectErrorPage(page, "このページは表示できません", "このページは管理者だけが見られます。");
  // The Access wording written for API clients is not printed to readers.
  await expect(page.locator("#journal .detail")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Cloudflare");
  await expect(page.locator("#journal .status")).toHaveText("HTTP 403");
  await expectStamp(page, false);
});

test("13: /404 and /404.html are not served as pages with status 200", async ({ request }) => {
  test.skip(
    await isDevServer(request),
    "needs a production build: dev has no static 404.html to leak",
  );
  for (const path of ["/404", "/404.html"]) {
    const response = await request.get(path, { headers: html, maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
    // Not the asset binding's empty 404: the page itself.
    expect(await response.text(), path).toContain("ページが見つかりません");
  }
});

test("11: client navigation to an unmatched URL renders the page with the right title", async ({
  page,
}) => {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.evaluate(() => Reflect.set(window, "__spaMarker", true));
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });
  // Point the header's Link at an unmatched URL and click it: the router handles that
  // as a client navigation (no document load). Plain history.pushState + popstate does
  // not make the router navigate, and a hand-made <a> would be a full page load.
  await page
    .locator(".site-link")
    .first()
    .evaluate((link, path) => {
      link.setAttribute("href", path);
    }, missingPage);
  await page.locator(`.site-link[href="${missingPage}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`${missingPage}$`));
  await expectErrorPage(page, "ページが見つかりません", NOT_FOUND_LEAD);
  expect(await page.evaluate(() => Reflect.get(window, "__spaMarker"))).toBe(true);
  expect(documents).toEqual([]);
  await expectStamp(page, true);
});

test("keyboard: skip link, then the way on, with a visible focus ring", async ({ page }) => {
  await page.goto(missingPage, { waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "本文へ移動" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("journal");
  await page.keyboard.press("Tab");
  const back = page.locator("#journal .actions").getByRole("link", { name: "記事一覧へ" });
  await expect(back).toBeFocused();
  const ring = await back.evaluate((link) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--red)";
    link.parentElement!.appendChild(probe);
    const red = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(link);
    return {
      red,
      style: style.outlineStyle,
      width: style.outlineWidth,
      color: style.outlineColor,
      offset: style.outlineOffset,
    };
  });
  expect(ring).toMatchObject({ style: "solid", width: "2px", offset: "4px" });
  expect(ring.color).toBe(ring.red);
});

for (const [width, height, inset] of [
  [390, 844, 20],
  [1280, 800, 68],
] as const) {
  test(`12: layout at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.goto(missingPage, { waitUntil: "networkidle" });
    await expectErrorPage(page, "ページが見つかりません", NOT_FOUND_LEAD);

    const m = await page.evaluate(() => {
      const root = document.documentElement;
      const boxes = [
        "#journal",
        "#journal .lead",
        "#journal .postmark",
        "#journal .status",
        ".page-footer",
      ].map((selector) => document.querySelector(selector)!.getBoundingClientRect().toJSON());
      // --red and --link are scoped to the theme, not :root: resolve them inside it.
      const probe = document.createElement("span");
      document.querySelector("#journal .actions")!.appendChild(probe);
      const resolve = (token: string) => {
        probe.style.color = `var(${token})`;
        return getComputedStyle(probe).color;
      };
      const link = resolve("--link");
      probe.remove();
      const stamp = getComputedStyle(document.querySelector("#journal .postmark")!);
      const action = getComputedStyle(document.querySelector("#journal .actions a")!);
      const status = getComputedStyle(document.querySelector("#journal .status")!);
      const lead = getComputedStyle(document.querySelector("#journal .lead")!);
      const h1 = document.querySelector("#journal h1")!;
      return {
        // The h1 carries its inset as padding, so its text starts at the content edge.
        h1Text: h1.getBoundingClientRect().left + parseFloat(getComputedStyle(h1).paddingLeft),
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
        scrollHeight: root.scrollHeight,
        innerHeight,
        journal: boxes[0],
        lead: boxes[1],
        stamp: boxes[2],
        status: boxes[3],
        footer: boxes[4],
        actions: [...document.querySelectorAll("#journal .actions a")].map((a) =>
          a.getBoundingClientRect().toJSON(),
        ),
        link,
        action: { color: action.color, fontSize: action.fontSize, textAlign: action.textAlign },
        leadStyle: { fontSize: lead.fontSize, textWrap: lead.textWrap },
        statusSize: status.fontSize,
        stampStyle: {
          radius: stamp.borderTopLeftRadius,
          opacity: stamp.opacity,
          transform: stamp.transform,
          blend: stamp.mixBlendMode,
          animationName: stamp.animationName,
          transitionDuration: stamp.transitionDuration,
        },
      };
    });

    // Nothing scrolls sideways, and a short page fills exactly one viewport.
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.scrollHeight).toBeLessThanOrEqual(m.innerHeight + 1);
    // The footer sits at the bottom of the desk, below the way on.
    expect(m.footer.bottom).toBeGreaterThan(m.innerHeight - 40);
    expect(m.footer.bottom).toBeLessThanOrEqual(m.innerHeight + 1);
    expect(m.footer.top).toBeGreaterThan(m.actions[m.actions.length - 1].bottom);

    // Lead, status and links share the h1's inset (20px <= 600, 68px >= 601), defined once.
    expect(Math.abs(m.h1Text - m.journal.left - inset)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.lead.left - m.h1Text)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.status.left - m.h1Text)).toBeLessThanOrEqual(1);
    for (const action of m.actions) expect(Math.abs(action.left - m.h1Text)).toBeLessThanOrEqual(1);
    // The stamp is left-aligned with them (rotation moves its box edge by a few px).
    expect(Math.abs(m.stamp.left - m.h1Text)).toBeLessThanOrEqual(8);
    expect(m.stamp.left).toBeGreaterThanOrEqual(0);
    expect(m.stamp.right).toBeLessThanOrEqual(m.clientWidth);
    // Order: lead, stamp, status line, then the links.
    expect(m.stamp.top).toBeGreaterThan(m.lead.bottom - 1);
    expect(m.status.top).toBeGreaterThan(m.stamp.bottom - 8);
    expect(m.actions[0].top).toBeGreaterThan(m.status.bottom - 1);

    // The way on is the site's link colour at body size, left-aligned.
    expect(m.action.color).toBe(m.link);
    expect(m.action.fontSize).toBe(m.leadStyle.fontSize);
    expect(m.leadStyle.textWrap).toBe("pretty");

    // Stamp: square corners, full-strength ink, about -4deg, no blend, no motion.
    expect(m.stampStyle.radius).toBe("0px");
    expect(m.stampStyle.opacity).toBe("1");
    expect(m.stampStyle.blend).toBe("normal");
    expect(m.stampStyle.animationName).toBe("none");
    expect(m.stampStyle.transitionDuration).toBe("0s");
    const [a, b] = m.stampStyle.transform
      .replace(/matrix\(|\)/g, "")
      .split(",")
      .map(Number);
    const degrees = (Math.atan2(b, a) * 180) / Math.PI;
    expect(degrees).toBeGreaterThan(-5);
    expect(degrees).toBeLessThan(-3);

    // Tap targets are at least 44px tall on a phone.
    if (width <= 600)
      for (const action of m.actions) expect(action.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: testInfo.outputPath(`not-found-${width}.png`) });
  });
}
