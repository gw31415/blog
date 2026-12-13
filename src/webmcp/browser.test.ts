import { afterEach, expect, it, vi } from "vite-plus/test";
import { isRecord } from "../content/record";
import {
  registerSiteTools,
  registerTools,
  remote,
  responseText,
  setEditorBridge,
  type ModelContext,
  type RegisteredTool,
} from "./browser";
import { catalog } from "./catalog";
it("unregisters both signal-based and legacy tools and rejects stale callbacks", async () => {
  for (const legacy of [true, false]) {
    const tools = new Map<string, RegisteredTool>();
    const context: ModelContext = {
      registerTool(tool, options) {
        tools.set(tool.name, tool);
        if (!legacy) options?.signal.addEventListener("abort", () => tools.delete(tool.name));
      },
      ...(legacy
        ? {
            unregisterTool(name: string) {
              tools.delete(name);
            },
          }
        : {}),
    };
    let calls = 0;
    const dispose = registerTools(
      catalog.filter((tool) => tool.name === "search_posts"),
      async () => ++calls,
      context,
    );
    const tool = tools.get("search_posts")!;
    expect(await tool.execute({})).toEqual({ ok: true, data: 1 });
    dispose();
    expect(tools.size).toBe(0);
    expect(await tool.execute({})).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
    expect(calls).toBe(1);
  }
});
it("rejects concurrent operations and propagates lifecycle cancellation", async () => {
  let tool: RegisteredTool | undefined,
    release: (() => void) | undefined,
    signal: AbortSignal | undefined;
  const context: ModelContext = {
    registerTool(value) {
      tool = value;
    },
  };
  const dispose = registerTools(
    catalog.slice(0, 1),
    async (_name, _input, activeSignal) => {
      signal = activeSignal;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return "done";
    },
    context,
  );
  const pending = tool!.execute({});
  expect(await tool!.execute({})).toMatchObject({ ok: false, error: { code: "BUSY" } });
  dispose();
  expect(signal?.aborted).toBe(true);
  release?.();
  await pending;
});

