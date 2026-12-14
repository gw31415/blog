import { renderToHTMLString } from "@tiptap/static-renderer/pm/html-string";

import { codeBlockDOMSpec } from "~/components/editor/code-block-view";
import {
  articleFigureDOMSpec,
  articleSurface,
  mermaidFigureDOMSpec,
} from "~/components/editor/article-surface-contract";
import type { RasterSize } from "./render-document";
import { createEditorExtensions } from "~/components/editor/editor-extensions";
import { highlightCode } from "~/components/editor/editor-syntax-highlighting";
import { normalizeDocument } from "~/content/document";
import { validateLatex } from "~/components/editor/mathjax-renderer";

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderDOMSpec(spec: unknown, holeContent: string): string {
  if (spec === 0) return holeContent;
  if (typeof spec === "string") return escapeHtml(spec);
  if (!Array.isArray(spec)) return "";
  const [tag, attributesOrChild, ...remainingChildren] = spec;
  const hasAttributes =
    attributesOrChild && typeof attributesOrChild === "object" && !Array.isArray(attributesOrChild);
  const attributes = hasAttributes ? Object.fromEntries(Object.entries(attributesOrChild)) : {};
  const children = hasAttributes ? remainingChildren : [attributesOrChild, ...remainingChildren];
  const serializedAttributes = Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
    .join("");
  if (tag === "img") return `<img${serializedAttributes}>`;
  return `<${tag}${serializedAttributes}>${children
    .filter((child) => child !== undefined)
    .map((child) => renderDOMSpec(child, holeContent))
    .join("")}</${tag}>`;
}

interface ReaderFigures {
  origin: string;
  variants: ReadonlyMap<string, RasterSize>;
}

function publicRasterHref(src: string, reader: ReaderFigures): string | undefined {
  // Only match the canonical delivery route, not arbitrary URL paths that resolve to it.
  const path = src.startsWith(reader.origin + "/") ? src.slice(reader.origin.length) : src;
  const id = /^\/images\/variants\/([0-9A-HJKMNP-TV-Z]{26}\.(?:avif|webp|png|jpe?g|gif))$/.exec(
    path,
  )?.[1];
  if (!id) return;
  const variant = reader.variants.get(id);
  if (
    variant?.kind === "raster" &&
    variant.state === "ready" &&
    /^image\/(?:avif|webp|png|jpeg|gif)$/.test(variant.mime) &&
    variant.object_key === `images/variants/${id}`
  )
    return path;
}

const captionGraphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

function figureCaptionExcerpt(text: string) {
  let excerpt = "";
  let count = 0;
  for (const { segment } of captionGraphemes.segment(text.replace(/\s+/g, " ").trim())) {
    if (count++ === 42) return excerpt + "…";
    excerpt += segment;
  }
  return excerpt;
}

export function renderPost(
  document: unknown,
  diagrams: string[] = [],
  math: import("../content/render-contract").RenderResult[] = [],
  reader?: ReaderFigures,
) {
  const content = normalizeDocument(document);
  let diagramIndex = 0;
  let mathIndex = 0;
  let sectionIndex = 0;
  let readerFigureCount = 0;
  let untitledFigureCount = 0;
  const seenFigureExcerpts = new Map<string, number>();
  const body = renderToHTMLString({
    content,
    extensions: createEditorExtensions(),
    options: {
      nodeMapping: {
        ...(reader
          ? {
              figure: ({ node, children }) => {
                const src = String(node.attrs.src ?? "");
                const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : null;
                const figure = renderDOMSpec(
                  articleFigureDOMSpec(src, alt),
                  Array.isArray(children) ? children.join("") : (children ?? ""),
                );
                const href = publicRasterHref(src, reader);
                if (!href) return figure;
                // CSS owns displayed 図N, including Mermaid and changes from hidden content.
                const excerpt = figureCaptionExcerpt(node.textContent);
                let subject = "";
                if (excerpt) {
                  const occurrence = (seenFigureExcerpts.get(excerpt) ?? 0) + 1;
                  seenFigureExcerpts.set(excerpt, occurrence);
                  subject =
                    (occurrence > 1 ? "（" + occurrence + "件目）" : "") + "「" + excerpt + "」";
                } else {
                  subject = "題名なしの画像 " + ++untitledFigureCount;
                }
                return (
                  figure +
                  renderDOMSpec(
                    [
                      "a",
                      {
                        id: "reader-figure-action-" + ++readerFigureCount,
                        "data-blog-role": "figure-enlarge",
                        "data-figure-subject": subject,
                        "aria-label": "図を拡大：" + subject,
                        href,
                      },
                      "図を拡大",
                    ],
                    "",
                  )
                );
              },
            }
          : {}),
        heading: ({ node, parent, children }) => {
          const section = parent?.type.name === "doc" ? sectionIndex++ : null;
          return `<h${node.attrs.level}${section == null ? "" : ` id="webmcp-section-${section}"`}>${Array.isArray(children) ? children.join("") : (children ?? "")}</h${node.attrs.level}>`;
        },
        inlineMath: ({ node }) => mathHtml(node, false, math[mathIndex], mathIndex++),
        blockMath: ({ node }) => mathHtml(node, true, math[mathIndex], mathIndex++),
        codeBlock: ({ node }) => {
          const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
          if (language === "mermaid") {
            const diagram =
              diagrams[diagramIndex++] ?? '<p role="alert">Mermaidの描画を確認してください。</p>';
            const caption = typeof node.attrs.caption === "string" ? node.attrs.caption : null;
            return renderDOMSpec(
              mermaidFigureDOMSpec(node.textContent, caption),
              caption
                ? diagram.replace('alt="Mermaid図"', `alt="${escapeHtml(caption)}"`)
                : diagram,
            );
          }
          const highlighted = highlightCode(language, node.textContent)
            .map(({ classes, text }) =>
              classes.length
                ? `<span class="${classes.join(" ")}">${escapeHtml(text)}</span>`
                : escapeHtml(text),
            )
            .join("");
          return renderDOMSpec(codeBlockDOMSpec(language), highlighted);
        },
      },
    },
  }).replaceAll(/<table\b[\s\S]*?<\/table>/g, '<div class="tableWrapper">$&</div>');
  return { content, readerFigureCount, html: `<div class="tiptap ProseMirror">${body}</div>` };
}

function mathHtml(
  node: { attrs: Record<string, unknown> },
  displayMode: boolean,
  cached?: import("../content/render-contract").RenderResult,
  index = 0,
): string {
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const rendered = cached
    ? cached.output !== null
      ? { ok: true as const, html: cached.output }
      : { ok: false as const }
    : validateLatex(latex, displayMode);
  if (!rendered.ok) return `<code>${escapeHtml(latex)}</code>`;
  // Cached MathJax glyph IDs must be unique for each occurrence in the page.
  const ids = new Map(
    [...rendered.html.matchAll(/\bid="([^"]+)"/g)].map((match) => [
      match[1],
      `math-${index}-${match[1]}`,
    ]),
  );
  const html = rendered.html.replace(/(id="|href="#)([^"#]+)(")/g, (original, prefix, id, end) =>
    ids.has(id) ? `${prefix}${ids.get(id)}${end}` : original,
  );
  const tag = displayMode ? "div" : "span";
  const inner = displayMode ? `<div class="block-math-inner">${html}</div>` : html;
  const surface = displayMode ? ` data-blog-surface="${articleSurface.math}"` : "";
  return `<${tag} class="tiptap-mathematics-render" data-type="${displayMode ? "block-math" : "inline-math"}"${surface} data-latex="${escapeHtml(latex)}" contenteditable="false">${inner}</${tag}>`;
}
