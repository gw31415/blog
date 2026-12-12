import type { RequestHandler } from "@qwik.dev/router";
import { managerDenial } from "~/server/access";
import { database, savePostContent, SaveRejected } from "~/server/posts";
import { isRecord } from "~/content/record";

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
    const values: unknown = JSON.parse(text);
    if (!isRecord(values)) throw new Error("入力が不正です");
    const result = await savePostContent(
      database(event),
      event.params.id,
      values,
      event.platform.env.IMAGES,
    );
    event.json(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存できませんでした。";
    const status =
      error instanceof SaveRejected ? error.status : message.startsWith("CONFLICT:") ? 409 : 400;
    event.json(status, {
      code: status === 409 ? "CONFLICT" : status === 413 ? "TOO_LARGE" : "INVALID",
      message,
    });
  }
};
