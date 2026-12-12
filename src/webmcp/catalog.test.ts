import { describe, expect, it } from "vite-plus/test";
import { catalog, validateInput } from "./catalog";

const entry = (name: string) => catalog.find((tool) => tool.name === name);

describe("WebMCP input boundary", () => {
  it("rejects extra fields, missing state tokens, excessive input and wrong types", () => {
    expect(() => validateInput("search_posts", { includeDrafts: true })).toThrow();
    expect(() => validateInput("update_draft", { title: "lost update" })).toThrow();
    expect(() => validateInput("get_post_outline", { identifier: "x", section: -1 })).toThrow();
    expect(() => validateInput("search_posts", { query: "a".repeat(201) })).toThrow();
    expect(() => validateInput("list_images", { unused: "true" })).toThrow();
    expect(() => validateInput("export_post", { identifier: "x", target: "html" })).toThrow();
    expect(() => validateInput("update_draft", { expectedState: "x", tags: [1] })).toThrow();
  });
  it("accepts structured editor and search inputs without coercing them", () => {
    const input = {
      expectedState: "token",
      startBlock: 0,
      deleteCount: 1,
      blocks: [{ type: "paragraph" }],
    };
    expect(validateInput("update_draft", input)).toEqual(input);
    expect(new Set(catalog.map((tool) => tool.name)).size).toBe(catalog.length);
  });
  it("scopes draft management to the manager and marks only publication as consequential", () => {
    expect(entry("list_posts")).toMatchObject({
      scope: "public",
      location: "server",
      annotations: { readOnlyHint: true, consequentialHint: false },
    });
    for (const name of ["list_drafts", "get_draft", "save_draft", "publish_saved_post"])
      expect(entry(name)).toMatchObject({ scope: "manager", location: "server" });
    expect(entry("list_drafts")?.annotations).toMatchObject({
      readOnlyHint: true,
      consequentialHint: false,
    });
    expect(entry("save_draft")?.annotations).toMatchObject({
      readOnlyHint: false,
      consequentialHint: false,
    });
    expect(entry("publish_saved_post")?.annotations).toMatchObject({
      readOnlyHint: false,
      consequentialHint: true,
    });
  });
  it("requires the current version for draft writes and accepts partial updates", () => {
    const input = {
      identifier: "x",
      expectedVersion: "v",
      title: "題",
      tags: ["tag"],
      body: { type: "doc" },
    };
    expect(validateInput("save_draft", input)).toEqual(input);
    expect(validateInput("save_draft", { identifier: "x", expectedVersion: "v" })).toEqual({
      identifier: "x",
      expectedVersion: "v",
    });
    expect(() => validateInput("save_draft", { identifier: "x" })).toThrow();
    expect(() => validateInput("publish_saved_post", { identifier: "x" })).toThrow();
    expect(() => validateInput("save_draft", { ...input, tags: [1] })).toThrow();
    expect(() => validateInput("save_draft", { ...input, intent: "publish" })).toThrow();
    expect(() => validateInput("publish_saved_post", { ...input, title: "題" })).toThrow();
    expect(() => validateInput("list_drafts", { cursor: ["x"] })).toThrow();
  });
});
