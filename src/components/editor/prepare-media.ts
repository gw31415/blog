import type { JSONContent } from "@tiptap/core";
import { renderEntries, type RenderEntry } from "../../content/render-contract";
import { prepareMermaidArtifacts } from "./mermaid-renderer";
import { validateLatex } from "./mathjax-renderer";
import { mathArtifactFromHTML } from "../../content/media-artifact";
type Artifact = RenderEntry & { svg?: string; mathml?: string };
const prepared = new Map<string, Artifact>();
/**
 * 本文の数式・Mermaidのうち、サーバーにまだ無い描画生成物を用意する。サーバーは本文の
 * 描画キーから保存済みの生成物を自ら引くため、受理済み（accepted）や既存表示のものは送らない。
 * keys は本文の描画キーすべて。応答の受理済みキーと突き合わせる。
 */
export async function prepareMediaArtifacts(
  body: JSONContent,
  options: { accepted?: ReadonlySet<string> } = {},
) {
  const entries = await renderEntries(body);
  const result: Artifact[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    if (options.accepted?.has(entry.key)) continue;
    const existing =
      entry.kind === "mermaid"
        ? [...document.querySelectorAll<HTMLElement>(".mermaid-diagram")].find(
            (e) => e.dataset.mermaidSource === entry.source,
          )
        : [...document.querySelectorAll<HTMLElement>(".tiptap-mathematics-render")].find(
            (e) =>
              e.dataset.latex === entry.source &&
              e.dataset.type === (entry.kind === "inlineMath" ? "inline-math" : "block-math"),
          );
    if (existing?.querySelector('img[data-variant-id]:not([data-variant-id=""])')) continue;
    let artifact = prepared.get(entry.key);
    if (!artifact) {
      if (entry.kind === "mermaid") {
        const diagrams = await prepareMermaidArtifacts({
          type: "doc",
          content: [
            {
              type: "codeBlock",
              attrs: { language: "mermaid" },
              content: [{ type: "text", text: entry.source }],
            },
          ],
        });
        if (diagrams[0]) artifact = { ...entry, svg: diagrams[0].svg };
      } else {
        const math = validateLatex(entry.source, entry.kind === "blockMath");
        if (math.ok) artifact = { ...entry, ...mathArtifactFromHTML(math.html) };
      }
      if (artifact) {
        if (prepared.size >= 64) prepared.delete(prepared.keys().next().value!);
        prepared.set(entry.key, artifact);
      }
    }
    if (artifact) result.push(artifact);
  }
  return { artifacts: result, keys: [...seen] };
}