afterEach(() => vi.unstubAllGlobals());
it.each([null, [], { ok: "true", data: {} }, { ok: true, data: [] }, { ok: true }])(
  "rejects malformed remote responses %j",
  async (value) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(value)),
    );
    await expect(remote("get_post", { identifier: "post" })).rejects.toThrow("応答");
  },
);
it("validates remote data and preserves server error codes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ok: true, data: { url: "/blog/post" } })),
  );
  const data = await remote("get_post", { identifier: "post" });
  expect(responseText(data, "url")).toBe("/blog/post");
  expect(() => responseText(data, "version")).toThrow("version");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { ok: false, error: { code: "CONFLICT", message: "changed" } },
        { status: 409 },
      ),
    ),
  );
  await expect(remote("save_post", {})).rejects.toMatchObject({
    code: "CONFLICT",
    message: "changed",
  });
});
/** 登録アダプターと confirm を偽装し、サーバーへの要求を名前と入力で記録する。 */
function siteTools(responses: Record<string, unknown>, confirm: (message: string) => boolean) {
  const tools = new Map<string, RegisteredTool>();
  const calls: { name: string; input: unknown }[] = [];
  const page = { pathname: "/", mount: null as { dataset: { webmcpArticleId?: string } } | null };
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === "[data-editor-mount]" ? page.mount : null),
    modelContext: {
      registerTool(tool: RegisteredTool) {
        tools.set(tool.name, tool);
      },
    },
  });
  vi.stubGlobal("window", { confirm, location: page });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, { body }: { body: string }) => {
      const request: unknown = JSON.parse(body);
      if (!isRecord(request) || typeof request.name !== "string")
        throw new Error("リクエストの形式が不正です");
      calls.push({ name: request.name, input: request.input });
      return Response.json({ ok: true, data: responses[request.name] });
    }),
  );
  const navigate = vi.fn(async () => {});
  registerSiteTools(true, navigate);
  return { tool: (name: string) => tools.get(name)!, calls, navigate, page };
}
const versionedInput = { identifier: "post", expectedVersion: "v1" };
it("confirms publish_saved_post with the saved title once the version matches", async () => {
  const confirm = vi.fn(() => true);
  const { tool, calls, navigate } = siteTools(
    {
      get_draft: { id: "POST", title: "題名", version: "v1" },
      publish_saved_post: { status: "published" },
    },
    confirm,
  );
  expect(await tool("publish_saved_post").execute(versionedInput)).toEqual({
    ok: true,
    data: { status: "published" },
  });
  expect(calls).toEqual([
    { name: "get_draft", input: { identifier: "post" } },
    { name: "publish_saved_post", input: { ...versionedInput, identifier: "POST" } },
  ]);
  expect(confirm).toHaveBeenCalledExactlyOnceWith("「題名」を公開します。よろしいですか？");
  expect(navigate).not.toHaveBeenCalled();
});
it.each([
  ["a stale version", "v2", true, false, "CONFLICT", "記事が変更されています。再取得してください"],
  ["a declined confirmation", "v1", false, true, "CANCELLED", "操作をキャンセルしました"],
] as const)(
  "stops publish_saved_post on %s before publishing",
  async (_, version, accepted, prompted, code, message) => {
    const confirm = vi.fn(() => accepted);
    const { tool, calls } = siteTools(
      { get_draft: { id: "POST", title: "題名", version } },
      confirm,
    );
    expect(await tool("publish_saved_post").execute(versionedInput)).toMatchObject({
      ok: false,
      error: { code, message },
    });
    expect(calls.map(({ name }) => name)).toEqual(["get_draft"]);
    // 版が変わっている場合は確認を出さず、利用者が断った場合だけ出ている。
    expect(confirm.mock.calls).toEqual(
      prompted ? [["「題名」を公開します。よろしいですか？"]] : [],
    );
  },
);
it("saves drafts without a confirmation", async () => {
  const confirm = vi.fn(() => true);
  const { tool, calls } = siteTools({ save_draft: { status: "draft" } }, confirm);
  expect(await tool("save_draft").execute(versionedInput)).toMatchObject({ ok: true });
  expect(calls).toEqual([{ name: "save_draft", input: versionedInput }]);
  expect(confirm).not.toHaveBeenCalled();
});
it.each([
  ["viewing", { editing: false, dirty: false }],
  ["editing", { editing: true, dirty: false }],
  ["holding unsaved changes", { editing: false, dirty: true }],
])("refuses save_draft for the post the editor is %s", async (_, state) => {
  const confirm = vi.fn(() => true);
  const { tool, calls } = siteTools(
    { get_draft: { id: "POST", version: "v1" }, save_draft: { status: "draft" } },
    confirm,
  );
  const disconnect = setEditorBridge({
    dirty: () => state.dirty,
    editing: () => state.editing,
    postId: () => "POST",
  });
  try {
    // 開いている記事は編集画面の版が古くならないように断る。
    expect(await tool("save_draft").execute(versionedInput)).toMatchObject({
      ok: false,
      error: { code: "BUSY" },
    });
    expect(calls).toEqual([{ name: "get_draft", input: { identifier: "post" } }]);
  } finally {
    disconnect();
  }
});
it("saves another post while the editor is open", async () => {
  const { tool, calls } = siteTools(
    { get_draft: { id: "OTHER", version: "v1" }, save_draft: { status: "draft" } },
    () => true,
  );
  const disconnect = setEditorBridge({
    dirty: () => true,
    editing: () => true,
    postId: () => "POST",
  });
  try {
    expect(await tool("save_draft").execute(versionedInput)).toMatchObject({ ok: true });
    expect(calls.map(({ name }) => name)).toEqual(["get_draft", "save_draft"]);
  } finally {
    disconnect();
  }
});

