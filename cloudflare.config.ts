import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "blog",
    compatibilityDate: "2026-09-04",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./dist/_worker.js",
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: false,
    },
    domains: ["amas.dev"],
    triggers: [
      triggers.scheduled({
        schedule: "17 * * * *",
      }),
    ],
    env: {
      ACCESS_TEAM_DOMAIN: bindings.text("https://gw31415.cloudflareaccess.com"),
      ACCESS_AUD: bindings.text("982d5073afdd4f4ba9be453e7917dabdb1499f5e6102184fa400af1c445c743c"),
      // /mcp 用 Access アプリの Application Audience (AUD)。
      // 空の場合はサービストークン経路が無効になり、公開読み取りと /auth/login のセッションだけが動く。
      MCP_ACCESS_AUD: bindings.text(
        "ea75ec870145bbf3ad728dc075f2f3b894463cbc37e20fa36675761cc1d9d971",
      ),
      // 認証済みアイデンティティ（email またはサービストークンの Client ID）へのスコープ対応付け。
      // JSON配列 [{ "identity": "...", "scopes": ["draft-write"] }]。秘密は含まない。
      MCP_ACCESS_SCOPES: bindings.text(
        '[{"identity":"f4586339670ce64156dcbb0eed96a8e3.access","scopes":["draft-write"]}]',
      ),
      DB: bindings.d1({
        name: "blog-posts",
        id: "74e71308-26ca-42d5-b319-6100b7823b4f",
        dev: {
          remote: false,
        },
      }),
      IMAGES: bindings.r2({
        name: "blog-images",
        dev: {
          remote: false,
        },
      }),
      ASSETS: bindings.assets(),
    },
  },
});
