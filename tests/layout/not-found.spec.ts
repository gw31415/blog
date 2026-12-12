import { expect, test, type Page } from "@playwright/test";

// Error pages (issue #8). Cases follow the numbered list in the design spec.
// Pure HTTP checks use the `request` fixture with an explicit Accept header so the
// result does not depend on what Playwright sends by default.
const BROWSER_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";
const html = { Accept: BROWSER_ACCEPT };
const missingPage = "/no-such-page";
const missingArticle = "/blog/no-such-article-for-the-error-page";
const STAMP = "あて所に尋ねあたりません";

/** Distinguishes the new error page from Qwik's built-in error box. */
async function expectErrorPage(page: Page, title: string) {
  await expect(page.locator("#journal #articles-title")).toHaveText(title);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page).toHaveTitle(`${title} - amas.dev`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  const crumb = page.locator("[data-site-header]");
  await expect(crumb).toContainText(title);
  await expect(crumb.getByRole("link", { name: "amas.dev" })).toHaveAttribute("href", "/");
  await expect(page.locator(".more").getByRole("link", { name: "記事一覧へ" })).toHaveAttribute(
    "href",
    "/",
  );
}

test.describe("unmatched URLs", () => {
  test("1: /no-such-page renders the 404 page", async ({ page, request }) => {
    const response = await request.get(missingPage, { headers: html, maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).toContain("text/html");

    const navigated = await page.goto(missingPage);
    expect(navigated?.status()).toBe(404);
    await expectErrorPage(page, "ページが見つかりません");
    await expect(page.locator("#journal")).toContainText(
      "お探しのページは見つかりませんでした。URLが変わったか、ページがなくなった可能性があります。",
    );
    const stamp = page.locator("p.postmark");
    await expect(stamp).toContainText(STAMP);
    await expect(stamp).toContainText("404");
    await expect(page.locator(".more").getByRole("link", { name: "もう一度読み込む" })).toHaveCount(
      0,
    );
    await expect(page.locator(".more")).not.toContainText("HTTP");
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
    test(`10: ${path} is a 404 (the error page is fine here)`, async ({ request }) => {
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
    await expectErrorPage(page, "記事が見つかりません");
    await expect(page.locator("#journal")).toContainText(
      "この記事は公開を終えたか、URLが変わった可能性があります。記事一覧から探してみてください。",
    );
    const stamp = page.locator("p.postmark");
    await expect(stamp).toContainText(STAMP);
    await expect(stamp).toContainText("404");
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
    await expectErrorPage(page, "記事が見つかりません");
    await expect(page.locator("p.postmark")).toContainText(STAMP);
  });

  test("7: the SPA loader data request returns a JSON envelope, not HTML", async ({ request }) => {
    // Client navigation fetches /<route>/q-loader-<id>.<manifest>.json. The id is not
    // needed for this check: the router answers loader paths itself, before any page.
    for (const accept of ["*/*", BROWSER_ACCEPT]) {
      const response = await request.get(`${missingArticle}/q-loader-nope.dev.json`, {
        headers: { Accept: accept },
      });
      expect(response.status()).toBe(404);
      expect(response.headers()["content-type"]).toContain("application/json");
      const body = await response.text();
      expect(body).not.toContain("<html");
      expect(() => JSON.parse(body)).not.toThrow();
    }
  });
});

test("6: endpoints keep their status and body type and never get the page", async ({ request }) => {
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
  for (const { method, path, status, headers } of cases) {
    const response = await request.fetch(path, {
      method,
      data: method === "POST" ? "{}" : undefined,
      headers: { Accept: "*/*", ...headers },
    });
    expect(response.status(), path).toBe(status);
    expect(response.headers()["content-type"], path).toContain("application/qwik-json");
    const body = await response.text();
    expect(body, path).not.toContain("postmark");
    expect(body, path).not.toContain("articles-title");
  }
});

test("8: /manage/images without access shows the 403 page with the Access message", async ({
  page,
  request,
}) => {
  // `pnpm dev` grants manager only with the blog_dev_manager cookie, so a fresh
  // context is anonymous and /manage/images throws 403 just as it does without an
  // Access session. No skip is needed under dev; this was verified on the base.
  const raw = await request.get("/manage/images", { headers: html });
  expect(raw.status()).toBe(403);
  const navigated = await page.goto("/manage/images");
  expect(navigated?.status()).toBe(403);
  await expectErrorPage(page, "このページは表示できません");
  await expect(page.locator("#journal")).toContainText("閲覧する権限がありません。");
  await expect(page.locator("#journal")).toContainText("Cloudflare Accessへのログインが必要です");
  await expect(page.locator(".more")).toContainText("HTTP 403");
  await expect(page.locator("p.postmark")).toHaveCount(0);
  await expect(page.locator(".more").getByRole("link", { name: "もう一度読み込む" })).toHaveCount(
    0,
  );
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
  await expectErrorPage(page, "ページが見つかりません");
  expect(await page.evaluate(() => Reflect.get(window, "__spaMarker"))).toBe(true);
  expect(documents).toEqual([]);
  await expect(page.locator("p.postmark")).toContainText(STAMP);
});

for (const [width, height, inset] of [
  [390, 844, 20],
  [1280, 800, 68],
] as const) {
  test(`12: layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(missingPage, { waitUntil: "networkidle" });
    await expectErrorPage(page, "ページが見つかりません");

    const m = await page.evaluate(() => {
      const [h1Box, journalBox, stampBox, footerBox] = [
        "#articles-title",
        "#journal",
        "p.postmark",
        ".page-footer",
      ].map((selector) => document.querySelector(selector)!.getBoundingClientRect().toJSON());
      const root = document.documentElement;
      // Resolve --red through a probe inside the theme scope (it is not defined on :root).
      const probe = document.createElement("span");
      probe.style.color = "var(--red)";
      document.querySelector("p.postmark")!.parentElement!.appendChild(probe);
      const red = getComputedStyle(probe).color;
      probe.remove();
      const stamp = document.querySelector("p.postmark")!;
      const style = getComputedStyle(stamp);
      const lead = document.querySelector("#journal > p, #journal p:not(.postmark)")!;
      // The h1 carries its inset as padding, so its text starts at the content edge.
      const h1Text =
        h1Box.left +
        parseFloat(getComputedStyle(document.querySelector("#articles-title")!).paddingLeft);
      return {
        h1Text,
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
        scrollHeight: root.scrollHeight,
        innerHeight: innerHeight,
        h1: h1Box,
        journal: journalBox,
        lead: lead.getBoundingClientRect().toJSON(),
        stamp: stampBox,
        footer: footerBox,
        links: [...document.querySelectorAll(".more a")].map(
          (a) => a.getBoundingClientRect().height,
        ),
        red,
        stampStyle: {
          color: style.color,
          borderTopWidth: style.borderTopWidth,
          borderTopColor: style.borderTopColor,
          opacity: Number(style.opacity),
          mixBlendMode: style.mixBlendMode,
          transform: style.transform,
          display: style.display,
          animationName: style.animationName,
        },
      };
    });

    // Nothing scrolls sideways, and a short page fills exactly one viewport.
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.scrollHeight).toBeLessThanOrEqual(m.innerHeight + 1);
    // The footer sits at the bottom of the desk.
    expect(m.footer.bottom).toBeGreaterThan(m.innerHeight - 40);
    expect(m.footer.bottom).toBeLessThanOrEqual(m.innerHeight + 1);
    expect(m.footer.top).toBeGreaterThan(m.stamp.bottom);

    // Lead and h1 share one inset (20px <= 600, 68px >= 601), defined once.
    expect(Math.abs(m.h1Text - m.journal.left - inset)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.lead.left - m.h1Text)).toBeLessThanOrEqual(1);
    // The stamp is left-aligned with them (rotation moves its box edge by a few px).
    expect(Math.abs(m.stamp.left - m.h1Text)).toBeLessThanOrEqual(8);
    expect(m.stamp.left).toBeGreaterThanOrEqual(0);
    expect(m.stamp.right).toBeLessThanOrEqual(m.clientWidth);

    // Stamp look: ink, not a UI badge.
    expect(m.stampStyle.color).toBe(m.red);
    expect(m.stampStyle.borderTopColor).toBe(m.red);
    expect(m.stampStyle.borderTopWidth).toBe("2px");
    expect(m.stampStyle.mixBlendMode).toBe("multiply");
    expect(m.stampStyle.opacity).toBeGreaterThanOrEqual(0.8);
    expect(m.stampStyle.opacity).toBeLessThan(1);
    expect(m.stampStyle.display).toBe("inline-block");
    expect(m.stampStyle.animationName).toBe("none");
    const [a, b] = m.stampStyle.transform
      .replace(/matrix\(|\)/g, "")
      .split(",")
      .map(Number);
    const degrees = (Math.atan2(b, a) * 180) / Math.PI;
    expect(degrees).toBeGreaterThan(-6);
    expect(degrees).toBeLessThan(-2);

    // Tap targets are at least 44px tall on a phone.
    if (width <= 600) for (const tall of m.links) expect(tall).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `.cache/not-found-${width}.png` });
  });
}
