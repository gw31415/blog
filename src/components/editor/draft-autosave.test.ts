import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  AUTOSAVE_TIMING,
  createDraftAutosaver,
  SaveFailure,
  type DraftSnapshot,
  type SaveRequest,
  type SaveResult,
} from "./draft-autosave";
const initial: DraftSnapshot = {
  title: "first",
  subtitle: "",
  description: "",
  tags: [],
  publishedAt: "",
  alias: "",
  editingState: null,
  body: { type: "doc", content: [{ type: "paragraph" }] },
};
const result: SaveResult = { version: "1", status: "draft", hasDraft: true };
afterEach(() => vi.useRealTimers());

type Save = (request: SaveRequest) => Promise<SaveResult>;
function setup(save: Save = async () => result) {
  vi.useFakeTimers();
  let draft = { ...initial },
    busy = false,
    composing = false,
    online = true,
    ids = 0;
  const state = vi.fn(),
    saved = vi.fn(),
    backup = vi.fn(),
    send = vi.fn(save);
  const saver = createDraftAutosaver({
    initial,
    read: () => draft,
    busy: () => busy,
    composing: () => composing,
    online: () => online,
    save: send,
    state,
    saved,
    backup,
    random: () => 1,
    newSaveId: () => `save-${++ids}`,
  });
  return {
    saver,
    save: send,
    state,
    saved,
    backup,
    change(title: string) {
      draft = { ...draft, title };
      saver.touch();
    },
    busy(value: boolean) {
      busy = value;
    },
    composing(value: boolean) {
      composing = value;
    },
    online(value: boolean) {
      online = value;
    },
    sentTitles: () => send.mock.calls.map(([request]) => request.draft.title),
  };
}
/** 呼ぶたびに解決を待つ保存。resolve/reject で1件ずつ応答する。 */
function manual() {
  const pending: { resolve(value: SaveResult): void; reject(error: unknown): void }[] = [];
  const save: Save = () =>
    new Promise<SaveResult>((resolve, reject) => pending.push({ resolve, reject }));
  return {
    save,
    resolve: (value = result) => pending.shift()!.resolve(value),
    reject: (error: unknown) => pending.shift()!.reject(error),
  };
}

it("does not publish newer input when the confirmed operation waits behind a draft save", async () => {
  const controlled = manual(),
    editor = setup(controlled.save);
  editor.change("確認した内容");
  const priorSave = editor.saver.flush();
  await vi.advanceTimersByTimeAsync(0);
  const beforeCapture = vi.fn(() => {
    throw new Error("CONFLICT: 編集内容が変わりました");
  });
  const publication = expect(editor.saver.flush("publish", beforeCapture)).rejects.toThrow(
    "CONFLICT",
  );
  expect(beforeCapture).not.toHaveBeenCalled();
  editor.change("確認後の追加");
  controlled.resolve();
  await priorSave;
  await publication;
  expect(beforeCapture).toHaveBeenCalledOnce();
  expect(editor.save.mock.calls.map(([request]) => request.intent)).toEqual(["save"]);
  expect(editor.saver.dirty()).toBe(true);
  editor.saver.dispose();
});

it("reconciles the indicator if the dirty query first observes a return to saved content", () => {
  const editor = setup();
  editor.change("temporary");
  editor.change(initial.title);
  expect(editor.state).toHaveBeenLastCalledWith("pending", "");
  expect(editor.saver.dirty()).toBe(false);
  expect(editor.state).toHaveBeenLastCalledWith("saved", "");
  editor.saver.dispose();
});

