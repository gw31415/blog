import { expect, it } from "vite-plus/test";
import { classifyMedia } from "./media-fold";

it("keeps nested media together at the inclusive fold boundary", () => {
  const body = {
    type: "doc",
    content: [
      { type: "blockMath" },
      {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "inlineMath" }, { type: "image" }] },
          { type: "codeBlock", attrs: { language: "mermaid" } },
        ],
      },
    ],
  };
  // The largest threshold is 2560 + 10%. A 12px font gives the lowest y.
  const boundary = 2816 / 12;
  const classify = (heightEm: number) =>
    classifyMedia(body, new Map([["0", { width: 50, height: 50, heightEm }]]));
  const at = classify(boundary);
  expect(at.map((o) => o.path)).toEqual(["0", "1.0.0", "1.0.1", "1.1"]);
  expect(at.map((o) => o.embed)).toEqual([true, true, true, true]);
  expect(classify(boundary + 0.001).map((o) => o.embed)).toEqual([true, false, false, false]);
  expect(at.every((o) => o.embed)).toBe(true);
});

it("clips each scaled figure against the viewport before advancing to the next block", () => {
  const figure = { type: "figure" };
  const size = { width: 100, height: 10000 };
  const body = { type: "doc", content: [figure, figure, figure] };
  const media = classifyMedia(
    body,
    new Map([
      ["0", size],
      ["1", size],
    ]),
  );
  expect(media.map((o) => o.embed)).toEqual([true, true, false]);
  expect(media.every((o) => o.node === figure)).toBe(true);
});
