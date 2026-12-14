import { normalizeSingleLine } from "./article";
import { normalizeDocument } from "./document";
import { POST_LIMITS } from "./post-limits";
import { PayloadLimitError, ValidationError } from "./validation-error";

export function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((tag): tag is string => typeof tag === "string"))
    throw new ValidationError("タグは文字列配列です");
  return [...new Set(value.map((tag) => normalizeSingleLine(tag).trim()).filter(Boolean))];
}

export function validatePostContent(values: Record<string, unknown>, publication: boolean) {
  if (typeof values.title !== "string") throw new ValidationError("タイトルは文字列です");
  if (values.subtitle != null && typeof values.subtitle !== "string")
    throw new ValidationError("subtitleは文字列またはnullです");
  if (values.description != null && typeof values.description !== "string")
    throw new ValidationError("descriptionは文字列またはnullです");
  const title = normalizeSingleLine(values.title);
  if (title.length > POST_LIMITS.title || (publication && !title.trim()))
    throw new ValidationError(`公開時はタイトルが必要です（${POST_LIMITS.title}文字以内）`);
  const subtitle = values.subtitle == null ? null : normalizeSingleLine(values.subtitle);
  if (subtitle && subtitle.length > POST_LIMITS.subtitle)
    throw new ValidationError(`副題は${POST_LIMITS.subtitle}文字以内です`);
  const description = values.description == null ? null : values.description;
  if (description && description.length > POST_LIMITS.description)
    throw new ValidationError(`説明は${POST_LIMITS.description}文字以内です`);
  const raw = values.body;
  if (raw === undefined) throw new ValidationError("本文が不正です");
  if (JSON.stringify(raw).length > POST_LIMITS.body)
    throw new PayloadLimitError("本文が長すぎます");
  const tags = normalizeTags(values.tags ?? []);
  if (tags.length > POST_LIMITS.tags || tags.some((tag) => tag.length > POST_LIMITS.tag))
    throw new ValidationError(`タグは${POST_LIMITS.tags}個まで、各${POST_LIMITS.tag}文字以内です`);
  const body = normalizeDocument(raw);
  if (JSON.stringify(body).length > POST_LIMITS.body)
    throw new PayloadLimitError("本文が長すぎます");
  // 1件の記事を操作記録（mcp_audit）の1行に収める上限。WebMCP・MCP の入力の上限と同じ。
  if (JSON.stringify({ title, subtitle, description, tags, body }).length > POST_LIMITS.total)
    throw new PayloadLimitError("入力が長すぎます");
  return { title, subtitle, description, tags, body };
}
