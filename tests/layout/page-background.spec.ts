import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`body paper grain continues beyond a short body at ${width}px (page content hidden)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    // A short document exposes the same document canvas used past the page edges,
    // without relying on a native trackpad rubber-band gesture. This checks the body's own
    // CSS, not a real page: the 404 page fills the viewport (100svh), so it only supplies
    // the site stylesheet here. Its content is hidden and the body gets a block of known height.
    // <style>/<script> elements stay, because qstyle emits some rules inside the body.
    const response = await page.goto("/__background-canvas-check", { waitUntil: "networkidle" });
    expect(response?.status()).toBe(404);
    await page.evaluate(() => {
      for (const child of document.body.children) {
        if (child instanceof HTMLElement && !/^(STYLE|SCRIPT|LINK)$/.test(child.tagName)) {
          child.style.display = "none";
        }
      }
      const short = document.createElement("div");
      short.style.height = "120px";
      document.body.appendChild(short);
    });
    await expect(page.locator("body")).toHaveCSS("background-size", "14px 14px, 32px 32px");
    expect((await page.request.get("/assets/materials/fiber-paper-9142573283.avif")).ok()).toBe(
      true,
    );
    const body = (await page.locator("body").boundingBox())!;
    expect(body.height).toBeGreaterThan(28);
    expect(body.height).toBeLessThan(448);

    // 448px is a multiple of both the 14px dot grid and the 32px paper tile.
    // Matching tile phases must produce the same pixels inside/outside body.
    const inside = await page.screenshot({ clip: { x: 0, y: 0, width: 28, height: 28 } });
    const outside = await page.screenshot({ clip: { x: 0, y: 448, width: 28, height: 28 } });
    expect(outside.equals(inside)).toBe(true);
  });
}
