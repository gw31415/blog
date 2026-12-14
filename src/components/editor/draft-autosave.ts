import type { ArticleDraft } from "../../content/article";
import type { SaveIntent } from "../../server/posts";
import { normalizeDocument } from "../../content/document";

export type DraftSnapshot = ArticleDraft & { alias: string };
export type SaveResult = {
  version: string;
  status: "draft" | "published";
  hasDraft: boolean;
  publishedAt?: string | null;
  saveId?: string;
  renderKeys?: string[];
  replayed?: boolean;
  /** 描画生成物を送れなかった（keepalive等）。同じ内容をもう1回だけ通常の保存で送る。 */
  incomplete?: boolean;
};
/** 一つの保存試行。saveId は試行ごと、recoverSaveIds は結果を確認できなかった過去の試行。 */
export interface SaveRequest {
  draft: DraftSnapshot;
  intent: SaveIntent;
  keepalive: boolean;
  saveId: string;
  recoverSaveIds: string[];
}
/** auth はログインし直すまで自動保存を止めている状態。 */
export type AutosaveState = "saved" | "pending" | "saving" | "blocked" | "error" | "auth";

export type SaveFailureKind =
  | "conflict"
  | "auth"
  | "invalid"
  | "too-large"
  | "rate-limited"
  | "server"
  | "network"
  | "blocked"
  /** keepaliveの上限を超えたので送らなかった。 */
  | "skipped";