it("ignores Tiptap key and mark ordering while retaining real and invalid edits", async () => {
  vi.useFakeTimers();
  const stored: DraftSnapshot = {
    ...initial,
    body: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "linked text",
              marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com" } }],
            },
          ],
        },
      ],
    },
  };
  let draft: DraftSnapshot = {
    ...stored,
    body: {
      content: [
        {
          content: [
            {
              type: "text",
              marks: [
                { attrs: { title: null, href: "https://example.com" }, type: "link" },
                { type: "bold" },
              ],
              text: "linked text",
            },
          ],
          type: "paragraph",
        },
      ],
      type: "doc",
    },
  };
  const save = vi.fn(async (_request: SaveRequest) => result);
  const saver = createDraftAutosaver({
    initial: stored,
    read: () => draft,
    busy: () => false,
    save,
    state: () => {},
    saved: () => {},
  });
  // Tiptapの再構成だけの変更は保存しない。
  saver.touch();
  expect(saver.dirty()).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  await saver.flush();
  expect(save).not.toHaveBeenCalled();
  draft = { ...draft, title: "changed metadata" };
  saver.touch();
  expect(saver.dirty()).toBe(true);
  await saver.flush();
  expect(save).toHaveBeenCalledOnce();
  expect(saver.dirty()).toBe(false);
  draft = {
    ...draft,
    body: { type: "doc", content: [{ type: "unknown", attrs: { source: "retain" } }] },
  };
  saver.touch();
  expect(saver.dirty()).toBe(true);
  await saver.flush();
  expect(save.mock.calls.at(-1)?.[0]?.draft.body).toEqual(draft.body);
  saver.dispose();
});

it("waits for a 2 s pause and reads the document only when sending", async () => {
  vi.useFakeTimers();
  let reads = 0;
  const save = vi.fn(async (_request: SaveRequest) => result);
  let title = "first";
  const saver = createDraftAutosaver({
    initial,
    read: () => {
      reads++;
      return { ...initial, title };
    },
    busy: () => false,
    save,
    state: () => {},
    saved: () => {},
  });
  reads = 0;
  for (let i = 0; i < 20; i++) {
    title = `typing ${i}`;
    saver.touch();
    await vi.advanceTimersByTimeAsync(300);
  }
  expect(reads).toBe(0);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_699);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]?.[0]?.draft.title).toBe("typing 19");
  expect(reads).toBe(1);
  saver.dispose();
});

it("keeps at least 10 s between sends and sends within 30 s of continuous typing", async () => {
  const t = setup();
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  // 保存直後の停止でも、前回の送信開始から10秒は送らない。
  t.change("b");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(7_999);
  expect(t.save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.save).toHaveBeenCalledTimes(2);
  // 1秒おきに打ち続けても（停止が来なくても）最初の未保存の変更から30秒で送る。
  for (let i = 0; i < 29; i++) {
    t.change(`continuous ${i}`);
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(t.save).toHaveBeenCalledTimes(2);
  t.change("continuous last");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(t.save).toHaveBeenCalledTimes(3);
  // 1分間打ち続けた送信の回数は、最大待ちで決まる数に収まる。
  for (let i = 0; i < 60; i++) {
    t.change(`minute ${i}`);
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(t.save.mock.calls.length - 3).toBeLessThanOrEqual(2);
  t.saver.dispose();
});

it("backs up active IME input past maxWait and sends only after release", async () => {
  const t = setup();
  t.composing(true);
  t.change("へんかん");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.maxWait + AUTOSAVE_TIMING.idle);
  expect(t.backup).toHaveBeenLastCalledWith(expect.objectContaining({ title: "へんかん" }));
  t.saver.leave("unload");
  expect(t.save).not.toHaveBeenCalled();
  t.composing(false);
  t.change("変換");
  t.saver.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.sentTitles()).toEqual(["変換"]);
  t.saver.dispose();
});

it("reconciles an undo to the last confirmed text while a save is in flight", async () => {
  const wire = manual();
  const t = setup(wire.save);
  t.change("in flight");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.idle);
  t.change(initial.title);
  expect(t.saver.dirty()).toBe(true);
  wire.resolve();
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.minGap);
  expect(t.sentTitles()).toEqual(["in flight", initial.title]);
  wire.resolve({ ...result, version: "2" });
  await vi.advanceTimersByTimeAsync(0);
  expect(t.saver.dirty()).toBe(false);
});

it("reconciles an undo to the last confirmed text after a lost save response", async () => {
  const wire = manual();
  const t = setup(wire.save);
  t.change("maybe stored");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.idle);
  wire.reject(new SaveFailure("network", "lost response"));
  await vi.advanceTimersByTimeAsync(0);
  t.change(initial.title);
  expect(t.saver.dirty()).toBe(true);
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.minGap);
  expect(t.sentTitles()).toEqual(["maybe stored", initial.title]);
  expect(t.save.mock.calls[1]?.[0].recoverSaveIds).toEqual(["save-1"]);
  wire.resolve({ ...result, version: "2" });
  await vi.advanceTimersByTimeAsync(0);
  expect(t.saver.dirty()).toBe(false);
});

