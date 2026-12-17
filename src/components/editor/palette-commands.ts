import { getMarkRange, type JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CONTENT_SCHEMA_VERSION, normalizeDocument, safeUrl } from "../../content/document";
import { formatCommands } from "./inline-format-contract";
import { documentMarkdown } from "./document-markdown";
import { parseArticleMarkdown } from "./markdown";
import { ancestor, structuralFormatReason } from "./palette-catalog";
import { createPaletteForm } from "./palette-form";
import { configureImageForm } from "./palette-image-form";
import type { attachPaletteImages } from "./palette-images";
import type { PaletteSession } from "./palette-session";

export function createPaletteRunner(
  palette: PaletteSession,
  chooseImage: ReturnType<typeof attachPaletteImages>["chooseImage"],
) {
  const { editor, commit, insert } = palette;
  const fields = createPaletteForm(palette);
  const run = (id: string, query = "") => {
    if (structuralFormatReason(editor, id)) return;
    palette.currentCommand = id;
    if (id === "import-markdown" || id === "import-json") {
      return fields(
        id === "import-markdown" ? "正規Markdownから本文を取り込む" : "JSONから本文のみを取り込む",
        [
          ...(id === "import-markdown"
            ? [
                {
                  name: "format",
                  label: "入力形式（外部H1はH2へ変換、GFM/Qiitaのmathフェンスは数式へ変換）",
                  value: "canonical",
                  choices: ["canonical", "commonmark", "gfm", "zenn", "qiita"],
                },
              ]
            : []),
          { name: "source", label: "原文（取り込み後もUndoで戻せます）", multiline: true },
        ],
        (values) => {
          let document: JSONContent;
          if (id === "import-markdown")
            document = parseArticleMarkdown(values.source, values.format);
          else {
            const source = JSON.parse(values.source);
            if (
              source.body &&
              (source.formatVersion !== 2 ||
                source.contentSchemaVersion !== CONTENT_SCHEMA_VERSION ||
                source.bodyFormat !== "tiptap-json")
            )
              throw new Error("未対応の文書形式です");
            document = normalizeDocument(source.body ?? source);
          }
          return editor.commands.setContent(document);
        },
      );
    }
    const selected = ancestor(editor, [
      "image",
      "figure",
      "inlineMath",
      "blockMath",
      "codeBlock",
      "callout",
      "details",
    ]);
    const update = (attrs: Record<string, unknown>) =>
      selected
        ? editor.commands.command(({ tr }) => {
            tr.setNodeMarkup(selected.pos, undefined, { ...selected.node.attrs, ...attrs });
            return true;
          })
        : false;
    const createCode = (language: string) =>
      fields(
        language === "mermaid" ? "Mermaid" : "コードとソース",
        [
          ...(language === "mermaid" ? [] : [{ name: "language", label: "言語", value: language }]),
          {
            name: "source",
            label: "ソース",
            mermaid: language === "mermaid",
            multiline: true,
            value: selected?.node.type.name === "codeBlock" ? selected.node.textContent : "",
          },
        ],
        (v) =>
          selected?.node.type.name === "codeBlock"
            ? editor.commands.insertContentAt(
                { from: selected.pos, to: selected.pos + selected.node.nodeSize },
                {
                  type: "codeBlock",
                  attrs: {
                    ...selected.node.attrs,
                    language: language === "mermaid" ? "mermaid" : v.language || null,
                  },
                  content: v.source ? [{ type: "text", text: v.source }] : [],
                },
              )
            : insert({
                type: "codeBlock",
                attrs: { language: language === "mermaid" ? "mermaid" : v.language || null },
                content: v.source ? [{ type: "text", text: v.source }] : [],
              }),
      );
    if (id === "code-block" || id === "mermaid")
      return createCode(
        id === "mermaid" ? "mermaid" : /文字図|text-diagram/.test(query) ? "text" : "",
      );
    if (
      id === "math-inline" ||
      id === "math-block" ||
      (id === "edit-element" && selected?.node.type.name.endsWith("Math"))
    )
      return fields(
        "数式",
        [
          {
            name: "latex",
            label: "TeX原文",
            multiline: true,
            value: String(
              selected?.node.attrs.latex ??
                editor.state.doc.textBetween(palette.saved.from, palette.saved.to),
            ),
          },
        ],
        (v) =>
          selected?.node.type.name.endsWith("Math")
            ? update({ latex: v.latex })
            : insert({
                type: id === "math-inline" ? "inlineMath" : "blockMath",
                attrs: { latex: v.latex },
              }),
      );
    if (id === "link") {
      const { doc, schema } = editor.state;
      if (palette.saved.$from.doc !== doc) return;
      const existing = editor.getAttributes("link");
      const linkRange =
        !palette.slash && existing.href
          ? getMarkRange(palette.saved.$from, schema.marks.link, existing)
          : undefined;
      // Prefill the existing link without replacing the real caret on Cancel or Escape.
      if (palette.saved.empty && linkRange)
        palette.saved = TextSelection.create(doc, linkRange.from, linkRange.to);
      const isExisting =
        linkRange?.from === palette.saved.from && linkRange?.to === palette.saved.to;
      const originalText = doc.textBetween(palette.saved.from, palette.saved.to, " ");
      return fields(
        isExisting ? "リンクを編集" : "リンクを挿入",
        [
          { name: "text", label: "リンクに表示する文章", value: originalText },
          { name: "href", label: "URL", value: existing.href ?? "" },
        ],
        (v) => {
          const href = v.href.trim();
          if (!href || !safeUrl(href)) throw new Error("リンク先のURLを入力してください");
          if (!v.text.trim()) throw new Error("文章を入力してください");
          const attrs = { href, title: existing.title ?? null };
          if (v.text === originalText && !editor.state.selection.empty)
            return editor.chain().setLink(attrs).run();
          return editor.commands.insertContent({
            type: "text",
            text: v.text,
            marks: [{ type: "link", attrs }],
          });
        },
        {
          submitLabel: isExisting ? "更新" : "作成",
          removeLink: isExisting ? () => commit(() => editor.commands.unsetLink()) : undefined,
        },
      );
    }
    const mediaTarget = id === "edit-element" ? ancestor(editor, ["image", "figure"]) : null;
    if (id === "image" || id === "figure" || mediaTarget) {
      const figure = id === "figure" || mediaTarget?.node.type.name === "figure";
      const element = figure ? "図" : "画像";
      const action = mediaTarget ? `${element}の設定を更新` : `${element}を挿入`;
      fields(
        mediaTarget ? `${element}の設定` : action,
        [
          { name: "src", label: "画像のURL", value: String(mediaTarget?.node.attrs.src ?? "") },
          {
            name: "alt",
            label: "代替テキスト（任意）",
            value: String(mediaTarget?.node.attrs.alt ?? ""),
          },
          ...(figure
            ? [
                {
                  name: "caption",
                  label: "キャプション（インラインMarkdown）",
                  value: mediaTarget
                    ? documentMarkdown({ type: "doc", content: mediaTarget.node.toJSON().content })
                    : "",
                },
              ]
            : [
                {
                  name: "title",
                  label: "画像のタイトル",
                  value: String(mediaTarget?.node.attrs.title ?? ""),
                },
                {
                  name: "href",
                  label: "画像を押したときのリンク先",
                  value:
                    mediaTarget?.node.marks.find((m) => m.type.name === "link")?.attrs.href ?? "",
                },
                {
                  name: "linkTitle",
                  label: "リンクのタイトル",
                  value:
                    mediaTarget?.node.marks.find((m) => m.type.name === "link")?.attrs.title ?? "",
                },
              ]),
        ],
        (v) => {
          if (!v.src || !safeUrl(v.src, true)) throw new Error("画像のURLを確認してください");
          const caption = figure ? parseArticleMarkdown(v.caption) : null;
          if (
            caption &&
            (caption.content?.length !== 1 ||
              caption.content[0].type !== "paragraph" ||
              caption.content[0].content?.some((n) => n.type === "image"))
          )
            throw new Error("キャプションは画像を含まない1段落にしてください");
          const node: JSONContent = figure
            ? {
                type: "figure",
                attrs: { src: v.src, alt: v.alt },
                content: [
                  {
                    type: "paragraph",
                    content: caption?.content?.[0]?.content ?? [],
                  },
                ],
              }
            : {
                type: "image",
                attrs: { src: v.src, alt: v.alt, title: v.title || null },
                marks: [
                  ...(mediaTarget?.node.marks
                    .filter((mark) => mark.type.name !== "link")
                    .map((mark) => mark.toJSON()) ?? []),
                  ...(v.href
                    ? [{ type: "link", attrs: { href: v.href, title: v.linkTitle || null } }]
                    : []),
                ],
              };
          return mediaTarget
            ? editor.commands.insertContentAt(
                { from: mediaTarget.pos, to: mediaTarget.pos + mediaTarget.node.nodeSize },
                node,
              )
            : editor.state.selection instanceof NodeSelection
              ? editor.commands.insertContentAt(editor.state.selection.to, node)
              : insert(node);
        },
      );
      const imageDialog = palette.dialog;
      const imageForm = imageDialog?.querySelector("form");
      if (imageForm) {
        const formDoc = palette.saved.$from.doc;
        configureImageForm(
          imageForm,
          action,
          mediaTarget
            ? (settingsUnchanged) => {
                if (editor.state.doc !== formDoc) {
                  imageForm.querySelector('[role="alert"]')!.textContent =
                    "本文が変わりました。フォームを開き直してください";
                  return;
                }
                chooseImage(
                  mediaTarget.pos,
                  palette.saved.from,
                  null,
                  () =>
                    palette.dialog === imageDialog && imageForm.isConnected && settingsUnchanged(),
                );
              }
            : undefined,
        );
      }
      return;
    }
    if (
      ["note", "warning", "dropdown"].includes(id) ||
      (id === "edit-element" && ["callout", "details"].includes(selected?.node.type.name ?? ""))
    ) {
      const details = id === "dropdown" || selected?.node.type.name === "details";
      return fields(
        details ? "トグル" : "補足",
        [
          {
            name: "title",
            label: details ? "題名（必須）" : "題名（任意）",
            value: String(selected?.node.attrs.title ?? ""),
          },
          ...(details
            ? []
            : [
                {
                  name: "kind",
                  label: "種類",
                  value: id === "warning" ? "warning" : String(selected?.node.attrs.kind ?? "note"),
                  choices: [
                    { value: "note", label: "INFO" },
                    { value: "warning", label: "WARN" },
                  ],
                },
              ]),
        ],
        (v) =>
          selected
            ? update(details ? { title: v.title } : { title: v.title || null, kind: v.kind })
            : editor.commands.wrapIn(
                details ? "details" : "callout",
                details ? { title: v.title } : { title: v.title || null, kind: v.kind },
              ),
      );
    }
    if (id === "table")
      return fields(
        "表を挿入",
        [
          { name: "cols", label: "列数", value: "2", type: "number" },
          { name: "rows", label: "データ行数", value: "2", type: "number" },
        ],
        (v) => {
          const cols = Number(v.cols),
            rows = Number(v.rows);
          if (
            !Number.isInteger(cols) ||
            cols < 1 ||
            cols > 30 ||
            !Number.isInteger(rows) ||
            rows < 0 ||
            rows > 100
          )
            throw new Error("列数1〜30、データ行数0〜100を指定してください");
          return insert({
            type: "table",
            content: Array.from({ length: rows + 1 }, (_, r) => ({
              type: "tableRow",
              content: Array.from({ length: cols }, () => ({
                type: r === 0 ? "tableHeader" : "tableCell",
                content: [{ type: "paragraph" }],
              })),
            })),
          });
        },
      );
    if (id === "literal-text")
      return fields("文字として挿入", [{ name: "text", label: "文字", multiline: true }], (v) =>
        editor.commands.insertContent({ type: "text", text: v.text }),
      );
    if (id === "list-start")
      return fields(
        "開始番号",
        [
          {
            name: "start",
            label: "開始番号",
            value: String(editor.getAttributes("orderedList").start ?? 1),
            type: "number",
          },
        ],
        (v) => editor.commands.updateAttributes("orderedList", { start: Number(v.start) }),
      );
    if (id === "list-spacing")
      return fields(
        "リストの間隔",
        [{ name: "spacing", label: "tight / loose", value: "tight" }],
        (v) => {
          const list = ancestor(editor, ["bulletList", "orderedList", "taskList"]);
          return (
            !!list &&
            editor.commands.updateAttributes(list.node.type.name, { tight: v.spacing === "tight" })
          );
        },
      );
    if (id === "code-language")
      return fields(
        "コード言語",
        [{ name: "language", label: "言語", value: String(selected?.node.attrs.language ?? "") }],
        (v) => update({ language: v.language || null }),
      );
    if (id === "table-align")
      return fields(
        "列の配置",
        [{ name: "align", label: "未指定 / left / center / right", value: "" }],
        (v) => {
          const cell = ancestor(editor, ["tableCell", "tableHeader"]);
          if (!cell) return false;
          const $p = editor.state.doc.resolve(cell.pos);
          const table = $p.node(-1),
            column = $p.index();
          const tr = editor.state.tr;
          let pos = $p.before(-1) + 1;
          table.forEach((row) => {
            let cp = pos + 1;
            row.forEach((c, _offset, i) => {
              if (i === column)
                tr.setNodeMarkup(cp, undefined, { ...c.attrs, align: v.align || null });
              cp += c.nodeSize;
            });
            pos += row.nodeSize;
          });
          editor.view.dispatch(tr);
          return true;
        },
      );
    if (id === "edit-element") {
      if (selected?.node.type.name === "codeBlock")
        return createCode(String(selected.node.attrs.language ?? ""));
      if (editor.isActive("link")) return run("link");
      return;
    }
    if (id === "upload-image") {
      chooseImage(undefined, palette.saved.from, palette.slash);
      return;
    }
    commit(() => {
      const chain = editor.chain();
      if (id.startsWith("heading-")) {
        const level = Number(id.at(-1));
        if (level === 2 || level === 3 || level === 4 || level === 5 || level === 6)
          return chain.setHeading({ level }).run();
        return false;
      }
      if (formatCommands[id]) return chain.toggleMark(formatCommands[id]).run();
      const actions: Record<string, () => boolean> = {
        paragraph: () => chain.setParagraph().run(),
        "inline-code": () => chain.toggleCode().run(),
        blockquote: () => chain.toggleBlockquote().run(),
        divider: () => insert({ type: "horizontalRule" }),
        "bullet-list": () => chain.toggleBulletList().run(),
        "ordered-list": () => chain.toggleOrderedList().run(),
        "task-list": () => chain.toggleTaskList().run(),
        "hard-break": () => chain.unsetCode().setHardBreak().run(),
        "soft-break": () => insert({ type: "softBreak" }),
        unlink: () => chain.unsetLink().run(),
        "clear-inline-formatting": () =>
          Object.values(formatCommands)
            .reduce((c, mark) => c.unsetMark(mark), chain)
            .unsetCode()
            .run(),
        indent: () =>
          chain.sinkListItem(editor.isActive("taskItem") ? "taskItem" : "listItem").run(),
        outdent: () =>
          chain.liftListItem(editor.isActive("taskItem") ? "taskItem" : "listItem").run(),
        "task-check": () => chain.updateAttributes("taskItem", { checked: true }).run(),
        "task-uncheck": () => chain.updateAttributes("taskItem", { checked: false }).run(),
        "mermaid-to-code": () => chain.updateAttributes("codeBlock", { language: "text" }).run(),
        "table-row-before": () =>
          editor.isActive("tableHeader") ? chain.addRowAfter().run() : chain.addRowBefore().run(),
        "table-row-after": () => chain.addRowAfter().run(),
        "table-column-before": () => chain.addColumnBefore().run(),
        "table-column-after": () => chain.addColumnAfter().run(),
        "table-delete-row": () => !editor.isActive("tableHeader") && chain.deleteRow().run(),
        "table-delete-column": () => chain.deleteColumn().run(),
        "table-delete": () => chain.deleteTable().run(),
        "delete-element": () =>
          selected
            ? chain
                .deleteRange({ from: selected.pos, to: selected.pos + selected.node.nodeSize })
                .run()
            : false,
        "figure-to-image": () =>
          selected?.node.type.name === "figure" &&
          chain
            .insertContentAt({ from: selected.pos, to: selected.pos + selected.node.nodeSize }, [
              {
                type: "paragraph",
                content: [
                  {
                    type: "image",
                    attrs: { src: selected.node.attrs.src, alt: selected.node.attrs.alt },
                  },
                ],
              },
              ...selected.node.toJSON().content,
            ])
            .run(),
        unwrap: () => {
          const target = ancestor(editor, ["blockquote", "callout", "details"]);
          if (!target) return false;
          const title = target.node.attrs.title;
          return chain
            .insertContentAt({ from: target.pos, to: target.pos + target.node.nodeSize }, [
              ...(title ? [{ type: "paragraph", content: [{ type: "text", text: title }] }] : []),
              ...target.node.toJSON().content,
            ])
            .run();
        },
        "exit-block": () => {
          const target = ancestor(editor, [
            "codeBlock",
            "inlineMath",
            "blockMath",
            "blockquote",
            "callout",
            "details",
          ]);
          if (!target) return false;
          const pos = target.pos + target.node.nodeSize;
          return chain
            .insertContentAt(pos, { type: "paragraph" })
            .setTextSelection(pos + 1)
            .run();
        },
        "list-paragraph": () => {
          const target = ancestor(editor, ["listItem", "taskItem"]);
          if (!target) return false;
          const list = ancestor(editor, ["bulletList", "orderedList", "taskList"]);
          return chain
            .updateAttributes(list!.node.type.name, { tight: false })
            .insertContentAt(target.pos + target.node.nodeSize - 1, { type: "paragraph" })
            .run();
        },
        "math-convert": () => {
          if (!selected) return false;
          const node = {
            type: selected.node.type.name === "inlineMath" ? "blockMath" : "inlineMath",
            attrs: { latex: selected.node.attrs.latex },
          };
          return chain
            .insertContentAt(
              { from: selected.pos, to: selected.pos + selected.node.nodeSize },
              node,
            )
            .run();
        },
      };
      return actions[id]?.() ?? false;
    });
  };
  return run;
}
