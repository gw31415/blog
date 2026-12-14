import type { Editor } from "@tiptap/core";

/** A read-only gutter layer: never inserts glyphs into the editable document. */
export function createInvisibleCharacterMarkers(editor: Editor, mount: HTMLElement) {
  const layer = document.createElement("div");
  layer.className = "editor-invisible-characters";
  layer.setAttribute("aria-hidden", "true");
  // Keep the layer outside ProseMirror, but inside its scroller so compositor scrolling
  // also moves the markers when main-thread animation frames have not run.
  mount.appendChild(layer);
  let frame = 0;
  let disposed = false;
  const render = () => {
    frame = 0;
    if (disposed || editor.isDestroyed || !editor.isEditable) {
      layer.replaceChildren();
      return;
    }
    const layerBounds = layer.getBoundingClientRect();
    const x = editor.view.dom.getBoundingClientRect().right - layerBounds.left + 3;
    const lines = new Map<number, Set<string>>();
    editor.state.doc.descendants((node, pos) => {
      if (["codeBlock", "table", "figure"].includes(node.type.name)) return false;
      const glyph =
        node.type.name === "paragraph"
          ? "¶"
          : node.type.name === "hardBreak"
            ? "↵"
            : node.type.name === "softBreak"
              ? "↩"
              : null;
      if (!glyph) return true;
      const dom = editor.view.nodeDOM(pos);
      const element = dom instanceof Element ? dom : dom?.parentElement;
      if (!element?.getClientRects().length) return false;
      // Closed disclosures may retain client rects for their hidden descendants.
      if (element.closest("details:not([open])") && !element.closest("summary")) return false;
      const coords = editor.view.coordsAtPos(
        node.type.name === "paragraph" ? pos + node.nodeSize - 1 : pos,
      );
      const y = Math.round((coords.top + coords.bottom) / 2 - layerBounds.top);
      const glyphs = lines.get(y) ?? new Set<string>();
      glyphs.add(glyph);
      lines.set(y, glyphs);
      return true;
    });

    const markers = document.createDocumentFragment();
    for (const [y, glyphs] of lines) {
      const marker = document.createElement("span");
      marker.dataset.glyph = [...glyphs].join("");
      marker.style.left = `${x}px`;
      marker.style.top = `${y}px`;
      markers.appendChild(marker);
    }
    layer.replaceChildren(markers);
  };
  const update = () => {
    if (!disposed && !frame) frame = requestAnimationFrame(render);
  };
  const resize = new ResizeObserver(update);
  resize.observe(editor.view.dom);
  editor.on("update", update);
  window.addEventListener("resize", update);
  document.fonts.addEventListener("loadingdone", update);
  editor.view.dom.addEventListener("load", update, true);
  editor.view.dom.addEventListener("toggle", update, true);
  update();
  return {
    update,
    destroy() {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      editor.off("update", update);
      window.removeEventListener("resize", update);
      document.fonts.removeEventListener("loadingdone", update);
      editor.view.dom.removeEventListener("load", update, true);
      editor.view.dom.removeEventListener("toggle", update, true);
      layer.remove();
    },
  };
}
