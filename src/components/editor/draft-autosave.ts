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
  flush(intent?: SaveIntent): Promise<void>;
  /** ページを隠す・離れる。写しを書き、送れるならkeepaliveで送る。 */
  leave(): void;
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
  const newSaveId = options.newSaveId ?? (() => crypto.randomUUID());
  let baseline = fingerprint(options.initial);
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
    options.backup?.(null);
  };
  const dirty = () => {
    if (edits === confirmed) return false;
    // 編集番号が進んでも内容が保存済みと同じなら（入力して消した等）保存しない。
    if (fingerprint(options.read()) !== baseline) return true;
    markClean();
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
    if (options.composing?.()) {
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
  const attempt = (intent: SaveIntent, keepalive: boolean): Promise<void> => {
    const captured = edits;
    const draft = options.read();
    let print = intent === "save" ? fingerprint(draft) : "";
    if (intent === "save" && print === baseline) {
      if (confirmed < captured) confirmed = captured;
      if (confirmed === edits) markClean();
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
        baseline = print || fingerprint(draft);
        if (confirmed < captured) confirmed = captured;
        if (confirmed === edits) markClean();
        else firstDirtyAt = startedAt;
        options.saved(result, intent);
        emit(edits === confirmed ? "saved" : "pending");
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
  const flushNow = async (intent: SaveIntent) => {
    clear();
    // ページを隠したときの保存が実行中なら、その結果を待つ間も保存中と示す。
    if (inflight) emit("saving");
    await settle();
    if (disposed) return;
    if (options.busy()) {
      emit("blocked");
      watchBusy();
      throw new Error("入力中のフォームや画像処理を完了してください。");
    }
    if (latched === "conflict") throw new Error(latchedMessage);
    // 利用者の操作なので、待機中の間隔や停止を越えて1回だけ送る。内容が保存済みと同じなら送らない
    // （編集番号に数えられていないヘッダー欄の変更も、ここで全体を比べて拾う）。
    await attempt(intent, false);
  };
  let manualQueue: Promise<unknown> = Promise.resolve();
  return {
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
    flush(intent = "save") {
      // 完了・公開・再試行が重なっても1件ずつ、それぞれが自身の試行をする。
      const run = manualQueue.then(() => flushNow(intent));
      manualQueue = run.catch(() => {});
      return run;
    },
    leave() {
      if (disposed || edits === confirmed) return;
      backup(true);
      if (inflight || latched || options.online?.() === false || options.busy()) return;
      // タブの切り替えのたびに送らない。送信の間隔・失敗後の待機・再送しない入力・変換中は、
      // 端末の写しだけを残し、戻ってからの通常の予定に任せる。
      if (now() < retryAt || now() < lastSendAt + timing.minGap) return;
      if (edits === stalledAt || options.composing?.()) return;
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