/** 保存の失敗。種類で再試行の扱いを決める。 */
export class SaveFailure extends Error {
  constructor(
    readonly kind: SaveFailureKind,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
  /** サーバーに届いて書き込まれた可能性があり、間隔を空けて自動で再試行する。 */
  get uncertain(): boolean {
    return (
      this.kind === "server" ||
      this.kind === "network" ||
      this.kind === "blocked" ||
      this.kind === "rate-limited"
    );
  }
}
export function toSaveFailure(error: unknown): SaveFailure {
  if (error instanceof SaveFailure) return error;
  const message = error instanceof Error ? error.message : "保存できませんでした。";
  if (message.startsWith("CONFLICT:")) return new SaveFailure("conflict", message);
  return new SaveFailure("invalid", message);
}

export const AUTOSAVE_TIMING = {
  /** 入力が止まってから送るまで。 */
  idle: 2_000,
  /** 送信の開始どうしの最小間隔。 */
  minGap: 10_000,
  /** 入力が続いても、最初の未保存の変更からこれ以内に送る。 */
  maxWait: 30_000,
  /** 5xx・通信失敗の再試行の初期間隔と上限。 */
  backoffBase: 5_000,
  backoffMax: 300_000,
  /** JSONでない応答（遮断・チャレンジ）の後、自動保存を止めておく初期間隔。 */
  blockedBase: 60_000,
  /** 保存できない間に端末へ写しを書く間隔。 */
  backupInterval: 15_000,
};
export type AutosaveTiming = typeof AUTOSAVE_TIMING;

export interface DraftAutosaver {
  /** 本文・メタデータが変わった。毎キー入力で呼んでよい。 */
  touch(): void;
  /** 変換の終了などで送信の予定を見直す。online は接続の回復で、通信失敗の待機を解く。 */
  resume(online?: boolean): void;
  /** 完了・公開・再試行。実行中の保存の後に、その成否にかかわらず自身で1回保存する。 */
  flush(intent?: SaveIntent, beforeCapture?: () => void): Promise<void>;
  /**
   * ページを隠す（hidden）・離れる（unload）。写しを書き、送れるならkeepaliveで送る。
   * 隠すだけなら送信の間隔を守る。離れるときは間隔を待たず、実行中の保存の後に1回送る。
   */
  leave(kind?: "hidden" | "unload"): void;
  contentFingerprint(): string;
  dirty(): boolean;
  dispose(): void;
}

function fingerprint(draft: DraftSnapshot): string {
  let body = draft.body;
  try {
    // Tiptap changes JSON key/mark order on mount; compare the stored document semantics.
    body = normalizeDocument(body);
  } catch {
    // Unfinished or invalid input must remain dirty and available for retry.
  }
  return JSON.stringify({ ...draft, body });
}

/** 保存される意味が同じか（Tiptapのキー順の違いを無視する）。 */
export function sameDraft(a: DraftSnapshot, b: DraftSnapshot): boolean {
  return fingerprint(a) === fingerprint(b);
}

/**
 * 記事1件の保存を一手に引き受ける。変更は単調増加の編集番号で数え、文書全体の比較は
 * 送る直前と dirty() の確認だけに限る。成功の応答は、送った時点の編集番号までを保存済みにする。
 */
// Non-secure LAN development does not provide randomUUID.
export function createSaveIdentifier() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function createDraftAutosaver(options: {
  initial: DraftSnapshot;
  read(): DraftSnapshot;
  /** 未確定のフォームや画像処理がある。 */
  busy(): boolean;
  composing?(): boolean;
  online?(): boolean;
  save(request: SaveRequest): Promise<SaveResult>;
  state(state: AutosaveState, message?: string): void;
  saved(result: SaveResult, intent: SaveIntent): void;
  /** 端末に未保存の写しを書く。null で消す。 */
  backup?(draft: DraftSnapshot | null): void;
  timing?: Partial<AutosaveTiming>;
  now?: () => number;
  random?: () => number;
  newSaveId?: () => string;
}): DraftAutosaver {
  const timing = { ...AUTOSAVE_TIMING, ...options.timing };
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? (() => Math.random());
  const newSaveId = options.newSaveId ?? createSaveIdentifier;
  let baseline: string | undefined = fingerprint(options.initial);
  let edits = 0;
  let confirmed = 0;
  /** 入力不正・容量超過を受けた編集番号。次の入力まで自動では送らない。 */
  let stalledAt = -1;
  let firstDirtyAt = 0;
  let lastEditAt = 0;
  let lastSendAt = Number.NEGATIVE_INFINITY;
  let retryAt = 0;
  let failures = 0;
  let failing = false;
  let lastFailure: SaveFailureKind | "offline" | undefined;
  let latched: "conflict" | "auth" | undefined;
  let latchedMessage = "";
  let inflight: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let lastBackupAt = Number.NEGATIVE_INFINITY;
  // 結果を確認できなかった試行。そのどれかが現在の版を作っていれば、次の保存は競合にならない。
  let uncertain: { id: string; edits: number; intent: SaveIntent }[] = [];
  let shown: [AutosaveState, string] = ["saved", ""];
  /** 端末に写しを書いた。部分的に保存できたときは写しを最新に書き直す。 */
  let backedUp = false;
  /** 生成物が欠けたまま受理された内容。同じ内容は1回だけ送り直す（送り直しを繰り返さない）。 */
  let incompleteRetried = "";
  /** 公開・非公開化が結果不明で終わった。下書きの保存が成功しても完了と示さない。 */
  let unfinished = "";

  const emit = (state: AutosaveState, message = "") => {
    if (shown[0] === state && shown[1] === message) return;
    shown = [state, message];
    options.state(state, message);
  };
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const markClean = () => {
    confirmed = edits;
    firstDirtyAt = 0;
    backedUp = false;
    options.backup?.(null);
  };
  const dirty = () => {
    if (edits === confirmed) return false;
    // 結果が未確定の保存がある間は、以前の基準と同じ本文でも保存済みとはいえない。
    if (inflight || uncertain.length > 0 || fingerprint(options.read()) !== baseline) return true;
    markClean();
    if (!latched && !unfinished) emit("saved");
    return false;
  };
  let backupTimer: ReturnType<typeof setTimeout> | undefined;
  const backup = (force: boolean) => {
    if (!options.backup || edits === confirmed || disposed) return;
    const wait = lastBackupAt + timing.backupInterval - now();
    if (!force && wait > 0) {
      // 間引いた分は、間隔が明けたときに最新の状態で書く。
      backupTimer ??= setTimeout(() => {
        backupTimer = undefined;
        backup(true);
      }, wait);
      return;
    }
    clearTimeout(backupTimer);
    backupTimer = undefined;
    lastBackupAt = now();
    backedUp = true;
    options.backup(options.read());
  };
  const backoff = (failure: SaveFailure) => {
    const base = failure.kind === "blocked" ? timing.blockedBase : timing.backoffBase;
    const span = Math.min(timing.backoffMax, base * 2 ** Math.min(failures - 1, 16));
    // 複数のタブ・端末が同じ時刻に揃わないよう、後半半分にゆらぎを入れる。
    const delay = span / 2 + (random() * span) / 2;
    return Math.max(delay, failure.retryAfterMs ?? 0);
  };
  const plan = () => {
    clear();
    if (disposed || latched || inflight || edits === confirmed || edits === stalledAt) return;
    const due = Math.max(
      Math.min(lastEditAt + timing.idle, firstDirtyAt + timing.maxWait),
      lastSendAt + timing.minGap,
      retryAt,
    );
    timer = setTimeout(fire, Math.max(0, due - now()));
  };
  /** フォーム・画像処理の終了を、表示を変えずに軽く確かめ続ける。 */
  const watchBusy = () => {
    clear();
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed || inflight) return;
      if (options.busy()) {
        backup(false);
        watchBusy();
        return;
      }
      failing = false;
      emit(edits === confirmed ? "saved" : "pending");
      plan();
    }, timing.idle);
  };
  const fire = () => {
    timer = undefined;
    if (disposed || latched || inflight || edits === confirmed) return;
    if (options.online?.() === false) {
      // 接続が戻ったら resume(true) で再開する。
      failing = true;
      lastFailure = "offline";
      backup(false);
      emit("error", "オフラインです。接続が戻ると保存します。");
      return;
    }
    // maxWait を過ぎても変換中は端末の写しだけを更新する。
    if (options.composing?.()) {
      backup(false);
      clear();
      timer = setTimeout(fire, timing.idle);
      return;
    }
    if (options.busy()) {
      emit("blocked");
      backup(false);
      watchBusy();
      return;
    }
    void attempt("save", false).catch(() => {});
  };
  type Capture = { edits: number; draft: DraftSnapshot };
  let queuedDeparture: Capture | undefined;
  const attempt = (intent: SaveIntent, keepalive: boolean, departure?: Capture): Promise<void> => {
    const captured = departure?.edits ?? edits;
    const draft = departure?.draft ?? options.read();
    let print = intent === "save" ? fingerprint(draft) : "";
    if (intent === "save" && print === baseline && uncertain.length === 0) {
      if (confirmed < captured) confirmed = captured;
      if (confirmed === edits) markClean();
      // ログイン切れ・競合の停止は、実際に送って成功するまで解かない（表示も保存済みにしない）。
      if (latched) {
        emit(latched === "auth" ? "auth" : "error", latchedMessage);
        return Promise.resolve();
      }
      failing = false;
      emit(edits === confirmed ? "saved" : "pending");
      return Promise.resolve();
    }
    // 結果の分からない直前の試行と同じ内容なら同じIDで送り、書き込み済みなら再送として扱わせる。
    const previous = uncertain.at(-1);
    const saveId =
      previous && previous.edits === captured && previous.intent === intent
        ? previous.id
        : newSaveId();
    const recoverSaveIds = uncertain.map((u) => u.id).filter((id) => id !== saveId);
    const startedAt = now();
    const previousSendAt = lastSendAt;
    lastSendAt = startedAt;
    if (!keepalive) emit("saving");
    const run = (async () => {
      try {
        const result = await options.save({ draft, intent, keepalive, saveId, recoverSaveIds });
        uncertain = [];
        failures = 0;
        retryAt = 0;
        failing = false;
        lastFailure = undefined;
        if (latched === "auth") latched = undefined;
        if (!draft.publishedAt && result.publishedAt) {
          draft.publishedAt = result.publishedAt.slice(0, 10);
          print = "";
        }
        const sentPrint = print || fingerprint(draft);
        if (intent !== "save") unfinished = "";
        if (result.incomplete && intent === "save" && incompleteRetried !== sentPrint) {
          // 本文は保存された。生成物の再送前に元の本文に戻しても、変更として送る。
          baseline = undefined;
          incompleteRetried = sentPrint;
          firstDirtyAt = startedAt;
          options.saved(result, intent);
          emit("pending");
          return;
        }
        incompleteRetried = "";
        baseline = sentPrint;
        if (confirmed < captured) confirmed = captured;
        if (confirmed === edits) markClean();
        else {
          firstDirtyAt = startedAt;
          // 送った後の入力が残る。以前の写しは保存済みの内容より古いので、今の内容で書き直す。
          if (backedUp) backup(true);
        }
        options.saved(result, intent);
        if (unfinished) emit("error", unfinished);
        else emit(edits === confirmed ? "saved" : "pending");
      } catch (error) {
        const failure = toSaveFailure(error);
        if (failure.kind === "skipped") {
          lastSendAt = previousSendAt;
          return;
        }
        if (failure.uncertain && !uncertain.some((u) => u.id === saveId))
          uncertain = [...uncertain, { id: saveId, edits: captured, intent }].slice(-8);
        failing = true;
        lastFailure = failure.kind;
        // 公開・非公開化は自動では繰り返さない。
        if (intent !== "save" && failure.uncertain) {
          unfinished =
            intent === "unpublish"
              ? "非公開にできたか確認できませんでした。記事の公開状態を確認してください。"
              : "公開の操作が完了したか確認できませんでした。記事の公開状態を確認してください。";
          failures++;
          retryAt = now() + backoff(failure);
          emit("error", unfinished);
          backup(true);
          throw failure;
        }
        if (failure.kind === "conflict" || failure.kind === "auth") {
          latched = failure.kind;
          latchedMessage = failure.message;
          emit(failure.kind === "auth" ? "auth" : "error", failure.message);
        } else {
          if (failure.uncertain) {
            failures++;
            retryAt = now() + backoff(failure);
          } else stalledAt = captured;
          emit("error", failure.message);
        }
        backup(true);
        throw failure;
      }
    })();
    const settled = run.finally(() => {
      if (inflight === settled) inflight = undefined;
      plan();
    });
    inflight = settled;
    return settled;
  };
  const settle = async () => {
    // eslint-disable-next-line no-unmodified-loop-condition -- attempt() の finally が inflight を外す
    while (inflight) await inflight.catch(() => {});
  };
  const flushNow = async (intent: SaveIntent, beforeCapture?: () => void) => {
    clear();
    // ページを隠したときの保存が実行中なら、その結果を待つ間も保存中と示す。
    if (inflight) emit("saving");
    await settle();
    if (disposed) {
      if (beforeCapture) throw new Error("記事を閉じたため保存できませんでした。");
      return;
    }
    if (options.busy()) {
      emit("blocked");
      watchBusy();
      throw new Error("入力中のフォームや画像処理を完了してください。");
    }
    if (latched === "conflict") throw new Error(latchedMessage);
    // 利用者の操作なので、待機中の間隔や停止を越えて1回だけ送る。内容が保存済みと同じなら送らない
    // （編集番号に数えられていないヘッダー欄の変更も、ここで全体を比べて拾う）。
    // 確認した版に対する操作は、待機の後、本文を取り込む直前に検査する。
    try {
      beforeCapture?.();
    } catch (error) {
      plan();
      throw error;
    }
    await attempt(intent, false);
  };
  let manualQueue: Promise<unknown> = Promise.resolve();
  return {
    contentFingerprint: () => fingerprint(options.read()),
    touch() {
      if (disposed) return;
      const at = now();
      edits++;
      lastEditAt = at;
      if (!firstDirtyAt) firstDirtyAt = at;
      // 失敗・待機中の表示を入力で消さない。その間は端末への写しだけを更新する。
      if (latched || failing) backup(false);
      else if (!inflight && shown[0] !== "blocked") emit("pending");
      // フォームの適用等を待つ間は watchBusy が予定を引き継ぐ。
      if (shown[0] !== "blocked" || !timer) plan();
    },
    resume(online = false) {
      if (disposed || inflight || latched) return;
      // 入力（変換の終了を含む）では待機を解かない。接続の回復だけが通信失敗の待機を解く。
      if (online && lastFailure === "network") retryAt = 0;
      if (online && failing && !retryAt) {
        failing = false;
        emit(edits === confirmed ? "saved" : "pending");
      }
      plan();
    },
    flush(intent = "save", beforeCapture) {
      // 完了・公開・再試行が重なっても1件ずつ、それぞれが自身の試行をする。
      const run = manualQueue.then(() => flushNow(intent, beforeCapture));
      manualQueue = run.catch(() => {});
      return run;
    },
    leave(kind = "hidden") {
      if (disposed || edits === confirmed) return;
      backup(true);
      const canSend = () =>
        edits !== confirmed &&
        edits !== stalledAt &&
        !latched &&
        now() >= retryAt &&
        options.online?.() !== false &&
        !options.busy() &&
        !options.composing?.();
      if (!canSend()) return;
      if (kind === "unload") {
        // 離れるときは間隔を待たない。実行中の保存があれば、その後に残りを1回だけ送る。
        clear();
        const alreadyQueued = !!queuedDeparture;
        // A route cleanup can destroy the editor while a prior request settles.
        // Copy its JSON before teardown; the queued request must never read the next view.
        // eslint-disable-next-line typescript/no-unsafe-type-assertion -- DraftSnapshot is a JSON contract.
        const draft = JSON.parse(JSON.stringify(options.read())) as DraftSnapshot;
        queuedDeparture = { edits, draft };
        if (alreadyQueued) return;
        const send = () => {
          const departure = queuedDeparture;
          queuedDeparture = undefined;
          if (departure?.edits === edits && !inflight && canSend())
            void attempt("save", true, departure).catch(() => {});
        };
        if (inflight) void inflight.then(send, send);
        else send();
        return;
      }
      // タブの切り替えのたびに送らない。送信中・送信の間隔内・変換中は端末の写しだけを残し、
      // 戻ってからの通常の予定に任せる。
      if (inflight || now() < lastSendAt + timing.minGap) return;
      clear();
      void attempt("save", true).catch(() => {});
    },
    dirty,
    dispose() {
      disposed = true;
      clear();
      clearTimeout(backupTimer);
    },
  };
}