it("sends an undo to the original text after an incomplete save was accepted", async () => {
  const save = vi
    .fn<Save>()
    .mockResolvedValueOnce({ ...result, incomplete: true })
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("changed");
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  t.change(initial.title);
  expect(t.saver.dirty()).toBe(true);
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.minGap);
  expect(t.sentTitles()).toEqual(["changed", initial.title]);
  expect(t.saver.dirty()).toBe(false);
  t.saver.dispose();
});

it("does not suggest publishing after an uncertain unpublish and a draft retry", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("network", "lost"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("changed");
  await expect(t.saver.flush("unpublish")).rejects.toThrow("lost");
  expect(t.state).toHaveBeenLastCalledWith("error", expect.stringContaining("非公開"));
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.minGap);
  expect(t.save.mock.calls.map(([request]) => request.intent)).toEqual(["unpublish", "save"]);
  expect(t.state).toHaveBeenLastCalledWith("error", expect.stringContaining("非公開"));
  t.saver.dispose();
});

it("keeps one save in flight and never acknowledges newer unsent input", async () => {
  const m = manual();
  const t = setup(m.save);
  t.change("second");
  await vi.advanceTimersByTimeAsync(2_000);
  t.change("third");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(t.save).toHaveBeenCalledOnce();
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.saver.dirty()).toBe(true);
  // 応答の時点で前回の送信開始から10秒を過ぎているので、すぐ次を送る。
  expect(t.sentTitles()).toEqual(["second", "third"]);
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.saver.dirty()).toBe(false);
  t.saver.dispose();
});

it("makes its own attempt for Done/Publish after the in-flight save, even if it failed", async () => {
  const m = manual();
  const t = setup(m.save);
  t.change("second");
  await vi.advanceTimersByTimeAsync(2_000);
  const publish = t.saver.flush("publish"),
    done = t.saver.flush();
  m.reject(new SaveFailure("server", "boom"));
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).toHaveBeenCalledTimes(2);
  expect(t.save.mock.calls[1]?.[0]?.intent).toBe("publish");
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).toHaveBeenCalledTimes(2);
  await Promise.all([publish, done]);
  t.saver.dispose();
});

it("backs off exponentially on server errors and typing never sends during the wait", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("server", "boom"))
    .mockRejectedValueOnce(new SaveFailure("network", "offline"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  expect(t.state).toHaveBeenLastCalledWith("error", "boom");
  // 待機中の入力では送らない。
  for (let i = 0; i < 8; i++) {
    t.change(`during backoff ${i}`);
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(t.save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.save).toHaveBeenCalledTimes(2);
  // 2回目の失敗の待機（ゆらぎの上限で10秒）が明けるまで送らない。
  await vi.advanceTimersByTimeAsync(5_999);
  expect(t.save).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.save).toHaveBeenCalledTimes(3);
  expect(t.state).toHaveBeenLastCalledWith("saved", "");
  t.saver.dispose();
});

it("honours Retry-After and caps the backoff at about 5 minutes", async () => {
  const save = vi.fn<Save>().mockRejectedValue(new SaveFailure("rate-limited", "busy", 120_000));
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(119_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(t.save).toHaveBeenCalledTimes(2);
  save.mockRejectedValue(new SaveFailure("server", "boom"));
  for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(300_000);
  const calls = t.save.mock.calls.length;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(t.save.mock.calls.length - calls).toBe(1);
  t.saver.dispose();
});

it("pauses automatic saves after a non-JSON (blocked) response until a manual retry", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("blocked", "blocked"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 50; i++) {
    t.change(`typing ${i}`);
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(t.save).toHaveBeenCalledTimes(1);
  // 利用者の再試行は待機を越えて1回送る。
  await t.saver.flush();
  expect(t.save).toHaveBeenCalledTimes(2);
  expect(t.saver.dirty()).toBe(false);
  t.saver.dispose();
});

it("stops on expired login and resumes after a successful manual retry", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("auth", "login"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.state).toHaveBeenLastCalledWith("auth", "login");
  t.change("b");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  expect(t.backup).toHaveBeenLastCalledWith(expect.objectContaining({ title: "b" }));
  await t.saver.flush();
  expect(t.save).toHaveBeenCalledTimes(2);
  t.change("c");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.sentTitles()).toEqual(["a", "b", "c"]);
  t.saver.dispose();
});

