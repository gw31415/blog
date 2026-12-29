import type { JSONContent } from "@tiptap/core";
import { BODY_LINE_HEIGHT, mediaFoldPolicy } from "./typography";
export const FOLD_POLICY = import.meta.env?.BLOG_MEDIA_FOLD_POLICY ?? mediaFoldPolicy();
export interface MediaSize {
  width: number;
  height: number;
  heightEm?: number;
}
export interface MediaOccurrence {
  path: string;
  node: JSONContent;
  embed: boolean;
}
export function mediaOccurrences(body: JSONContent): MediaOccurrence[] {
  const out: MediaOccurrence[] = [];
  const visit = (node: JSONContent, path: string) => {
    if (
      node.type === "image" ||
      node.type === "figure" ||
      node.type === "inlineMath" ||
      node.type === "blockMath" ||
      (node.type === "codeBlock" && node.attrs?.language === "mermaid")
    )
      out.push({ path, node, embed: false });
    node.content?.forEach((n, i) => visit(n, path ? `${path}.${i}` : `${i}`));
  };
  visit(body, "");
  return out;
}
function advance(text: string): number {
  let n = 0;
  for (const c of text) {
    const x = c.codePointAt(0)!;
    n +=
      x === 0x200d || (x >= 0x300 && x <= 0x36f) || (x >= 0xfe00 && x <= 0xfe0f)
        ? 0
        : c === " "
          ? 0.25
          : x < 128
            ? 0.45
            : x >= 0x3000 && x <= 0x303f
              ? 0.3
              : x >= 0x3040 && x <= 0x9fff
                ? 0.8
                : 0.5;
  }
  return n;
}

// Only the resulting column width affects wrapping and scaled media.
function contentWidths(font: number) {
  const widths = new Set<number>();
  for (const width of [
    320,
    360,
    390,
    430,
    504,
    505,
    600,
    601,
    640,
    672,
    768,
    1024,
    1440,
    3840,
    31.5 * font,
    31.5 * font + 1,
  ]) {
    const inset =
      width <= 600 ? 1.5 * font : Math.max(1.5 * font, Math.min(0.05 * width, 3 * font));
    const available = Math.max(1, Math.min(width, 48 * font) - 2 * inset);
    widths.add(width <= 600 ? available : Math.min(36 * font, available));
  }
  return widths;
}

function lineAdvances(node: JSONContent) {
  if (
    (node.type !== "paragraph" && node.type !== "heading") ||
    node.content?.some((n) => n.type === "image")
  )
    return [];
  return (node.content ?? [])
    .map((n) =>
      n.type === "text"
        ? (n.text ?? "")
        : n.type === "hardBreak" || n.type === "softBreak"
          ? "\n"
          : "",
    )
    .join("")
    .split("\n")
    .map(advance);
}

/** Fixed arithmetic only. Unknown container heights are deliberately zero. */
export function classifyMedia(
  body: JSONContent,
  sizes: Map<string, MediaSize> = new Map(),
): MediaOccurrence[] {
  const out = mediaOccurrences(body);
  if (!out.length) return out;

  // Descendants share their top-level block's starting y. Walk their paths and
  // measure the text just once, independently of screen size and font.
  // The last occurrence is in the last block whose starting position matters.
  const last = Number.parseInt(out[out.length - 1].path, 10);
  const blocks = (body.content ?? []).slice(0, last + 1).map((node, i) => {
    const size = sizes.get(String(i));
    const scaled =
      node.type === "figure" || node.type === "image" || node.type === "codeBlock"
        ? size
        : undefined;
    const em = node.type === "blockMath" ? (size?.heightEm ?? 0) : 0;
    const media: MediaOccurrence[] = [];
    return { scaled, em, advances: i === last ? [] : lineAdvances(node), media };
  });
  for (const item of out) blocks[Number.parseInt(item.path, 10)]?.media.push(item);

  let remaining = out.length;
  for (const font of [12, 16, 20]) {
    for (const content of contentWidths(font)) {
      const heights = blocks.map(({ scaled, em, advances }) => {
        if (scaled) return (Math.min(scaled.width, content) * scaled.height) / scaled.width;
        if (!advances.length) return em * font;
        const lines = advances.reduce(
          (n, width) => n + Math.max(1, Math.floor((width * font) / content)),
          0,
        );
        return Math.max(0, (lines - 2) * BODY_LINE_HEIGHT * font);
      });

      for (const height of [568, 960, 1440, 1920, 2160, 2560]) {
        const limit = height + Math.max(2 * BODY_LINE_HEIGHT * font, 0.1 * height);
        for (const sv of [0.75, 1]) {
          let y = 0;
          for (let i = 0; i < blocks.length; i++) {
            const { scaled, media } = blocks[i];
            if (y <= limit && media.length && !media[0].embed) {
              for (const item of media) item.embed = true;
              remaining -= media.length;
              if (!remaining) return out;
            }
            y += scaled ? Math.min(heights[i], 0.8 * height * sv) : heights[i];
          }
        }
      }
    }
  }
  return out;
}
