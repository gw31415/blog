import { expect, it } from "vite-plus/test";
import { parseArtifactLayout, parseSvgArtifact } from "./media-artifact";
import { ValidationError } from "./validation-error";

it("reads finite math metrics and preserves negative baseline offsets", () => {
  expect(parseArtifactLayout('{"widthEm":2,"heightEm":1,"verticalAlignEm":-0.25}')).toEqual({
    widthEm: 2,
    heightEm: 1,
    verticalAlignEm: -0.25,
  });
  expect(parseArtifactLayout("{}")).toEqual({});
});
it.each([
  "null",
  "[]",
  '{"heightEm":"1"}',
  '{"widthEm":0}',
  '{"heightEm":-1}',
  '{"verticalAlignEm":1e999}',
  '{"mathml":12}',
])("rejects invalid saved layout %s", (json) => {
  expect(() => parseArtifactLayout(json)).toThrow();
});

it("classifies incomplete submitted rendering as correctable input", () => {
  expect(() => parseSvgArtifact("<svg/>", "mermaid")).toThrow(ValidationError);
  expect(() => parseSvgArtifact("<svg>", "mermaid")).toThrow(ValidationError);
});

it("treats invalid persisted MathML as a stored artifact failure", () => {
  expect(() => parseArtifactLayout('{"mathml":"<math>"}')).toThrow(
    expect.objectContaining({
      constructor: Error,
      cause: expect.any(ValidationError),
    }),
  );
});