it("latches real conflicts without further requests", async () => {
  const save = vi.fn<Save>().mockRejectedValue(new SaveFailure("conflict", "CONFLICT: newer"));
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  t.change("b");
  await vi.advanceTimersByTimeAsync(600_000);
  await expect(t.saver.flush()).rejects.toThrow("CONFLICT");
  expect(t.save).toHaveBeenCalledOnce();
  expect(t.saver.dirty()).toBe(true);
  t.saver.dispose();
});

it("does not resend invalid or oversized input until the next edit", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("too-large", "large"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(t.save).toHaveBeenCalledOnce();
  t.change("smaller");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.sentTitles()).toEqual(["a", "smaller"]);
  t.saver.dispose();
});

it("reuses the id of an unconfirmed identical attempt and names it when content changed", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("network", "lost"))
    .mockRejectedValueOnce(new SaveFailure("network", "lost"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("a");
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(10_000);
  // 同じ内容の再試行は同じID（書き込み済みならサーバーは再送として返す）。
  expect(t.save.mock.calls[1]?.[0]).toMatchObject({ saveId: "save-1", recoverSaveIds: [] });
  t.change("b");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.save.mock.calls[2]?.[0]).toMatchObject({
    saveId: "save-2",
    recoverSaveIds: ["save-1"],
  });
  t.change("c");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.save.mock.calls[3]?.[0]?.recoverSaveIds).toEqual([]);
  t.saver.dispose();
});

it("waits for pending forms/uploads without flickering the status", async () => {
  const t = setup();
  t.busy(true);
  t.change("second");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(t.save).not.toHaveBeenCalled();
  expect(t.state.mock.calls.filter(([state]) => state === "blocked")).toHaveLength(1);
  await expect(t.saver.flush()).rejects.toThrow("フォーム");
  t.busy(false);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(t.save).toHaveBeenCalledOnce();
  t.saver.dispose();
});

it("does not close past a pending form even when the document itself is clean", async () => {
  const t = setup();
  t.busy(true);
  await expect(t.saver.flush()).rejects.toThrow("フォーム");
  expect(t.save).not.toHaveBeenCalled();
  t.busy(false);
  await t.saver.flush();
  expect(t.state).toHaveBeenLastCalledWith("saved", "");
  t.saver.dispose();
});

it("keeps a local copy on hide and while saving fails, and clears it after a save", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("skipped", "too large"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.change("hidden");
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.backup).toHaveBeenCalledWith(expect.objectContaining({ title: "hidden" }));
  expect(t.save.mock.calls[0]?.[0]?.keepalive).toBe(true);
  // keepaliveの上限で送らなかったときは、通常の予定で送り直す。
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(2);
  expect(t.save.mock.calls[1]?.[0]?.keepalive).toBe(false);
  expect(t.backup).toHaveBeenLastCalledWith(null);
  t.saver.dispose();
});

it("waits for the connection and resumes when it returns", async () => {
  const t = setup();
  t.online(false);
  t.change("offline");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(t.save).not.toHaveBeenCalled();
  expect(t.state).toHaveBeenLastCalledWith("error", expect.stringContaining("オフライン"));
  t.online(true);
  t.saver.resume(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).toHaveBeenCalledOnce();
  t.saver.dispose();
});

it("accepts the server-assigned first publication date without creating another draft", async () => {
  vi.useFakeTimers();
  let draft = { ...initial };
  const save = vi.fn(async () => ({
    ...result,
    status: "published" as const,
    hasDraft: false,
    publishedAt: "2026-09-30T06:00:00Z",
  }));
  const saver = createDraftAutosaver({
    initial,
    read: () => draft,
    busy: () => false,
    save,
    state: () => {},
    saved: (r) => {
      draft = { ...draft, publishedAt: r.publishedAt!.slice(0, 10) };
      saver.touch();
    },
  });
  await saver.flush("publish");
  expect(saver.dirty()).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(save).toHaveBeenCalledOnce();
  saver.dispose();
});

