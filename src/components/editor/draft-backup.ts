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

export function writeDraftBackup(postId: string, baseVersion: string, draft: DraftSnapshot) {
  const value: DraftBackup = { postId, baseVersion, savedAt: Date.now(), draft };
  try {
    storage()?.setItem(PREFIX + postId, JSON.stringify(value));
  } catch {
    // 容量超過。次の書き込みか保存の成功まで以前の写しを残す。
  }
}

export function clearDraftBackup(postId: string) {
  try {
    storage()?.removeItem(PREFIX + postId);
  } catch {
    // 消せなくても、次に開いたときにサーバーの内容と同じなら候補にしない。
  }
}

export function readDraftBackup(postId: string, now = Date.now()): DraftBackup | null {
  let text: string | null | undefined;
  try {
    text = storage()?.getItem(PREFIX + postId);
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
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
      clearDraftBackup(postId);
      return null;
    }
    // 形は上で確かめた。中身は復元後に通常の保存と同じ検証を受ける。
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    return value as unknown as DraftBackup;
  } catch {
    clearDraftBackup(postId);
    return null;
  }
}
