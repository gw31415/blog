/** Copy for the 404 and thrown-error pages. Chosen by kind and status only, never by path. */
export type HttpErrorKind = "not-found" | "thrown";

export type HttpErrorCopy = {
  title: string;
  lead: string;
  /** Show the return-to-sender stamp (404 cases only). */
  stamp: boolean;
  /** Muted "HTTP 404" line, shown for every status. */
  statusLine: string;
  /** The thrown message, when it says more than the router default (4xx other than 404 only). */
  detail?: string;
};

const ROUTER_DEFAULT_MESSAGE = "Server Error";

function page(
  title: string,
  lead: string,
  status: number,
  extra: Partial<Pick<HttpErrorCopy, "stamp" | "detail">> = {},
): HttpErrorCopy {
  return {
    title,
    lead,
    stamp: false,
    statusLine: `HTTP ${status}`,
    ...extra,
  };
}

export function errorPageCopy(
  kind: HttpErrorKind,
  status: number,
  message?: unknown,
): HttpErrorCopy {
  if (kind === "not-found")
    return page(
      "ページが見つかりません",
      "URLが間違っているか、ページが移動・削除された可能性があります。",
      404,
      { stamp: true },
    );
  // Only blog/[id] (and its .md branch) throws 404 today: a missing article.
  if (status === 404)
    return page(
      "記事が見つかりません",
      "URLが間違っているか、記事が削除されたか、非公開になった可能性があります。",
      404,
      { stamp: true },
    );
  const thrown = typeof message === "string" ? message.trim() : "";
  // The thrown text is written for logs and API clients: end it like the sentences around it.
  const detail =
    thrown && thrown !== ROUTER_DEFAULT_MESSAGE
      ? /[。.!?！？]$/.test(thrown)
        ? thrown
        : `${thrown}。`
      : undefined;
  if (status === 403)
    return page("このページは表示できません", "閲覧に権限が必要なページです。", status, { detail });
  if (status === 400)
    return page("リクエストを処理できません", "URLの指定に誤りがある可能性があります。", status, {
      detail,
    });
  // No route throws a 5xx ServerError today; this is the fallback for one that may later.
  // Its message is internal wording, so it is not printed.
  if (status >= 500)
    return page("一時的に表示できません", "時間をおいて、もう一度お試しください。", status);
  return page("リクエストを処理できません", "このリクエストは処理できませんでした。", status, {
    detail,
  });
}