it("sends at most one keepalive per send gap when the page is hidden repeatedly", async () => {
  const t = setup();
  t.change("a");
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).toHaveBeenCalledTimes(1);
  // タブを何度も切り替えても、送信の間隔内は端末の写しだけを書く。
  for (const title of ["b", "c", "d"]) {
    await vi.advanceTimersByTimeAsync(1_000);
    t.change(title);
    t.saver.leave();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(t.save).toHaveBeenCalledTimes(1);
  expect(t.backup).toHaveBeenCalledWith(expect.objectContaining({ title: "d" }));
  // 間隔が明ければ通常の予定で最新を1回送る。
  await vi.advanceTimersByTimeAsync(10_000);
  expect(t.sentTitles()).toEqual(["a", "d"]);
  t.saver.dispose();
});

it("does not send on hide while composing or after the server rejected the input", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new SaveFailure("invalid", "入力が不正です"))
    .mockResolvedValue(result);
  const t = setup(save);
  t.composing(true);
  t.change("変換中");
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).not.toHaveBeenCalled();
  t.composing(false);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(t.save).toHaveBeenCalledTimes(1);
  // 入力不正は次の入力まで、ページを隠しても再送しない。
  await vi.advanceTimersByTimeAsync(20_000);
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.save).toHaveBeenCalledTimes(1);
  t.saver.dispose();
});

it("respects Retry-After received while an unload save is queued", async () => {
  const m = manual();
  const t = setup(m.save);
  t.change("first edit");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.idle);
  t.change("later edit");
  t.saver.leave("unload");
  m.reject(new SaveFailure("rate-limited", "busy", 60_000));
  await vi.advanceTimersByTimeAsync(59_999);
  expect(t.save).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(t.sentTitles()).toEqual(["first edit", "later edit"]);
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  t.saver.dispose();
});

it("sends only one queued keepalive for repeated unload events", async () => {
  const m = manual();
  const t = setup(m.save);
  t.change("first edit");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.idle);
  t.change("later edit");
  t.saver.leave("unload");
  t.saver.leave("unload");
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.sentTitles()).toEqual(["first edit", "later edit"]);
  expect(t.save.mock.calls[1]?.[0]?.keepalive).toBe(true);
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  t.saver.dispose();
});

it("saves the captured editor body after the controller is gone during navigation", async () => {
  vi.useFakeTimers();
  const m = manual();
  const draft = (text: string): DraftSnapshot => ({
    ...initial,
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  });
  let current = draft("first edit");
  let mounted = true;
  const save = vi.fn(m.save);
  const backup = vi.fn();
  const saver = createDraftAutosaver({
    initial,
    read: () => (mounted ? current : initial),
    busy: () => false,
    save,
    backup,
    state() {},
    saved() {},
  });
  saver.touch();
  await vi.advanceTimersByTimeAsync(AUTOSAVE_TIMING.idle);
  current = draft("latest editor body");
  const latest = draft("latest editor body");
  saver.touch();
  saver.leave("unload");
  saver.dispose();
  mounted = false;
  // Mutating the old reader result cannot affect its queued copy.
  current.body.content = [];
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(save.mock.calls[1]?.[0]).toMatchObject({ draft: latest, keepalive: true });
  expect(backup).not.toHaveBeenLastCalledWith(null);
  m.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(backup).toHaveBeenLastCalledWith(null);
});

it("shows saving while Done waits for a keepalive save still in flight", async () => {
  const m = manual();
  const t = setup(m.save);
  t.change("hidden");
  t.saver.leave();
  await vi.advanceTimersByTimeAsync(0);
  const done = t.saver.flush();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.state).toHaveBeenLastCalledWith("saving", "");
  m.resolve();
  await done;
  expect(t.state).toHaveBeenLastCalledWith("saved", "");
  t.saver.dispose();
});
