import { afterEach, expect, it } from "vite-plus/test";
import { testDatabase } from "../../tests/helpers/database";
import { createDraft, findPost, savePostContent } from "./posts";
import { renderEntries } from "../content/render-contract";

const opened: ReturnType<typeof testDatabase>[] = [];
afterEach(() => {
  opened.splice(0).forEach(({ sql }) => sql.close());
});
/** D1への往復（first/all/run/batch）を数える。 */
function setup() {
  const test = testDatabase();
  opened.push(test);
  let trips = 0,
    batching = false;
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        if (key === "bind")
          return (...args: unknown[]) =>
            // eslint-disable-next-line typescript/no-unsafe-type-assertion
            wrap((value as (...a: unknown[]) => D1PreparedStatement).apply(target, args));
        if (key === "first" || key === "all" || key === "run")
          return (...args: unknown[]) => {
            if (!batching) trips++;
            // eslint-disable-next-line typescript/no-unsafe-type-assertion
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        return value;
      },
    });
  const db = new Proxy(test.db, {
    get(target, key, receiver) {
      if (key === "prepare") return (query: string) => wrap(target.prepare(query));
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          trips++;
          batching = true;
          try {
            return await target.batch(statements);
          } finally {
            batching = false;
          }
        };
      return Reflect.get(target, key, receiver);
    },
  });
  return { ...test, db, trips: () => trips, reset: () => (trips = 0) };
}
const content = (text: string, extra: object[] = []) => ({
  title: text,
  subtitle: "",
  description: "",
  tags: [],
  alias: "",
  body: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }, ...extra],
  },
  formatVersion: 2,
  bodyFormat: "tiptap-json",
  contentSchemaVersion: 1,
});
const mermaid = {
  type: "codeBlock",
  attrs: { language: "mermaid" },
  content: [{ type: "text", text: "flowchart LR\nA-->B" }],
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><path d="M0 0"/></svg>';
function bucket() {
  const objects = new Map<string, string>();
  return {
    objects,
    async put(key: string, value: Blob) {
      objects.set(key, await value.text());
    },
    async get(key: string) {
      return objects.has(key) ? { text: async () => objects.get(key)! } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

it("answers a replay of a committed save without writing again", async () => {
  const { db, trips, reset } = setup();
  const id = await createDraft(db);
  const version = (await findPost(db, id))!.updated_at;
  const request = { ...content("first"), expectedVersion: version, saveId: "attempt-0001" };
  const saved = await savePostContent(db, id, request);
  expect(saved.saveId).toBe("attempt-0001");
  reset();
  // 応答を失ったクライアントが同じ試行を送り直す。古い expectedVersion でも競合にしない。
  const replay = await savePostContent(db, id, request);
  expect(replay).toMatchObject({ version: saved.version, replayed: true, hasDraft: true });
  expect(trips()).toBe(1);
  expect((await findPost(db, id))!.updated_at).toBe(saved.version);
});

it("answers simultaneous submissions of the same draft save with one committed version", async () => {
  const { db } = setup();
  const id = await createDraft(db);
  const expectedVersion = (await findPost(db, id))!.updated_at;
  const request = { ...content("two requests, one draft"), expectedVersion, saveId: "replay-0001" };
  const outcomes = await Promise.all([
    savePostContent(db, id, request),
    savePostContent(db, id, request),
  ]);
  expect(new Set(outcomes.map((outcome) => outcome.version)).size).toBe(1);
  expect(outcomes.filter((outcome) => outcome.replayed)).toHaveLength(1);
  expect(outcomes.map((outcome) => outcome.saveId)).toEqual(["replay-0001", "replay-0001"]);
  expect((await findPost(db, id))!.title).toBe(request.title);
});

it("accepts a newer save after a lost response only when that lost save made the version", async () => {
  const { db } = setup();
  const id = await createDraft(db);
  const base = (await findPost(db, id))!.updated_at;
  // 応答を失った保存（クライアントは version を更新できていない）。
  await savePostContent(db, id, { ...content("lost"), expectedVersion: base, saveId: "lost-0001" });
  await expect(
    savePostContent(db, id, { ...content("next"), expectedVersion: base, saveId: "next-0001" }),
  ).rejects.toThrow("CONFLICT");
  const recovered = await savePostContent(db, id, {
    ...content("next"),
    expectedVersion: base,
    saveId: "next-0002",
    recoverSaveIds: ["lost-0001"],
  });
  expect((await findPost(db, id))!.title).toBe("next");
  // 別の書き手の版の上では、回復の指定があっても競合のまま。
  await savePostContent(db, id, {
    ...content("other tab"),
    expectedVersion: recovered.version,
    saveId: "other-0001",
  });
  await expect(
    savePostContent(db, id, {
      ...content("stale"),
      expectedVersion: recovered.version,
      saveId: "stale-0001",
      recoverSaveIds: ["next-0002", "lost-0001"],
    }),
  ).rejects.toThrow("CONFLICT");
  expect((await findPost(db, id))!.title).toBe("other tab");
});

it("recognises a lost publish response, whose draft row no longer exists", async () => {
  const { db } = setup();
  const id = await createDraft(db);
  const base = (await findPost(db, id))!.updated_at;
  const request = {
    ...content("published"),
    expectedVersion: base,
    saveId: "publish-0001",
    intent: "publish",
  };
  const published = await savePostContent(db, id, request);
  expect(published).toMatchObject({ status: "published", hasDraft: false });
  expect(await savePostContent(db, id, request)).toMatchObject({
    replayed: true,
    status: "published",
    version: published.version,
  });
  await savePostContent(db, id, {
    ...content("edited"),
    expectedVersion: base,
    saveId: "after-0001",
    recoverSaveIds: ["publish-0001"],
  });
  expect((await findPost(db, id))!.title).toBe("edited");
  expect((await findPost(db, id, false))!.title).toBe("published");
  // 公開版の行は保存トークンを閲覧データへ出さない。
  expect(Object.keys((await findPost(db, id, false))!)).not.toContain("save_token");
});

it("does not reuse a publish identifier after the prior Worker updates that article", async () => {
  const test = testDatabase();
  opened.push(test);
  const { db, sql } = test;
  const id = await createDraft(db);
  const base = (await findPost(db, id))!.updated_at;
  const previous = {
    ...content("published"),
    expectedVersion: base,
    saveId: "published-0001",
    intent: "publish",
  };
  const published = await savePostContent(db, id, previous);
  const rolledBack = new Date(Date.parse(published.version) + 1000).toISOString();
  // The previous Worker reads all post columns and advances the ordinary post revision.
  expect(sql.prepare("SELECT * FROM posts WHERE id=?").get(id)).not.toHaveProperty("save_token");
  sql
    .prepare("UPDATE posts SET title=?,updated_at=? WHERE id=?")
    .run("from prior Worker", rolledBack, id);
  await expect(savePostContent(db, id, previous)).rejects.toThrow("CONFLICT:");
  await expect(
    savePostContent(db, id, {
      ...content("unsaved"),
      saveId: "followup-0001",
      expectedVersion: base,
      recoverSaveIds: [previous.saveId],
    }),
  ).rejects.toThrow("CONFLICT:");
  expect((await findPost(db, id, false))?.title).toBe("from prior Worker");
});

it("returns accepted render keys so artifacts are uploaded once", async () => {
  const { db, trips, reset } = setup();
  const objects = bucket();
  const id = await createDraft(db);
  const values = content("diagram", [mermaid]);
  const [entry] = await renderEntries(values.body);
  let version = (await findPost(db, id))!.updated_at;
  // キーだけ届いた未知の生成物は保存を止めず、受理済みにも含めない。
  const missing = await savePostContent(
    db,
    id,
    {
      ...values,
      expectedVersion: version,
      renderArtifacts: [{ key: entry.key, renderer: entry.renderer }],
    },
    objects,
  );
  expect(missing.renderKeys).toEqual([]);
  version = missing.version;
  const first = await savePostContent(
    db,
    id,
    { ...values, expectedVersion: version, renderArtifacts: [{ ...entry, svg }] },
    objects,
  );
  expect(first.renderKeys).toEqual([entry.key]);
  expect(objects.objects.size).toBe(1);
  reset();
  const second = await savePostContent(
    db,
    id,
    {
      ...content("diagram edited", [mermaid]),
      expectedVersion: first.version,
      renderArtifacts: [{ key: entry.key, renderer: entry.renderer }],
    },
    objects,
  );
  expect(second.renderKeys).toEqual([entry.key]);
  expect(objects.objects.size).toBe(1);
  // 状態と生成物の読み取り（並行）と、条件付き書き込みのbatchだけ。参照中の生成物にleaseは要らない。
  expect(trips()).toBe(3);
});

it("reports a duplicate alias as a correctable 422, not a version conflict", async () => {
  const { db } = setup();
  const owner = await createDraft(db);
  await savePostContent(db, owner, {
    ...content("owner"),
    alias: "shared-name",
    expectedVersion: (await findPost(db, owner))!.updated_at,
    saveId: "owner-0001",
  });
  const id = await createDraft(db);
  const base = (await findPost(db, id))!.updated_at;
  await expect(
    savePostContent(db, id, {
      ...content("other"),
      alias: "shared-name",
      expectedVersion: base,
      saveId: "other-0001",
    }),
  ).rejects.toMatchObject({ status: 422 });
  // 別名を直せば、同じ基準の版のまま次の保存が通る。
  await savePostContent(db, id, {
    ...content("other"),
    alias: "own-name",
    expectedVersion: base,
    saveId: "other-0002",
  });
  expect((await findPost(db, id))!.title).toBe("other");
});
