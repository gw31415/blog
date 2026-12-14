import { expect, it } from "vite-plus/test";
import { CONTENT_SCHEMA_VERSION, EMPTY_DOCUMENT, FORMAT_VERSION } from "../content/document";
import { POST_LIMITS } from "../content/post-limits";
import { testDatabase } from "../../tests/helpers/database";
import { beginAudit, finishSuccessfulAudit, previousState } from "./mcp-audit";
import { createDraft, findPost, parsePostInput, savePostContent } from "./posts";

it("returns the document without retaining its database JSON string", async () => {
  const editingState = { selection: { anchor: 1, head: 1 } };
  const row = {
    id: "01M3F8PQTC6VJ0W36F5DYER7HS",
    format_version: FORMAT_VERSION,
    content_schema_version: CONTENT_SCHEMA_VERSION,
    body_format: "tiptap-json",
    title: "記事",
    subtitle: null,
    tags: '["開発"]',
    body_json: JSON.stringify(EMPTY_DOCUMENT),
    editing_state: JSON.stringify(editingState),
  };
  const statement = {
    bind: () => statement,
    first: async () => row,
  };
  // This fixture implements only the D1 operations used by findPost.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  const db = { prepare: () => statement } as unknown as D1Database;
  const post = await findPost(db, row.id);
  expect(post?.body).toEqual(EMPTY_DOCUMENT);
  expect(post?.editing_state).toEqual(editingState);
  expect(post?.tags).toEqual(["開発"]);
  expect(post).not.toHaveProperty("body_json");
});

const paragraph = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
it("caps the metadata of a browser save like the MCP input, so a post fits one audit row", () => {
  const values = {
    formatVersion: 2,
    contentSchemaVersion: CONTENT_SCHEMA_VERSION,
    bodyFormat: "tiptap-json",
    status: "draft",
    title: "題",
    body: EMPTY_DOCUMENT,
  };
  const accepted = parsePostInput({
    ...values,
    subtitle: "副".repeat(POST_LIMITS.subtitle),
    description: "説".repeat(POST_LIMITS.description),
    tags: Array.from({ length: POST_LIMITS.tags }, (_, index) => `${index}`),
  });
  expect(accepted.subtitle).toHaveLength(POST_LIMITS.subtitle);
  for (const [field, value, message] of [
    ["subtitle", "副".repeat(POST_LIMITS.subtitle + 1), /^副題は/],
    ["description", "説".repeat(POST_LIMITS.description + 1), /^説明は/],
    ["tags", Array.from({ length: POST_LIMITS.tags + 1 }, (_, index) => `${index}`), /^タグは/],
    ["tags", ["タ".repeat(POST_LIMITS.tag + 1)], /^タグは/],
  ] as const)
    expect(() => parsePostInput({ ...values, [field]: value })).toThrow(message);
  // 本文が上限内でも、まとめた長さが上限を超えれば保存しない。
  const body = paragraph("本".repeat(POST_LIMITS.body - 100));
  expect(JSON.stringify(body).length).toBeLessThanOrEqual(POST_LIMITS.body);
  expect(() =>
    parsePostInput({
      ...values,
      body,
      tags: Array.from({ length: POST_LIMITS.tags }, (_, index) => `${index}`.padEnd(90, "x")),
    }),
  ).toThrow("入力が長すぎます");
});

const headingRecord = (text: string) => ({
  formatVersion: 2,
  contentSchemaVersion: CONTENT_SCHEMA_VERSION,
  bodyFormat: "tiptap-json",
  status: "draft",
  title: "記録",
  body: { type: "doc", content: [{ type: "heading", content: [{ type: "text", text }] }] },
});
it("round trips the serialized heading with its default level at the saved body limit", () => {
  const overhead = JSON.stringify(parsePostInput(headingRecord("題")).body).length - 1;
  const text = "題".repeat(POST_LIMITS.body - overhead);
  const input = headingRecord(text);
  const saved = JSON.stringify(parsePostInput(input).body);
  expect(saved).toHaveLength(POST_LIMITS.body);
  const reread = parsePostInput({ ...input, body: saved });
  expect(reread.body.content?.[0]).toEqual({ ...input.body.content[0], attrs: { level: 2 } });
  expect(JSON.stringify(reread.body)).toBe(saved);
  const next = headingRecord(text + "字");
  expect(JSON.stringify(next.body).length).toBeLessThan(POST_LIMITS.body);
  expect(() => parsePostInput(next)).toThrow("本文が長すぎます");
});

it("records the previous saved revision on each ordinary draft save", async () => {
  const { sql, db } = testDatabase();
  try {
    const id = await createDraft(db);
    const owner = { caller: "editor", origin: "login", scope: "admin" } as const;
    for (const title of ["初版", "改訂版"]) {
      const current = (await findPost(db, id))!;
      const expectedVersion = current.updated_at;
      const previous = await previousState(db, "save_draft", {
        identifier: id,
        expectedVersion,
        title,
      });
      const ids = await beginAudit(db, owner, "save_draft", previous);
      const result = await savePostContent(db, id, {
        ...headingRecord("本文"),
        title,
        expectedVersion,
        subtitle: "副題",
        description: "説明",
        tags: ["記事"],
      });
      await finishSuccessfulAudit(db, ids, { id, ...result }, true);
      expect(
        sql
          .prepare(`SELECT outcome,version,json_extract(previous_json,'$.editable.title') AS title
        FROM mcp_audit WHERE id=?`)
          .get(ids[0]),
      ).toEqual({ outcome: "ok", version: result.version, title: current.title });
      expect((await findPost(db, id))?.title).toBe(title);
    }
  } finally {
    sql.close();
  }
});
