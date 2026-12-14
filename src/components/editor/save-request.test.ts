import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SaveFailure, type DraftSnapshot } from "./draft-autosave";
import { clearDraftBackup, readDraftBackup, writeDraftBackup } from "./draft-backup";
import {
  acceptedRenderKeys,
  KEEPALIVE_LIMIT,
  parseRetryAfter,
  readSaveResponse,
  rememberRenderKeys,
  sendDraftSave,
} from "./save-request";

const ok = { version: "v2", status: "draft", hasDraft: true, publishedAt: null, saveId: "save-1" };

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

async function failure(response: Response) {
  try {
    await readSaveResponse(response);
  } catch (error) {
    if (error instanceof SaveFailure) return error;
    throw error;
  }
  throw new Error("失敗しなかった");
}

describe("readSaveResponse", () => {
  it("成功の応答を読む", async () => {
    await expect(
      readSaveResponse(json(200, { ...ok, renderKeys: ["a", 1], replayed: true })),
    ).resolves.toEqual({
      version: "v2",
      status: "draft",
      hasDraft: true,
      publishedAt: null,
      saveId: "save-1",
      renderKeys: ["a"],
      replayed: true,
    });
  });

  it("JSONでない応答はCloudflareの遮断として扱い、本文を読まない", async () => {
    const page = new Response("<html>Attention Required</html>", {
      status: 403,
      headers: { "Content-Type": "text/html" },
    });
    const error = await failure(page);
    expect(error.kind).toBe("blocked");
    expect(error.uncertain).toBe(true);
    // 200のHTML（チャレンジページ）も同じ。
    expect((await failure(new Response("<html></html>", { status: 200 }))).kind).toBe("blocked");
  });

  it("cf-mitigated ヘッダーがあればJSONでも遮断として扱う", async () => {
    const error = await failure(json(403, { message: "x" }, { "cf-mitigated": "challenge" }));
    expect(error.kind).toBe("blocked");
  });

  it("形の崩れた2xxは遮断として扱う", async () => {
    expect((await failure(json(200, { ok: true }))).kind).toBe("blocked");
    expect((await failure(json(200, "text"))).kind).toBe("blocked");
  });

  it("401と403はログインし直しを求める", async () => {
    for (const status of [401, 403]) {
      const error = await failure(json(status, { code: "AUTH", message: "no" }));
      expect(error.kind).toBe("auth");
      expect(error.message).toContain("ログイン");
      expect(error.uncertain).toBe(false);
    }
  });

  it("送信元の拒否はログインではなく入力不正として扱う", async () => {
    const error = await failure(json(403, { code: "ORIGIN", message: "送信元が不正です" }));
    expect(error.kind).toBe("invalid");
  });

  it("ログインへのリダイレクトはログインし直しを求める", async () => {
    const redirected = new Response(null, { status: 302, headers: { Location: "/auth/login" } });
    expect((await failure(redirected)).kind).toBe("auth");
  });

  it("409は競合として CONFLICT: を付ける", async () => {
    expect((await failure(json(409, { message: "CONFLICT: changed" }))).message).toBe(
      "CONFLICT: changed",
    );
    const error = await failure(json(409, { message: "changed" }));
    expect(error.kind).toBe("conflict");
    expect(error.message).toBe("CONFLICT: changed");
  });

  it("413は大きすぎ、400は不正な入力", async () => {
    const large = await failure(json(413, { message: "本文が長すぎます" }));
    expect(large.kind).toBe("too-large");
    expect(large.message).toBe("本文が長すぎます");
    const invalid = await failure(json(400, { message: "タイトルがありません" }));
    expect(invalid.kind).toBe("invalid");
    expect(invalid.uncertain).toBe(false);
  });

  it("429と503は Retry-After に従う", async () => {
    const limited = await failure(json(429, { message: "slow" }, { "Retry-After": "120" }));
    expect(limited.kind).toBe("rate-limited");
    expect(limited.retryAfterMs).toBe(120_000);
    expect(limited.uncertain).toBe(true);
    expect((await failure(json(503, {}))).kind).toBe("rate-limited");
  });

  it("その他の5xxはサーバーの失敗で、JSONの message を使う", async () => {
    const error = await failure(json(500, { message: "test offline" }));
    expect(error.kind).toBe("server");
    expect(error.message).toBe("test offline");
    expect(error.uncertain).toBe(true);
  });
});