it.each(["save_draft", "publish_saved_post"])(
  "checks the current editor after the %s lookup",
  async (name) => {
    const confirm = vi.fn(() => true);
    const { tool, calls } = siteTools(
      { get_draft: { id: "POST", title: "題", version: "v1" } },
      confirm,
    );
    const leave = setEditorBridge({
      dirty: () => false,
      editing: () => false,
      postId: () => "OTHER",
    });
    const pending = tool(name).execute(versionedInput);
    leave();
    const disconnect = setEditorBridge({
      dirty: () => false,
      editing: () => false,
      postId: () => "POST",
    });
    try {
      expect(await pending).toMatchObject({ ok: false, error: { code: "BUSY" } });
      expect(calls.map((call) => call.name)).toEqual(["get_draft"]);
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      disconnect();
    }
  },
);
it("checks unsaved edits again before publishing", async () => {
  let dirty = false;
  const { tool, calls } = siteTools(
    { get_draft: { id: "OTHER", title: "題", version: "v1" } },
    () => {
      dirty = true;
      return true;
    },
  );
  const disconnect = setEditorBridge({
    dirty: () => dirty,
    editing: () => true,
    postId: () => "POST",
  });
  try {
    expect(await tool("publish_saved_post").execute(versionedInput)).toMatchObject({
      ok: false,
      error: { code: "UNSAVED_CHANGES" },
    });
    expect(calls.map((call) => call.name)).toEqual(["get_draft"]);
  } finally {
    disconnect();
  }
});
it("publishes another article while a clean editor is open", async () => {
  const { tool, calls } = siteTools(
    {
      get_draft: { id: "OTHER", title: "題", version: "v1" },
      publish_saved_post: { status: "published" },
    },
    () => true,
  );
  const disconnect = setEditorBridge({
    dirty: () => false,
    editing: () => true,
    postId: () => "POST",
  });
  try {
    expect(await tool("publish_saved_post").execute(versionedInput)).toMatchObject({ ok: true });
    expect(calls.at(-1)).toEqual({
      name: "publish_saved_post",
      input: { ...versionedInput, identifier: "OTHER" },
    });
  } finally {
    disconnect();
  }
});

it("checks the mounted article again when publication confirmation returns", async () => {
  let id = "OTHER";
  const { tool, calls } = siteTools(
    { get_draft: { id: "POST", title: "題", version: "v1" } },
    () => {
      id = "POST";
      return true;
    },
  );
  const leave = setEditorBridge({ dirty: () => false, editing: () => false, postId: () => id });
  try {
    expect(await tool("publish_saved_post").execute(versionedInput)).toMatchObject({
      ok: false,
      error: { code: "BUSY" },
    });
    expect(calls.map((call) => call.name)).toEqual(["get_draft"]);
  } finally {
    leave();
  }
});

it.each(["save_draft", "publish_saved_post"])(
  "holds %s until the mounted article is known and different, before bridge registration",
  async (name) => {
    const confirm = vi.fn(() => true);
    const { page, tool, calls } = siteTools(
      {
        get_draft: { id: "POST", title: "題", version: "v1" },
        [name]: { saved: true },
      },
      confirm,
    );
    page.pathname = "/blog/current-alias";
    const write = () => tool(name).execute(versionedInput);
    const busy = { ok: false, error: { code: "BUSY" } };
    expect(await write()).toMatchObject(busy);
    page.mount = { dataset: {} };
    expect(await write()).toMatchObject(busy);
    page.mount.dataset.webmcpArticleId = "POST";
    expect(await write()).toMatchObject(busy);
    expect(confirm).not.toHaveBeenCalled();
    expect(calls.map((call) => call.name)).toEqual(["get_draft"]);
    page.mount.dataset.webmcpArticleId = "OTHER";
    expect(await write()).toMatchObject({ ok: true });
    expect(calls.at(-1)).toEqual({ name, input: { ...versionedInput, identifier: "POST" } });
  },
);

it("reads the mount again after lookup and confirmation", async () => {
  const dataset = { webmcpArticleId: "OTHER" };
  const { page, tool, calls } = siteTools(
    {
      get_draft: { id: "POST", title: "題", version: "v1" },
    },
    () => {
      dataset.webmcpArticleId = "POST";
      return true;
    },
  );
  page.pathname = "/blog/article";
  page.mount = { dataset };
  const pending = tool("save_draft").execute(versionedInput);
  page.mount = null;
  expect(await pending).toMatchObject({ error: { code: "BUSY" } });
  page.mount = { dataset };
  expect(await tool("publish_saved_post").execute(versionedInput)).toMatchObject({
    error: { code: "BUSY" },
  });
  expect(calls.map((call) => call.name)).toEqual(["get_draft", "get_draft"]);
});
