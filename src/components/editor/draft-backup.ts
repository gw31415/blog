import { isRecord } from "../../content/record";
import type { DraftSnapshot } from "./draft-autosave";

const PREFIX = "blog:draft-backup:";
/** 古い写しは復元の候補にしない。 */
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

/** 端末に残す未保存の作業状態。記事データの正本ではない。 */
export interface DraftBackup {
  postId: string;
  /** 写しを書いた時点でクライアントが基準にしていた版。 */
  baseVersion: string;
  savedAt: number;
  draft: DraftSnapshot;
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    // Safariのプライベートブラウズ等では例外になる。写しは補助なので黙って諦める。
    return undefined;
  }
}

function backupKey(postId: string, writer: string) {
  return writer ? `${PREFIX}${postId}:${writer}` : PREFIX + postId;
}

export function writeDraftBackup(
  postId: string,
  baseVersion: string,
  draft: DraftSnapshot,
  writer = "",
) {
  const value: DraftBackup = { postId, baseVersion, savedAt: Date.now(), draft };
  try {
    const target = storage();
    if (!target) return false;
    target.setItem(backupKey(postId, writer), JSON.stringify(value));
    return true;
  } catch {
    // 容量超過。次の書き込みか保存の成功まで以前の写しを残す。
    return false;
  }
}

export function clearDraftBackup(postId: string, writer = "") {
  try {
    storage()?.removeItem(backupKey(postId, writer));
  } catch {
    // 消せなくても、次に開いたときにサーバーの内容と同じなら候補にしない。
  }
}

export interface RecoverableDraft extends DraftBackup {
  discard(): void;
}

export function readDraftBackup(
  postId: string,
  now = Date.now(),
  alreadySaved?: (draft: DraftSnapshot) => boolean,
): RecoverableDraft | null {
  try {
    const target = storage();
    if (!target) return null;
    const base = backupKey(postId, "");
    // 先にキーを集め、期限切れの削除で列挙順が変わらないようにする。
    const keys = [base];
    for (let index = 0; index < target.length; index++) {
      const key = target.key(index);
      if (key?.startsWith(base + ":")) keys.push(key);
    }
    let latest: RecoverableDraft | null = null;
    for (const key of keys) {
      const text = target.getItem(key);
      if (!text) continue;
      const discard = () => {
        try {
          if (target.getItem(key) === text) target.removeItem(key);
        } catch {
          // 保存済み内容と同じ場合は次回も復元候補にしない。
        }
      };
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        discard();
        continue;
      }
      if (
        !isRecord(value) ||
        value.postId !== postId ||
        typeof value.baseVersion !== "string" ||
        typeof value.savedAt !== "number" ||
        now - value.savedAt > MAX_AGE ||
        !isRecord(value.draft) ||
        !isRecord(value.draft.body) ||
        typeof value.draft.title !== "string" ||
        !Array.isArray(value.draft.tags)
      ) {
        discard();
        continue;
      }
      // 復元した中身は通常の保存と同じ検証を受ける。
      // eslint-disable-next-line typescript/no-unsafe-type-assertion
      const draft = value as unknown as DraftBackup;
      if (alreadySaved?.(draft.draft)) {
        discard();
        continue;
      }
      if (!latest || draft.savedAt >= latest.savedAt) latest = { ...draft, discard };
    }
    return latest;
  } catch {
    return null;
  }
}
