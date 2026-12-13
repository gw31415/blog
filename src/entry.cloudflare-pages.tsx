import {
  createQwikRouter,
  type PlatformCloudflarePages,
} from "@qwik.dev/router/middleware/cloudflare-pages";
import render from "./entry.ssr";
import { discoveryPaths } from "./webmcp/discovery";

declare global {
  type QwikRouterPlatform = PlatformCloudflarePages & { env: Env };
}

const router = createQwikRouter({ render });
export const fetch: typeof router = (request, ...args) => {
  const url = new URL(request.url);
  // Qwik deliberately skips /.well-known before running route handlers.
  if (url.pathname === discoveryPaths.catalog) {
    url.pathname = "/ai-catalog.json";
    request = new Request(url, request);
  }
  // scripts/finalize-worker.mjs removes the prerendered 404.html, but the static-path list the
  // router was built with still names it: the asset binding would answer with an empty 404.
  // Render the 404 page for it instead.
  if (url.pathname === "/404.html") {
    url.pathname = "/404";
    request = new Request(url, request);
  }
  return router(request, ...args);
};

export async function scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
  ctx.waitUntil((await import("./server/media")).collectMedia(env.DB, env.IMAGES));
}
