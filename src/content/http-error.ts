/** Copy for the 404 and thrown-error pages. Chosen by kind and status only, never by path. */
export type HttpErrorKind = "not-found" | "thrown";

export type HttpErrorCopy = {
  title: string;
  lead: string;
  /** Show the return-to-sender stamp (404 cases only). */
  stamp: boolean;
  /** Muted "HTTP 403" line for statuses that are not 404. */
  statusLine?: string;
  /** The thrown message, when it says more than the router default. */
  detail?: string;
  /** Offer a reload link (5xx). */
  reload: boolean;
};

const ROUTER_DEFAULT_MESSAGE = "Server Error";

export function errorPageCopy(
  kind: HttpErrorKind,
  status: number,
  message?: unknown,
): HttpErrorCopy {
  if (kind === "not-found" || status === 404) {
    return kind === "not-found"
      ? {
          title: "ページが見つかりません",
          lead: "お探しのページは見つかりませんでした。URLが変わったか、ページがなくなった可能性があります。",
          stamp: true,
          reload: false,
        }
      : {
          title: "記事が見つかりません",
          lead: "この記事は公開を終えたか、URLが変わった可能性があります。記事一覧から探してみてください。",
          stamp: true,
          reload: false,
        };
  }
  const detail =
    typeof message === "string" && message.trim() && message !== ROUTER_DEFAULT_MESSAGE
      ? message
      : undefined;
  const statusLine = `HTTP ${status}`;
  if (status === 403)
    return {
      title: "このページは表示できません",
      lead: "閲覧する権限がありません。",
      stamp: false,
      statusLine,
      detail,
      reload: false,
    };
  if (status >= 500)
    return {
      title: "一時的に表示できません",
      lead: "時間をおいて、もう一度お試しください。",
      stamp: false,
      statusLine,
      detail,
      reload: true,
    };
  return {
    title: "リクエストを処理できません",
    lead: "URLの指定に誤りがある可能性があります。",
    stamp: false,
    statusLine,
    detail,
    reload: false,
  };
}

/** First sentence of the lead, for the meta description. */
export function firstSentence(text: string): string {
  const end = text.indexOf("。");
  return end === -1 ? text : text.slice(0, end + 1);
}
