import { describe, expect, it } from "vite-plus/test";

import { renderPost } from "./render-post";

const id = "01ARZ3NDEKTSV4RRFFQ69G5FAW.avif";
const href = `/images/variants/${id}`;
const origin = "https://blog.example";
const variant = {
  id,
  width: 987,
  height: 640,
  upper: 0,
  kind: "raster",
  state: "ready",
  mime: "image/avif",
  object_key: `images/variants/${id}`,
};

function figure(src: string, caption = "ラベル確認用の長めの図の説明") {
  return {
    type: "figure",
    attrs: { src, alt: '作図例 "<&>"' },
    content: [
      { type: "paragraph", ...(caption ? { content: [{ type: "text", text: caption }] } : {}) },
    ],
  };
}

describe("public figure enlargement", () => {
  it("links the exact public rendition while preserving the caption and document", () => {
    const document = {
      type: "doc",
      content: [figure("/missing.avif"), figure(href), figure(origin + href, "")],
    };
    const ordinary = renderPost(document);
    const publicView = renderPost(document, [], [], { origin, variants: new Map([[id, variant]]) });

    expect(publicView.content).toEqual(ordinary.content);
    expect(ordinary.html).not.toContain("figure-enlarge");
    expect(publicView.html.match(/data-blog-role="figure-enlarge"/g)).toHaveLength(2);
    expect(publicView.html).toContain(`href="${href}"`);
    expect(publicView.html).toContain('aria-label="図を拡大：「ラベル確認用の長めの図の説明」"');
    expect(publicView.html).toContain('aria-label="図を拡大：題名なしの画像 1"');
    expect(publicView.html).toContain('alt="作図例 &quot;&lt;&amp;&gt;&quot;"');
    expect(publicView.html).toMatch(
      /<figcaption>[^<]*<p>.*ラベル確認用の長めの図の説明.*<\/figcaption><\/figure><a/,
    );
    expect(publicView.readerFigureCount).toBe(2);
    expect(publicView.html).not.toContain("images/originals");
    expect(publicView.html).not.toContain("_blank");
  });

  it("uses real caption subjects even when Mermaid shares the visual figure series", () => {
    const mermaid = {
      type: "codeBlock",
      attrs: { language: "mermaid", caption: "処理の流れ" },
      content: [{ type: "text", text: "flowchart LR" }],
    };
    const document = {
      type: "doc",
      content: [
        figure(href, ""),
        mermaid,
        figure(href, "公開図版"),
        figure(href, ""),
        figure(href, "公開図版"),
      ],
    };
    const { html } = renderPost(document, ["<p>synthetic preview</p>"], [], {
      origin,
      variants: new Map([[id, variant]]),
    });
    expect(html).toContain("<figcaption>処理の流れ</figcaption></figure>");
    const names = [...html.matchAll(/aria-label="(図を拡大[^"]+)"/g)].map((match) => match[1]);
    expect(names).toEqual([
      "図を拡大：題名なしの画像 1",
      "図を拡大：「公開図版」",
      "図を拡大：題名なしの画像 2",
      "図を拡大：（2件目）「公開図版」",
    ]);
    expect(html).not.toContain(".svg");
  });

  it("shortens by written character and distinguishes captions with the same excerpt", () => {
    const prefix = "検".repeat(41) + "👩‍🔬";
    const document = {
      type: "doc",
      content: [figure(href, prefix + "先の内容"), figure(href, prefix + "別の内容")],
    };
    const { html } = renderPost(document, [], [], { origin, variants: new Map([[id, variant]]) });
    const names = [...html.matchAll(/aria-label="(図を拡大[^"]+)"/g)].map((match) => match[1]);
    expect(names).toEqual([
      "図を拡大：「" + prefix + "…」",
      "図を拡大：（2件目）「" + prefix + "…」",
    ]);
  });

  it.each([
    ["unregistered", href, null],
    ["non-ready", href, { ...variant, state: "deleting" }],
    ["SVG disguised as raster", href, { ...variant, mime: "image/svg+xml" }],
    ["non-raster", href, { ...variant, kind: "mermaid" }],
    ["an original in metadata", href, { ...variant, object_key: `images/originals/${id}` }],
    ["external host", "https://external.example" + href, variant],
    ["original URL", "/api/images/originals/" + id, variant],
    ["query", href + "?x=1", variant],
    ["fragment", href + "#part", variant],
  ])("does not promote %s into a link", (_name, src, metadata) => {
    const document = { type: "doc", content: [figure(src)] };
    const variants = metadata ? new Map([[id, metadata]]) : new Map();
    expect(renderPost(document, [], [], { origin, variants }).html).not.toContain("figure-enlarge");
  });

  it("does not add links to inline images or generated diagrams", () => {
    const document = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "image", attrs: { src: href, alt: "行内画像" } }] },
        {
          type: "codeBlock",
          attrs: { language: "mermaid" },
          content: [{ type: "text", text: "flowchart LR" }],
        },
      ],
    };
    expect(
      renderPost(document, [], [], { origin, variants: new Map([[id, variant]]) }).html,
    ).not.toContain("figure-enlarge");
  });
});
