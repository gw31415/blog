import type { RequestHandler } from "@qwik.dev/router";
import { managerDenial } from "~/server/access";
import { database, savePostContent, SaveRejected } from "~/server/posts";
import { isRecord } from "~/content/record";
import { PayloadLimitError, ValidationError } from "~/content/validation-error";

// 保存クライアントは応答の種類で再試行を決める。認可の拒否もHTMLのエラーページではなく
// JSONで返し、Cloudflareの遮断ページ（JSONでない応答）と区別できるようにする。
export const onPost: RequestHandler = async (event) => {
  event.headers.set("Cache-Control", "private, no-store");
  const denial = await managerDenial(event);
  if (denial) {
    event.json(403, denial);
    return;
  }
  try {
    const length = Number(event.request.headers.get("Content-Length") ?? 0);
    if (length > 6_000_000) throw new SaveRejected(413, "入力が長すぎます");
    const text = await event.request.text();
    if (text.length > 6_000_000) throw new SaveRejected(413, "入力が長すぎます");
    let values: unknown;
    try {
      values = JSON.parse(text);
    } catch {
      throw new ValidationError("入力が不正です");
    }
    if (!isRecord(values)) throw new ValidationError("入力が不正です");
    const result = await savePostContent(
      database(event),
      event.params.id,
      values,
      event.platform.env.IMAGES,
    );
    event.json(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (error instanceof PayloadLimitError) {
      event.json(413, { code: "TOO_LARGE", message });
      return;
    }
    if (error instanceof SaveRejected) {
      event.json(error.status, {
        code: error.status === 413 ? "TOO_LARGE" : error.status === 422 ? "ALIAS_TAKEN" : "INVALID",
        message: error.message,
      });
      return;
    }
    if (message.startsWith("CONFLICT:")) {
      event.json(409, { code: "CONFLICT", message });
      return;
    }
    // 利用者が直せる入力だけを分類する。D1・R2の一時的な失敗や実装の誤りは
    // 400にすると次の入力まで再送されないため、500で返して自動保存の間隔を空けた再試行に任せる。
    if (error instanceof ValidationError) {
      event.json(400, { code: "INVALID", message });
      return;
    }
    console.error("save failed", error);
    event.json(500, {
      code: "SERVER",
      message: "サーバーで一時的に保存できませんでした。入力は残っています。自動で再試行します。",
    });
  }
};
