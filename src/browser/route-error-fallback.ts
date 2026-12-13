/**
 * Client navigation fetches a route's loader data. When a loader throws a ServerError
 * (a missing article, a 403), the data endpoint answers 200 with the error inside the
 * envelope, the router rethrows it, and nobody renders it: the URL changes while the
 * old page stays. A full document load of the same URL lets the server render the
 * error page with the real status. Working links keep their SPA navigation.
 */
const RELOADED_KEY = "blog:route-error-reload";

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

/** Reload once per URL: if the document load throws the same way, do not loop. */
function reloadOnServerError(error: unknown) {
  if (!isServerError(error)) return;
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === location.href) return;
    sessionStorage.setItem(RELOADED_KEY, location.href);
  } catch {
    /* Storage is optional; the document load below does not run client navigation. */
  }
  location.reload();
}

const onError = (event: ErrorEvent) => reloadOnServerError(event.error);
const onRejection = (event: PromiseRejectionEvent) => reloadOnServerError(event.reason);

export function installRouteErrorFallback(): () => void {
  // The guard only has to outlive the reload it caused.
  const timer = setTimeout(() => {
    try {
      sessionStorage.removeItem(RELOADED_KEY);
    } catch {
      /* Optional. */
    }
  }, 5000);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
