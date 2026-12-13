/**
 * Client navigation fetches a route's loader data. When a loader throws a ServerError
 * (a missing article, a 403), the data endpoint answers 200 with the error inside the
 * envelope, the router rethrows it, and nobody renders it: the address changes while the
 * old page stays (or, in a production build, the page goes blank). A full document load
 * of the same URL lets the server render the error page with the real status. Working
 * links keep their SPA navigation.
 *
 * Only an error that follows a client navigation to the current address counts: the router
 * moves the address (pushState, or popstate for Back/Forward) before it fetches the data.
 * Any other unhandled ServerError, such as a failed `server$` call, is left alone. No state
 * survives the reload, so a document that fails the same way cannot loop: it does not
 * navigate on the client.
 */
const NAVIGATION_WINDOW_MS = 30_000;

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
  const markNavigation = () => {
    started = { href: location.href, at: Date.now() };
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
    if (history.pushState === watchedPushState) history.pushState = pushState;
    window.removeEventListener("popstate", markNavigation);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
