import { rm, writeFile } from "node:fs/promises";
// The Pages adapter only emits fetch; Workers also needs the scheduled handler.
await writeFile(
  "dist/_worker.js",
  'import { fetch, scheduled } from "../server/entry.cloudflare-pages"; export default { fetch, scheduled };\n',
);
// The adapter prerenders routes/404.tsx to dist/404.html, which the asset binding would serve
// at /404 with status 200 (a soft 404 with a placeholder canonical). The Worker renders the
// page itself with the real status, so the static copy is not shipped.
await rm("dist/404.html", { force: true });
