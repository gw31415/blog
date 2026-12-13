import { describe, expect, it } from "vite-plus/test";
import { errorPageCopy } from "./http-error";

describe("errorPageCopy", () => {
  it("stamps an unmatched URL", () => {
    const copy = errorPageCopy("not-found", 404);
    expect(copy).toMatchObject({
      title: "ページが見つかりません",
      lead: "URLが間違っているか、ページが移動・削除された可能性があります。",
      stamp: true,
      statusLine: "HTTP 404",
    });
    expect(copy).not.toHaveProperty("detail");
  });
  it("stamps a thrown 404 as a missing article, ignoring the message", () => {
    const copy = errorPageCopy("thrown", 404, "記事が見つかりません。");
    expect(copy).toMatchObject({
      title: "記事が見つかりません",
      lead: "URLが間違っているか、記事のURLが変わった、または記事が削除・非公開になった可能性があります。",
      stamp: true,
      statusLine: "HTTP 404",
    });
    expect(copy.detail).toBeUndefined();
  });
  it("explains 403 for readers without printing the Access wording", () => {
    const copy = errorPageCopy("thrown", 403, "Cloudflare Accessへのログインが必要です");
    expect(copy).toMatchObject({
      title: "このページは表示できません",
      lead: "このページは管理者だけが見られます。",
      statusLine: "HTTP 403",
      stamp: false,
    });
    expect(copy.detail).toBeUndefined();
  });
  it("prints only allow-listed thrown messages", () => {
    expect(errorPageCopy("thrown", 400, "入力が長すぎます").detail).toBeUndefined();
    expect(errorPageCopy("thrown", 400, "Server Error").detail).toBeUndefined();
    expect(errorPageCopy("thrown", 400, { x: 1 }).detail).toBeUndefined();
  });
  it("separates 400 from other 4xx", () => {
    expect(errorPageCopy("thrown", 400, "未対応のMarkdown形式です")).toMatchObject({
      title: "リクエストを処理できません",
      lead: "URLの指定に誤りがある可能性があります。",
      statusLine: "HTTP 400",
      detail: "未対応のMarkdown形式です。",
    });
    expect(errorPageCopy("thrown", 429)).toMatchObject({
      title: "リクエストを処理できません",
      lead: "このリクエストは処理できませんでした。",
      statusLine: "HTTP 429",
    });
  });
  it("keeps a plain 5xx fallback and never prints its internal message", () => {
    const copy = errorPageCopy("thrown", 503, "D1_ERROR: no such table posts");
    expect(copy).toMatchObject({
      title: "一時的に表示できません",
      lead: "時間をおいて、もう一度お試しください。",
      statusLine: "HTTP 503",
    });
    expect(copy.detail).toBeUndefined();
  });
});
