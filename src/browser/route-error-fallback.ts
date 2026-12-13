/**
 * Client navigation fetches a route's loader data. When a loader throws a ServerError
 * (a missing article, a 403), the data endpoint answers 200 with the error inside the
 * envelope, the router rethrows it, and nobody renders it: the address changes while the
 * old page stays (or, in a production build, the page goes blank). A full document load
 * of the same URL lets the server render the error page with the real status. Working
 * links keep their SPA navigation.
 *
 * Only an error that arrives while a client navigation to the current address is still in
 * flight counts: the router moves the address (pushState, or popstate for Back/Forward)
 * before it fetches the data. The router reports "done" (not navigating, new url) even
 * when the loader failed, and leaks the error as a rejection just after that (measured:
 * same tick). So the layout calls `markNavigationSettled` on that report and the window
 * closes SETTLE_GRACE_MS later, unless the error has arrived by then. After that, any
 * other unhandled ServerError, such as a failed `server$` call or action, is left alone.
 * The time cap is a backstop for a navigation that never reports back. No state survives the reload, so a
 * document that fails the same way cannot loop: it does not navigate on the client.
 *
 * This leans on the router (2.0.0-beta.45) leaking a failed loader fetch as an unhandled
 * rejection. Test 7/7c in tests/layout/not-found.spec.ts are the guard for a router upgrade.
 */
const NAVIGATION_WINDOW_MS = 10_000;
const SETTLE_GRACE_MS = 1_500;

let settle: (() => void) | undefined;

/** The router says the navigation it started is over; errors after the grace period are not its. */
export function markNavigationSettled(): void {
  settle?.();
}

function isServerError(error: unknown): error is { status: number } {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    "data" in error &&
    typeof error.status === "number" &&
    error.status >= 400
  );
}

export function installRouteErrorFallback(): () => void {
  let started: { href: string; at: number } | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const markNavigation = () => {
    clearTimeout(settleTimer);
    started = { href: location.href, at: Date.now() };
  };
  settle = () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      started = undefined;
    }, SETTLE_GRACE_MS);
  };
  const pushState = Reflect.get<History, "pushState">(history, "pushState");
  const watchedPushState: History["pushState"] = function (this: History, ...args) {
    const result = pushState.apply(this, args);
    markNavigation();
    return result;
  };
  history.pushState = watchedPushState;

  const reloadOnFailedNavigation = (error: unknown) => {
    if (!isServerError(error) || !started) return;
    if (started.href !== location.href || Date.now() - started.at > NAVIGATION_WINDOW_MS) return;
    location.reload();
  };
  const onError = (event: ErrorEvent) => reloadOnFailedNavigation(event.error);
  const onRejection = (event: PromiseRejectionEvent) => reloadOnFailedNavigation(event.reason);
  window.addEventListener("popstate", markNavigation);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    settle = undefined;
    clearTimeout(settleTimer);
    if (history.pushState === watchedPushState) history.pushState = pushState;
    window.removeEventListener("popstate", markNavigation);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
