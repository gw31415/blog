import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { sampleDocument } from "../src/content/sample-document.ts";
const quote = (value) =>
  value === null ? "NULL" : "'" + String(value).replaceAll("'", "''") + "'";
const now = "2026-09-24T00:00:00.000Z";
const id = "01K5D0C0MENT".padEnd(25, "0") + "1";
const values = [
  id,
  "document-showcase",
  "draft",
  "文書のすべてを確かめる長い観察ノート",
  "文字・構造・数式・図を保存する",
  "文書仕様の全コンポーネントを収録した、編集と保存のための長文サンプル。",
  JSON.stringify(["文書仕様", "Tiptap", "検証"]),
  now,
  now,
  null,
  JSON.stringify(sampleDocument),
];
const sql = `INSERT INTO posts(id,canonical_alias,status,title,subtitle,description,tags,created_at,updated_at,published_at,body_json) VALUES (${values.map(quote).join(",")});\n`;
writeFileSync("scripts/seed-document.sql", sql);
console.log(`Generated sample: ${JSON.stringify(sampleDocument).length} JSON characters`);

// cf d1 raw の --sql はファイル参照（@path）を読まないため、生成したSQLを文字列で渡す。
if (process.argv.includes("--apply")) {
  const result = spawnSync(
    "cf",
    [
      "d1",
      "raw",
      "74e71308-26ca-42d5-b319-6100b7823b4f",
      "--local",
      "--persist-to",
      process.env.BLOG_LOCAL_STATE || ".cache/webmcp-test",
      "--sql",
      sql,
    ],
    { stdio: "inherit" },
  );
  process.exitCode = result.status ?? 1;
}
