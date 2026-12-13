import { WebMcpTools } from "~/components/molecules/webmcp-tools";
import { canManagePosts } from "~/server/access";
import { component$, Slot, useVisibleTask$ } from "@qwik.dev/core";
import { installRouteErrorFallback, markNavigationSettled } from "~/browser/route-error-fallback";
import { routeLoader$, useLocation } from "@qwik.dev/router";
import { DevManagerToggle } from "~/components/molecules/dev-manager-toggle";
import { DEV_MANAGER_COOKIE } from "~/dev/manager";

export const useDevManager = routeLoader$(
  ({ cookie }) => import.meta.env.BLOG_DEV_SERVER && cookie.get(DEV_MANAGER_COOKIE)?.value === "1",
);

export const useWebMcpManager = routeLoader$((event) => canManagePosts(event));

export default component$(() => {
  const enabled = useDevManager();
  const manager = useWebMcpManager();
  // Client navigation to a route whose loader throws would otherwise leave the old page.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(({ cleanup }) => cleanup(installRouteErrorFallback()), {
    strategy: "document-ready",
  });
  // Once the router reports the navigation over, the fallback stops treating errors as its own.
  const location = useLocation();
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(
    ({ track }) => {
      if (!track(() => location.isNavigating)) markNavigationSettled();
    },
    { strategy: "document-ready" },
  );
  return (
    <>
      <Slot />
      <WebMcpTools manager={manager.value} />
      {import.meta.env.BLOG_DEV_SERVER && <DevManagerToggle enabled={enabled.value} />}
    </>
  );
});