describe("parseRetryAfter", () => {
  it("秒数とHTTP日付を読む", () => {
    expect(parseRetryAfter("5")).toBe(5_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("garbage")).toBeUndefined();
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("Wed, 31 Dec 2025 00:00:00 GMT", now)).toBe(0);
  });
});

describe("sendDraftSave", () => {
  it("keepalive は60KBを超える本文を送らない", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json(200, ok));
    const payload = { body: "あ".repeat(KEEPALIVE_LIMIT / 3 + 10) };
    await expect(sendDraftSave("/api/posts/x", payload, true, fetcher)).rejects.toMatchObject({
      kind: "skipped",
    });
    expect(fetcher).not.toHaveBeenCalled();
    // keepalive でなければ送る。
    await expect(sendDraftSave("/api/posts/x", payload, false, fetcher)).resolves.toMatchObject({
      version: "v2",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      keepalive: false,
      redirect: "manual",
    });
  });

  it("小さい本文は keepalive で送り、応答を待ち続けないよう期限を付ける", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json(200, ok));
    await sendDraftSave("/api/posts/x", { a: 1 }, true, fetcher);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("別名の重複（422）は入力の誤りとして次の入力まで再送しない", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      json(422, { code: "ALIAS_TAKEN", message: "URL別名「a」は別の記事で使われています。" }),
    );
    await expect(sendDraftSave("/api/posts/x", {}, false, fetcher)).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("通信の失敗は network として扱う", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(sendDraftSave("/api/posts/x", {}, false, fetcher)).rejects.toMatchObject({
      kind: "network",
    });
  });
});

describe("rememberRenderKeys", () => {
  afterEach(() => acceptedRenderKeys.clear());

  it("受理されたキーだけを覚え、返らなかったキーは忘れる", () => {
    acceptedRenderKeys.add("old");
    rememberRenderKeys(["old", "a", "b"], ["a"]);
    expect([...acceptedRenderKeys]).toEqual(["a"]);
    // 応答にキーが無ければ変えない。
    rememberRenderKeys(["a"], undefined);
    expect([...acceptedRenderKeys]).toEqual(["a"]);
  });
});

function stubStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return map.size;
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  });
  return map;
}

describe("draft backup", () => {
  afterEach(() => vi.unstubAllGlobals());

  const draft: DraftSnapshot = {
    title: "t",
    subtitle: "",
    description: "",
    tags: ["a"],
    publishedAt: "",
    alias: "",
    editingState: null,
    body: { type: "doc", content: [{ type: "paragraph" }] },
  };

  it("書いて読んで消す", () => {
    stubStorage();
    writeDraftBackup("P1", "v1", draft);
    expect(readDraftBackup("P1")).toMatchObject({ postId: "P1", baseVersion: "v1", draft });
    expect(readDraftBackup("P2")).toBeNull();
    clearDraftBackup("P1");
    expect(readDraftBackup("P1")).toBeNull();
  });

  it("keeps independent recovery copies and clears only the writer's own copy", () => {
    stubStorage();
    writeDraftBackup("P1", "v1", draft, "first");
    clearDraftBackup("P1", "second");
    expect(readDraftBackup("P1")?.draft.title).toBe("t");
    writeDraftBackup("P1", "v1", { ...draft, title: "independent" }, "second");
    clearDraftBackup("P1", "first");
    expect(readDraftBackup("P1")?.draft.title).toBe("independent");
  });

  it("does not discard a copy that was updated after it was offered", () => {
    stubStorage();
    writeDraftBackup("P1", "v1", draft, "first");
    const offered = readDraftBackup("P1");
    writeDraftBackup("P1", "v1", { ...draft, title: "new" }, "first");
    offered?.discard();
    expect(readDraftBackup("P1")?.draft.title).toBe("new");
  });

  it("古い写しと壊れた写しは候補にせず消す", () => {
    const map = stubStorage();
    writeDraftBackup("P1", "v1", draft);
    expect(readDraftBackup("P1", Date.now() + 31 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(map.size).toBe(0);
    map.set("blog:draft-backup:P1", "{broken");
    expect(readDraftBackup("P1")).toBeNull();
    expect(map.size).toBe(0);
  });

  it("ストレージが使えなくても例外にしない", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => writeDraftBackup("P1", "v1", draft)).not.toThrow();
    expect(readDraftBackup("P1")).toBeNull();
  });
});
