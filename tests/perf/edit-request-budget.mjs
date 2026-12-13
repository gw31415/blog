// 長い記事を約3分間、人の速さで編集し、その間のリクエストを種類ごとに数える。
// 使い方: devを起動したうえで
//   BLOG_TEST_URL=http://127.0.0.1:4173 node tests/perf/edit-request-budget.mjs [秒数]
// CHROMIUM_PATH で使うChromiumを指定できる。保存が毎分 BUDGET_PER_MINUTE（既定6）回を超えるか、
// 「完了」で閉じられないか、編集が保存されなければ終了コード1で終わる。本番やCloudflareには接続しない。
import { chromium } from "@playwright/test";

const base = process.env.BLOG_TEST_URL ?? "http://127.0.0.1:4173";
const seconds = Number(process.argv[2] ?? 180);
const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addCookies([{ name: "blog_dev_manager", value: "1", url: base }]);
const page = await context.newPage();
const api = async (name, input) => {
  const response = await page.request.post(`${base}/api/webmcp`, {
    headers: { Origin: base },
    data: { name, input },
  });
  const payload = await response.json();
  if (!payload.ok) throw new Error(JSON.stringify(payload));
  return payload.data;
};

// 約120段落・見出し付きの長い下書きを通常の保存APIで作る。
const { id } = await api("create_draft", { requestId: `request-budget-${Date.now()}` });
const sentence =
  "紙の上で文章を組むとき、行の長さと字間の揃いは読みやすさを大きく左右する。墨の濃淡もまた、読む速さに影響する。";
const content = [];
for (let section = 0; section < 12; section++) {
  content.push({
    type: "heading",
    attrs: { level: 2 },
    content: [{ type: "text", text: `節 ${section + 1}` }],
  });
  for (let i = 0; i < 10; i++)
    content.push({ type: "paragraph", content: [{ type: "text", text: sentence.repeat(3) }] });
}
const current = await api("get_post", { identifier: id });
const seed = await page.request.post(`${base}/api/posts/${id}`, {
  headers: { Origin: base, "Content-Type": "application/json" },
  data: {
    formatVersion: 2,
    bodyFormat: "tiptap-json",
    contentSchemaVersion: 1,
    title: "リクエスト数の計測",
    subtitle: "",
    description: "",
    tags: [],
    publishedAt: "",
    alias: "",
    body: { type: "doc", content },
    intent: "save",
    expectedVersion: current.version,
    saveId: crypto.randomUUID(),
    recoverSaveIds: [],
    renderArtifacts: [],
  },
});
if (!seed.ok()) throw new Error(`seed ${seed.status()} ${await seed.text()}`);

const counts = new Map();
let recording = false;
page.on("request", (request) => {
  if (!recording) return;
  const url = new URL(request.url());
  if (url.origin !== new URL(base).origin) return;
  // dev のモジュール配信は本番では存在しないので別に数える。
  const dev =
    /^\/(@|node_modules|src\/|virtual:|build\/|__)/.test(url.pathname) ||
    url.pathname.endsWith(".js");
  const key = dev
    ? "dev-module"
    : `${request.method()} ${url.pathname.replace(id, ":id")}${url.search.includes("qfunc") ? "?qfunc" : ""}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
});

await page.goto(`${base}/blog/${id}?edit=1`);
await page.locator("article").first().waitFor();
await page.waitForSelector("article .ProseMirror[contenteditable=true]");
const editor = page.locator("article .ProseMirror");
const cdp = await context.newCDPSession(page);
await editor.locator("p").nth(40).click();
await page.keyboard.press("End");
recording = true;
const started = Date.now();
const wait = (ms) => page.waitForTimeout(ms);
const random = (min, max) => min + Math.random() * (max - min);
// かな入力の変換を、合成の更新と確定で模す。
async function compose(reading, result) {
  for (let i = 1; i <= reading.length; i++) {
    await cdp.send("Input.imeSetComposition", {
      text: reading.slice(0, i),
      selectionStart: i,
      selectionEnd: i,
    });
    await wait(random(90, 220));
  }
  await wait(random(300, 900));
  await cdp.send("Input.insertText", { text: result });
}
let typed = 0;
while (Date.now() - started < seconds * 1000) {
  const roll = Math.random();
  if (roll < 0.45) await compose("ぶんしょう", "文章");
  else if (roll < 0.7) {
    await page.keyboard.type("draft text ", { delay: random(80, 200) });
    typed += 11;
  } else if (roll < 0.8) await page.keyboard.press("Backspace");
  else if (roll < 0.86) {
    await page.keyboard.press("Enter");
    await compose("あたらしいだんらく", "新しい段落");
  } else if (roll < 0.95) await wait(random(2_000, 6_000));
  else await wait(random(8_000, 15_000));
  typed += 1;
}
recording = false;
const elapsed = (Date.now() - started) / 1000;
const posts = counts.get("POST /api/posts/:id") ?? 0;
console.log(
  JSON.stringify(
    {
      seconds: Math.round(elapsed),
      actions: typed,
      postsPerMinute: +(posts / (elapsed / 60)).toFixed(2),
      counts: Object.fromEntries([...counts].toSorted(([a], [b]) => a.localeCompare(b))),
    },
    null,
    2,
  ),
);
// 「完了」は保存して閲覧に戻る。戻れなければ理由を出す。
await page
  .locator(".article-header-edit, .article-sticky-edit")
  .filter({ visible: true })
  .first()
  .click();
const closed = await page
  .waitForSelector("[data-editor-mode=view]", { state: "attached", timeout: 20_000 })
  .then(
    () => true,
    () => false,
  );
const status = await page.evaluate(() => ({
  save: document.querySelector(".article-topbar [data-save-status]")?.textContent,
  error: document.querySelector(".editor-error")?.textContent,
  mode: document.querySelector("[data-editor-mode]")?.getAttribute("data-editor-mode"),
}));
const saved = await api("get_post", { identifier: id });
const ok = JSON.stringify(saved.body).includes("文章");
console.log(JSON.stringify({ doneClosedEditor: closed, status, savedBodyHasEdits: ok }));
// 編集中の保存は毎分数回まで（BUDGET_PER_MINUTE で変更）。超えたら失敗にする。
const budget = Number(process.env.BUDGET_PER_MINUTE ?? 6);
const perMinute = (counts.get("POST /api/posts/:id") ?? 0) / (elapsed / 60);
if (perMinute > budget || !closed || !ok) {
  console.error(`budget exceeded or edit lost: ${perMinute.toFixed(2)}/min (budget ${budget})`);
  process.exitCode = 1;
}
await api("delete_post", { identifier: id, expectedVersion: saved.version });
await browser.close();
