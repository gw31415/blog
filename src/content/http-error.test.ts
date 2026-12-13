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
      login: false,
    });
    expect(copy.description).toBe(copy.lead);
  });
  it("stamps a thrown 404 as a missing article, ignoring the message", () => {
    const copy = errorPageCopy("thrown", 404, "記事が見つかりません。");
    expect(copy).toMatchObject({
      title: "記事が見つかりません",
      lead: "URLが間違っているか、記事が削除・非公開になった可能性があります。",
      stamp: true,
      statusLine: "HTTP 404",
    });
    expect(copy.detail).toBeUndefined();
  });
  it("explains 403 with the thrown message and offers the login", () => {
    expect(errorPageCopy("thrown", 403, "Cloudflare Accessへのログインが必要です")).toMatchObject({
      title: "このページは表示できません",
      lead: "このページを表示する権限がありません。",
      statusLine: "HTTP 403",
      detail: "Cloudflare Accessへのログインが必要です",
      stamp: false,
      login: true,
    });
  });
  it("hides the router default message", () => {
    expect(errorPageCopy("thrown", 403, "Server Error").detail).toBeUndefined();
    expect(errorPageCopy("thrown", 403, { x: 1 }).detail).toBeUndefined();
    expect(errorPageCopy("thrown", 403, "  ").detail).toBeUndefined();
  });
  it("separates 400 from other 4xx", () => {
    expect(errorPageCopy("thrown", 400, "未対応のMarkdown形式です")).toMatchObject({
      title: "リクエストを処理できません",
      lead: "URLの指定に誤りがある可能性があります。",
      statusLine: "HTTP 400",
      detail: "未対応のMarkdown形式です",
    });
    expect(errorPageCopy("thrown", 429)).toMatchObject({
      title: "リクエストを処理できません",
      lead: "このリクエストは処理できませんでした。",
      statusLine: "HTTP 429",
      login: false,
    });
  });
  it("keeps a plain 5xx fallback without a reload offer", () => {
    const copy = errorPageCopy("thrown", 503);
    expect(copy).toMatchObject({
      title: "一時的に表示できません",
      lead: "時間をおいて、もう一度お試しください。",
      statusLine: "HTTP 503",
    });
    expect(copy).not.toHaveProperty("reload");
  });
});
