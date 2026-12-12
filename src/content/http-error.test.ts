import { describe, expect, it } from "vite-plus/test";
import { errorPageCopy, firstSentence } from "./http-error";

describe("errorPageCopy", () => {
  it("stamps an unmatched URL", () => {
    const copy = errorPageCopy("not-found", 404);
    expect(copy).toMatchObject({ title: "ページが見つかりません", stamp: true, reload: false });
    expect(copy.statusLine).toBeUndefined();
  });
  it("stamps a thrown 404 as a missing article, ignoring the message", () => {
    const copy = errorPageCopy("thrown", 404, "記事が見つかりません。");
    expect(copy).toMatchObject({ title: "記事が見つかりません", stamp: true });
    expect(copy.detail).toBeUndefined();
  });
  it("explains 403 with the thrown message", () => {
    expect(errorPageCopy("thrown", 403, "Cloudflare Accessへのログインが必要です")).toMatchObject({
      title: "このページは表示できません",
      statusLine: "HTTP 403",
      detail: "Cloudflare Accessへのログインが必要です",
      stamp: false,
      reload: false,
    });
  });
  it("hides the router default message", () => {
    expect(errorPageCopy("thrown", 403, "Server Error").detail).toBeUndefined();
    expect(errorPageCopy("thrown", 403, { x: 1 }).detail).toBeUndefined();
    expect(errorPageCopy("thrown", 403, "  ").detail).toBeUndefined();
  });
  it("covers other 4xx", () => {
    expect(errorPageCopy("thrown", 400)).toMatchObject({
      title: "リクエストを処理できません",
      statusLine: "HTTP 400",
    });
    expect(errorPageCopy("thrown", 415, "未対応のMarkdown形式です").detail).toBe(
      "未対応のMarkdown形式です",
    );
  });
  it("offers a reload for 5xx only", () => {
    expect(errorPageCopy("thrown", 503)).toMatchObject({
      title: "一時的に表示できません",
      statusLine: "HTTP 503",
      reload: true,
    });
    expect(errorPageCopy("thrown", 429).reload).toBe(false);
  });
});

describe("firstSentence", () => {
  it("cuts at the first full stop", () => {
    expect(firstSentence(errorPageCopy("not-found", 404).lead)).toBe(
      "お探しのページは見つかりませんでした。",
    );
    expect(firstSentence("句点なし")).toBe("句点なし");
  });
});
