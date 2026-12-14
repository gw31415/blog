import { describe, expect, it } from "vite-plus/test";
import { figureDisplayWidths } from "./reader-figure-geometry";

describe("reader figure display widths", () => {
  it("gives a narrow phone real 2× detail and a wide viewport no artificial enlargement", () => {
    const image = { width: 987, height: 630 };
    expect(figureDisplayWidths(image, { width: 320, height: 640 })).toEqual({
      fit: 320,
      enlarged: 640,
    });
    expect(figureDisplayWidths(image, { width: 1060, height: 800 })).toEqual({
      fit: 987,
      enlarged: 987,
    });
  });

  it("fits a portrait by height and caps enlargement at available raster pixels", () => {
    expect(figureDisplayWidths({ width: 420, height: 840 }, { width: 400, height: 600 })).toEqual({
      fit: 300,
      enlarged: 420,
    });
  });
});
