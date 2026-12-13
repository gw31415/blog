import { isRecord } from "../../content/record";
import { SaveFailure, type SaveResult } from "./draft-autosave";

/** keepalive の要求本文はブラウザー全体で64KiBまで。余裕を残して送るかを決める。 */
export const KEEPALIVE_LIMIT = 60_000;
const TIMEOUT = 45_000;
/** ページを隠すときの保存。戻ってきた「完了」がこの応答を長く待たないよう短くする。 */
const KEEPALIVE_TIMEOUT = 15_000;

/** サーバーが生成物を保持している描画キー。以後の保存ではキーだけを送る。 */
export const acceptedRenderKeys = new Set<string>();

/** Retry-After（秒数またはHTTP日付）をミリ秒にする。 */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

const BLOCKED =
  "サーバーが保存を受け付けていません（アクセスが制限されている可能性があります）。自動保存を一時停止しました。入力はこのページと端末に残っています。";
const NETWORK = "通信できませんでした。入力はこのページと端末に残っています。自動で再試行します。";
const BUSY = "サーバーが混雑しています。しばらく待ってから自動で再試行します。";
const AUTH =
  "ログインの有効期限が切れました。ログインし直してから「再試行」を押してください。入力はこのページと端末に残っています。";

/**
 * 応答を種類に分ける。JSONでない応答はCloudflareの遮断・チャレンジ・エラーページとみなし、
 * 本文を読まずに自動保存を止めさせる。
 */
export async function readSaveResponse(response: Response): Promise<SaveResult> {
  // ログインのリダイレクト（Cloudflare Accessの期限切れ等）は追わずに、ログインし直しとして扱う。
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400))
    throw new SaveFailure("auth", AUTH);
  const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
  const type = response.headers.get("Content-Type") ?? "";
  let data: unknown;
  if (/\bjson\b/i.test(type) && !response.headers.has("cf-mitigated")) {
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
  } else void response.body?.cancel().catch(() => {});
  if (!isRecord(data)) throw new SaveFailure("blocked", BLOCKED, retryAfter);
  const message = typeof data.message === "string" && data.message ? data.message : undefined;
  if (!response.ok) {
    const status = response.status;
    // 送信元の拒否はログインし直しても直らない。次の入力まで再送しない。
    if (status === 403 && data.code === "ORIGIN")
      throw new SaveFailure("invalid", message ?? "送信元が不正です");
    if (status === 401 || status === 403) throw new SaveFailure("auth", AUTH);
    if (status === 409)
      throw new SaveFailure(
        "conflict",
        message?.startsWith("CONFLICT:")
          ? message
          : `CONFLICT: ${message ?? "記事が変更されています"}`,
      );
    if (status === 413)
      throw new SaveFailure("too-large", message ?? "記事が大きすぎるため保存できません。");
    if (status === 429 || status === 503)
      throw new SaveFailure("rate-limited", message ?? BUSY, retryAfter);
    if (status >= 500)
      throw new SaveFailure("server", message ?? "保存できませんでした。", retryAfter);
    throw new SaveFailure("invalid", message ?? "保存できませんでした。");
  }
  if (
    typeof data.version !== "string" ||
    (data.status !== "draft" && data.status !== "published") ||
    typeof data.hasDraft !== "boolean"
  )
    throw new SaveFailure("blocked", BLOCKED, retryAfter);
  return {
    version: data.version,
    status: data.status,
    hasDraft: data.hasDraft,
    publishedAt: typeof data.publishedAt === "string" ? data.publishedAt : null,
    saveId: typeof data.saveId === "string" ? data.saveId : undefined,
    renderKeys: Array.isArray(data.renderKeys)
      ? data.renderKeys.filter((key): key is string => typeof key === "string")
      : undefined,
    replayed: data.replayed === true,
  };
}

/** 下書き保存の要求を送り、失敗を SaveFailure に分類する。 */
export async function sendDraftSave(
  url: string,
  payload: Record<string, unknown>,
  keepalive: boolean,
  fetcher: typeof fetch = fetch,
): Promise<SaveResult> {
  const body = JSON.stringify(payload);
  if (keepalive && new Blob([body]).size > KEEPALIVE_LIMIT)
    throw new SaveFailure("skipped", "keepaliveの上限を超えるため送りませんでした。");
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      credentials: "same-origin",
      keepalive,
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(keepalive ? KEEPALIVE_TIMEOUT : TIMEOUT),
    });
  } catch {
    throw new SaveFailure("network", NETWORK);
  }
  return readSaveResponse(response);
}

/** 受理済みの描画キーを応答に合わせる。送ったのに返らなかったキーは次に生成物を送る。 */
export function rememberRenderKeys(sent: string[], accepted: string[] | undefined) {
  if (!accepted) return;
  const ready = new Set(accepted);
  for (const key of sent) if (!ready.has(key)) acceptedRenderKeys.delete(key);
  for (const key of ready) acceptedRenderKeys.add(key);
}
