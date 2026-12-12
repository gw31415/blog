/** Read browser-owned fields even when a lazy metadata QRL is still loading. */
export function readArticleMetadata(
  fallback: {
    title: string;
    subtitle: string;
    description: string;
    tags: string[];
  },
  root: Pick<ParentNode, "querySelector"> | null = document,
) {
  const fields = {
    title: root?.querySelector('[data-article-field="title"]')?.textContent ?? fallback.title,
    subtitle:
      root?.querySelector('[data-article-field="subtitle"]')?.textContent ?? fallback.subtitle,
    description:
      root?.querySelector('[data-article-field="description"]')?.textContent ??
      fallback.description,
  };
  const element = root?.querySelector('[data-article-field="tags"]');
  const tags = element
    ? Array.from(element.childNodes).flatMap((node) =>
        node.nodeType === Node.TEXT_NODE
          ? (node.textContent ?? "").split(/[,，、\s]+/u).filter(Boolean)
          : node instanceof Element && node.classList.contains("meta-tag")
            ? [node.textContent ?? ""]
            : [],
      )
    : fallback.tags;
  return { ...fields, tags: [...new Set(tags)] };
}

/** Write browser-owned header fields; Qwik does not re-render them after mount. */
export function writeArticleMetadata(
  data: { title: string; subtitle: string; description: string; tags: string[] },
  root: Pick<ParentNode, "querySelector"> | null = document,
) {
  for (const key of ["title", "subtitle", "description"] as const) {
    const element = root?.querySelector<HTMLElement>(`[data-article-field="${key}"]`);
    if (element && element.textContent !== data[key]) element.textContent = data[key];
    if (key === "subtitle") element?.toggleAttribute("data-empty", !data[key].trim());
  }
  const tags = root?.querySelector('[data-article-field="tags"]');
  if (tags)
    tags.replaceChildren(
      ...data.tags.map((tag) => {
        const chip = document.createElement("span");
        chip.className = "meta-tag";
        chip.contentEditable = "false";
        chip.textContent = tag;
        return chip;
      }),
    );
}
