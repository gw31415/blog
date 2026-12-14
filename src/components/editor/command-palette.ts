import {
  EDITOR_BODY_COMPOSITION_IDLE,
  EDITOR_BODY_TOOL_STATUS,
  EDITOR_PALETTE_OPEN,
  EDITOR_UPLOAD_POSITION,
} from "./editor-events";
import { IMAGE_ACCEPT } from "../../content/image-policy";
import { uploadImage } from "./image-upload";
import {
  BODY_TOOL_COMPOSITION_REASON,
  resumedOrdinaryBodyInput,
  TOOLBAR_COMMANDS,
} from "./mobile-editor-tools";
import { formatCommands } from "./inline-format-contract";
import { createRenderSourceDialog } from "./render-source-dialog";
import { closeHistory } from "@tiptap/pm/history";
import { documentMarkdown } from "./document-markdown";
import { parseArticleMarkdown } from "./markdown";
import { Extension, getMarkRange, type Editor, type JSONContent } from "@tiptap/core";
import { Plugin, TextSelection, NodeSelection } from "@tiptap/pm/state";
import { CONTENT_SCHEMA_VERSION, normalizeDocument, safeUrl } from "../../content/document";

function configureImageForm(
  form: HTMLFormElement,
  submitLabel: string,
  replace?: (settingsUnchanged: () => boolean) => void,
) {
  form.classList.add("document-image-form");
  form.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent = submitLabel;

  const source = form.querySelector<HTMLInputElement>('input[name="src"]')!;
  const alt = form.querySelector<HTMLInputElement>('input[name="alt"]')!;
  const href = form.querySelector<HTMLInputElement>('input[name="href"]');
  const alert = form.querySelector<HTMLElement>('[role="alert"]')!;
  const alertAnchor = alert.nextSibling;
  let flaggedUrl: HTMLInputElement | null = null;
  const validUrlField = (input: HTMLInputElement) =>
    input === source
      ? Boolean(input.value) && safeUrl(input.value, true)
      : !input.value || safeUrl(input.value);
  const clearUrlError = () => {
    flaggedUrl?.removeAttribute("aria-invalid");
    flaggedUrl?.removeAttribute("aria-describedby");
    flaggedUrl = null;
    alert.textContent = "";
    form.insertBefore(alert, alertAnchor);
  };
  form.addEventListener("input", (event) => {
    if (flaggedUrl && event.target === flaggedUrl && validUrlField(flaggedUrl)) clearUrlError();
  });
  source.inputMode = "url";
  source.setAttribute("aria-required", "true");
  if (href) href.inputMode = "url";

  const hint = document.createElement("span");
  hint.className = "document-image-hint";
  hint.id = "document-image-alt-hint";
  hint.textContent = "画像が伝える内容を短く。飾りだけなら空欄に";
  const altLabel = alt.closest("label")!;
  altLabel.parentElement!.insertBefore(hint, altLabel.nextSibling);
  alt.setAttribute("aria-describedby", hint.id);

  if (replace) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "document-image-replace";
    button.textContent = "画像ファイルを差し替え";
    const settings = Array.from(form.querySelectorAll("input[name], textarea[name]"));
    const values = () =>
      settings.map((field) =>
        field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
          ? field.value
          : "",
      );
    const initial = values();
    const settingsUnchanged = () => values().every((value, index) => value === initial[index]);
    const replaceHint = document.createElement("span");
    replaceHint.id = "document-image-replace-hint";
    replaceHint.className = "document-image-hint";
    replaceHint.setAttribute("role", "status");
    const updateReplacement = () => {
      if (settingsUnchanged()) {
        button.removeAttribute("aria-disabled");
        button.removeAttribute("aria-describedby");
        replaceHint.textContent = "";
      } else {
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("aria-describedby", replaceHint.id);
        replaceHint.textContent = "差し替える前に設定を更新してください";
      }
    };
    form.addEventListener("input", updateReplacement);
    form.addEventListener("change", updateReplacement);
    button.addEventListener("click", () => {
      updateReplacement();
      if (settingsUnchanged()) replace(settingsUnchanged);
    });
    const sourceLabel = source.closest("label")!;
    const afterSource = sourceLabel.nextSibling;
    sourceLabel.parentElement!.insertBefore(button, afterSource);
    sourceLabel.parentElement!.insertBefore(replaceHint, afterSource);
  }

  if (href) {
    const group = document.createElement("fieldset");
    group.className = "document-image-details";
    const legend = document.createElement("legend");
    legend.textContent = "画像の詳細（任意）";
    group.appendChild(legend);
    form.querySelector(".document-command-fields")!.appendChild(group);
    for (const name of ["title", "href", "linkTitle"])
      group.appendChild(form.querySelector(`input[name="${name}"]`)!.closest("label")!);
  }

  form.addEventListener(
    "submit",
    (event) => {
      const invalid = !validUrlField(source)
        ? {
            input: source,
            message: source.value.trim()
              ? "画像のURLを確認してください"
              : "画像のURLを入力してください",
          }
        : href && !validUrlField(href)
          ? { input: href, message: "リンク先のURLを確認してください" }
          : null;
      if (!invalid) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearUrlError();
      flaggedUrl = invalid.input;
      const label = invalid.input.closest("label")!;
      label.parentElement!.insertBefore(alert, label.nextSibling);
      alert.textContent = invalid.message;
      invalid.input.setAttribute("aria-invalid", "true");
      invalid.input.setAttribute("aria-describedby", alert.id);
      invalid.input.focus();
    },
    true,
  );
}

export interface PaletteCommand {
  id: string;
  label: string;
  aliases: string;
  group: string;
  hint: string;
  block?: boolean;
}
const entry = (
  id: string,
  label: string,
  aliases = "",
  block = false,
  group = "本文",
  hint = "",
): PaletteCommand => ({ id, label, aliases, block, group, hint });
export const COMMANDS: PaletteCommand[] = [
  entry("paragraph", "段落", "text 本文 p"),
  ...([2, 3, 4] as const).map((n) =>
    entry(
      `heading-${n}`,
      `見出し H${n}`,
      `h${n} 見出し${n}`,
      true,
      "本文",
      "#".repeat(n - 1) + " Space",
    ),
  ),
  entry("blockquote", "引用", "quote 引用文", true),
  entry("divider", "区切り線", "hr separator", true),
  entry("bullet-list", "箇条書き", "ul bullet リスト", true, "リスト"),
  entry("ordered-list", "番号付きリスト", "ol number 番号", true, "リスト"),
  entry("task-list", "タスクリスト", "todo checkbox チェック", true, "リスト"),
  ...[
    ["strong", "重要", "strong 重要性"],
    ["bold", "太字", "bold b"],
    ["italic", "イタリック", "italic i 斜体"],
    ["underline", "下線", "underline u"],
    ["em", "強調（傍点）", "emphasis 傍点"],
    ["mark", "ハイライト", "highlight マーカー"],
    ["sub", "下付き", "subscript"],
    ["sup", "上付き", "superscript"],
    ["strike", "打ち消し線", "strikethrough 削除線"],
    ["inline-code", "インラインコード", "code-inline コード文字"],
    ["link", "リンク", "url reference-link autolink"],
    ["hard-break", "強制改行", "br 改行 hardbreak"],
    ["soft-break", "ソフト改行", "softbreak ソース改行"],
    ["literal-text", "文字として挿入", "escape entity 記号"],
  ].map(([id, label, aliases]) => entry(id, label, aliases, false, "書式")),
  entry(
    "code-block",
    "コードブロック",
    "code fence コード 文字図 text-diagram",
    true,
    "コード・数式",
  ),
  entry("math-inline", "インライン数式", "inline-math 文中数式", false, "コード・数式"),
  entry("math-block", "ブロック数式", "display-math 数式ブロック", true, "コード・数式"),
  entry("mermaid", "Mermaid", "diagram フロー図", true, "コード・数式"),
  entry("note", "INFO・補足", "info note 補足", true, "補足・構造"),
  entry("warning", "WARN・警告", "warn warning 注意", true, "補足・構造"),
  entry("dropdown", "トグル", "details toggle 折り畳み", true, "補足・構造"),
  entry("image", "URLから画像", "img 画像 linked-image", false, "画像・表"),
  entry("upload-image", "画像をアップロード", "upload 画像選択", false, "画像・表"),
  entry("figure", "図", "caption キャプション", true, "画像・表"),
  entry("table", "表", "grid table テーブル", true, "画像・表"),
  ...[
    ["edit-element", "選択要素を編集", "edit-image edit-math edit-code"],
    ["unlink", "リンク解除", ""],
    ["clear-inline-formatting", "文字書式を解除", ""],
    ["unwrap", "コンテナを解除", ""],
    ["exit-block", "ブロックの外へ", ""],
    ["indent", "リストを深く", ""],
    ["outdent", "リストを浅く", ""],
    ["list-start", "開始番号", ""],
    ["list-spacing", "リストの間隔", "tight loose"],
    ["list-paragraph", "同じ項目に段落追加", ""],
    ["task-check", "タスクを完了", ""],
    ["task-uncheck", "タスクを未完了", ""],
    ["code-language", "コード言語", ""],
    ["figure-to-image", "図を画像と段落へ", ""],
    ["math-convert", "数式の配置を変換", ""],
    ["mermaid-to-code", "Mermaidを文字図へ", ""],
    ["table-row-before", "前にデータ行を追加", ""],
    ["table-row-after", "後にデータ行を追加", ""],
    ["table-column-before", "前に列を追加", ""],
    ["table-column-after", "後に列を追加", ""],
    ["table-delete-row", "行を削除", ""],
    ["table-delete-column", "列を削除", ""],
    ["table-align", "列の配置", ""],
    ["table-delete", "表を削除", ""],
    ["delete-element", "選択要素を削除", "Undoで戻せます"],
  ].map(([id, label, aliases]) => entry(id, label, aliases, false, "選択要素")),
];
const toolbarCommand = (control: HTMLButtonElement | null) => {
  const id = control?.dataset.toolbarInsert;
  return id && TOOLBAR_COMMANDS.has(id) ? COMMANDS.find((command) => command.id === id) : undefined;
};
const canFormatDuringUpload = (id: string) => id === "bold" || id === "italic";

export function searchCommands(query: string) {
  const q = query.toLowerCase().replace(/^\//, "");
  return COMMANDS.filter((c) => `${c.id} ${c.label} ${c.aliases}`.toLowerCase().includes(q));
}
function ancestor(editor: Editor, names: string[]) {
  const { $from } = editor.state.selection;
  if (
    editor.state.selection instanceof NodeSelection &&
    names.includes(editor.state.selection.node.type.name)
  )
    return { node: editor.state.selection.node, pos: editor.state.selection.from };
  for (let d = $from.depth; d > 0; d--)
    if (names.includes($from.node(d).type.name))
      return { node: $from.node(d), pos: $from.before(d) };
  return null;
}
const structuralFormat = new Set([
  "paragraph",
  "blockquote",
  "bullet-list",
  "ordered-list",
  "task-list",
]);
function figureBoundaryReason(editor: Editor): string {
  const { selection, doc } = editor.state;
  const { $from, $to, from, to } = selection;
  // A block conversion can lift out of a fixed-content parent even when can() succeeds.
  for (const endpoint of [$from, $to]) {
    for (let depth = endpoint.depth; depth > 0; depth--) {
      const type = endpoint.node(depth).type.name;
      if (type === "figure") return "図の説明は段落のまま編集してください";
    }
  }
  let crossesContainer = false;
  if (from < to)
    doc.nodesBetween(from, to, (node) => {
      if (node.type.name === "figure") crossesContainer = true;
      return !crossesContainer;
    });
  return crossesContainer ? "段落の種類を変える範囲から図を外してください" : "";
}
function structuralFormatReason(editor: Editor, id: string): string {
  return id.startsWith("heading-") || structuralFormat.has(id) ? figureBoundaryReason(editor) : "";
}
function reason(editor: Editor, c: PaletteCommand): string {
  const structural = structuralFormatReason(editor, c.id);
  if (structural) return structural;
  const source = editor.isActive("codeBlock");
  const cell = editor.isActive("table");
  if (
    source &&
    !["exit-block", "code-language", "mermaid-to-code", "edit-element", "delete-element"].includes(
      c.id,
    )
  )
    return "ソース内では本文の操作を実行できません";
  if (cell && c.block) return "表セル内にはこのブロックを挿入できません";
  if (c.id === "soft-break" && (cell || !editor.isActive("paragraph")))
    return "ソフト改行は通常段落内のみです";
  if (c.id === "table-delete-row" && editor.isActive("tableHeader"))
    return "先頭ヘッダー行は削除できません";
  if (c.id.startsWith("table-") && !cell) return "表のセルを選択してください";
  if (c.group === "選択要素") {
    const types =
      c.id.startsWith("list-") || ["indent", "outdent"].includes(c.id)
        ? ["listItem", "taskItem"]
        : c.id.startsWith("task-")
          ? ["taskItem"]
          : c.id === "figure-to-image"
            ? ["figure"]
            : c.id === "math-convert"
              ? ["inlineMath", "blockMath"]
              : ["code-language", "mermaid-to-code"].includes(c.id)
                ? ["codeBlock"]
                : c.id === "unwrap"
                  ? ["blockquote", "callout", "details"]
                  : null;
    if (types && !ancestor(editor, types)) return "対象の要素を選択してください";
    if (c.id === "unlink" && !editor.isActive("link")) return "リンクを選択してください";
  }
  return "";
}
interface Field {
  name: string;
  label: string;
  value?: string;
  multiline?: boolean;
  type?: string;
  choices?: Array<string | { value: string; label: string }>;
  mermaid?: boolean;
}
const dragover = (event: DragEvent) => {
  if (
    Array.from(event.dataTransfer?.items ?? []).some(
      (item) => item.kind === "file" && item.type.startsWith("image/"),
    )
  )
    event.preventDefault();
};
const restoredRange = (value: unknown) => {
  if (
    !value ||
    typeof value !== "object" ||
    !("from" in value) ||
    !("to" in value) ||
    typeof value.from !== "number" ||
    typeof value.to !== "number"
  )
    return undefined;
  return { from: value.from, to: value.to };
};
export function createCommandPalette(editor: Editor, postId?: string) {
  let dialog: HTMLDialogElement | null = null;
  let currentCommand: string | undefined;
  let choosingSlash = false;
  let saved = editor.state.selection;
  let slash: { from: number; to: number } | null = null;
  const dialogHost = editor.view.dom.closest("[data-qstyle-boundary]") ?? document.body;
  const editingViewport = editor.view.dom.closest("[data-virtual-keyboard-viewport]");
  let suggestions: HTMLDivElement | null = null;
  let releaseSuggestions: (() => void) | undefined;
  let releasePopover: (() => void) | undefined;
  const close = () => {
    releaseSuggestions?.();
    releaseSuggestions = undefined;
    suggestions?.remove();
    suggestions = null;
    releasePopover?.();
    releasePopover = undefined;
    const dock = dialog?.closest(".editor-dock");
    dock?.classList.remove("editor-dock--source");
    if (dialog?.open) dialog.close();
    dialog?.remove();
    dialog = null;
  };
  const restore = () => {
    if (editor.state.doc !== saved.$from.doc) return false;
    // Dispatching an identical selection still clears ProseMirror's pending typing marks.
    if (!editor.state.selection.eq(saved))
      editor.view.dispatch(editor.state.tr.setSelection(saved));
    return true;
  };
  const commit = (operation: () => boolean) => {
    const original = editor.state;
    try {
      if (!restore())
        throw new Error("本文が変わりました。入力を控えてからフォームを開き直してください");
      if (!choosingSlash) editor.view.dispatch(closeHistory(editor.state.tr));
      if (slash) editor.commands.deleteRange(slash);
      if (!operation()) throw new Error("この位置では実行できません");
      if (currentCommand === "table-row-before" || currentCommand === "table-row-after") {
        const tr = editor.state.tr;
        tr.doc.descendants((table, pos) => {
          if (table.type.name !== "table") return true;
          let offset = pos + 1;
          table.forEach((row, _, index) => {
            if (index > 0) {
              let cellPos = offset + 1;
              row.forEach((cell) => {
                if (cell.type.name === "tableHeader")
                  tr.setNodeMarkup(cellPos, editor.schema.nodes.tableCell, cell.attrs);
                cellPos += cell.nodeSize;
              });
            }
            offset += row.nodeSize;
          });
          return false;
        });
        if (tr.docChanged) editor.view.dispatch(tr);
      }
      if ([...Object.keys(formatCommands), "inline-code", "link"].includes(currentCommand ?? "")) {
        const tr = editor.state.tr;
        tr.doc.descendants((node, pos) => {
          if (!node.isInline || node.isText) return;
          for (const mark of node.marks)
            if (
              node.type.name === "inlineMath" ||
              (node.type.name === "image" && mark.type.name !== "link") ||
              (node.type.name.endsWith("Break") && mark.type.name === "code")
            )
              tr.removeMark(pos, pos + node.nodeSize, mark);
        });
        if (tr.docChanged) editor.view.dispatch(tr);
      }
      normalizeDocument(editor.getJSON(), { editing: true });
      editor.view.dispatch(closeHistory(editor.state.tr));
      slash = null;
      close();
      editor.view.focus();
    } catch (error) {
      if (editor.state !== original) editor.view.updateState(original);
      const message = dialog?.querySelector("[role=alert]");
      if (message) message.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  type FormOptions = { submitLabel?: string; removeLink?: () => void };
  const form = (
    title: string,
    fields: Field[],
    apply: (values: Record<string, string>) => boolean,
    options?: FormOptions,
  ) => {
    close();
    dialog = document.createElement("dialog");
    dialog.className = "document-command-dialog";
    dialog.dataset.commandForm = "";
    dialog.setAttribute("aria-label", title);
    const source = fields.find((field) => field.mermaid || field.name === "latex");
    if (source) {
      const math = ancestor(editor, ["inlineMath", "blockMath"]);
      const sourceDialog = dialog;
      let observer: MutationObserver | undefined;
      const mountSource = () => {
        if (
          !editor.view.dom
            .closest("[data-virtual-keyboard-viewport]")
            ?.querySelector(".editor-dock")
        )
          return;
        observer?.disconnect();
        createRenderSourceDialog({
          dialog: sourceDialog,
          host: editor.view.dom,
          title,
          name: source.name,
          source: source.value ?? "",
          kind: source.mermaid
            ? "mermaid"
            : math?.node.type.name === "inlineMath" || currentCommand === "math-inline"
              ? "inlineMath"
              : "blockMath",
          cancel: () => {
            close();
            editor.view.focus();
          },
          apply: (value) => commit(() => apply({ [source.name]: value })),
        });
        sourceDialog.addEventListener("cancel", () => close());
      };
      observer = new MutationObserver(mountSource);
      observer.observe(dialogHost, { childList: true, subtree: true });
      releasePopover = () => observer?.disconnect();
      mountSource();
      return;
    }

    const heading = document.createElement("h2");
    heading.textContent = title;
    const f = document.createElement("form");
    const fieldGroup = document.createElement("div");
    fieldGroup.className = "document-command-fields";
    const tableSummary = document.createElement("p");
    tableSummary.className = "document-table-summary";
    tableSummary.setAttribute("role", "status");
    const tableInputs = () => Array.from(fieldGroup.querySelectorAll<HTMLInputElement>("input"));
    const clearTableError = (input: HTMLInputElement | undefined) => {
      input?.removeAttribute("aria-invalid");
      input?.removeAttribute("aria-describedby");
      alert.textContent = "";
    };
    const updateTableSummary = () => {
      const [cols, rows] = tableInputs();
      const summary =
        cols && rows && cols.validity.valid && rows.validity.valid
          ? cols.valueAsNumber + "列・全" + (rows.valueAsNumber + 1) + "行（うち見出し1行）"
          : "見出し1行はデータ行数に含めません";
      if (tableSummary.textContent !== summary) tableSummary.textContent = summary;
    };
    const applyButton = document.createElement("button");
    const alert = document.createElement("p");
    alert.setAttribute("role", "alert");
    alert.id = "document-command-error";
    const fieldError = (input: HTMLInputElement, message: string) => {
      alert.textContent = message;
      if (currentCommand !== "table") applyButton.disabled = true;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", alert.id);
      input.focus({ preventScroll: true });
    };
    for (const field of fields) {
      const label = document.createElement("label");
      label.textContent = field.label;
      const input = field.choices
        ? document.createElement("select")
        : field.multiline
          ? document.createElement("textarea")
          : document.createElement("input");
      if (input instanceof HTMLSelectElement)
        for (const choice of field.choices ?? []) {
          const option = document.createElement("option");
          option.value = typeof choice === "string" ? choice : choice.value;
          option.textContent = typeof choice === "string" ? choice : choice.label;
          input.appendChild(option);
        }
      input.addEventListener("input", () => {
        if (f.matches(".document-image-form") && f.querySelector('input[aria-invalid="true"]'))
          return;
        if (currentCommand === "table") {
          updateTableSummary();
          const flagged = tableInputs().find((control) => control.hasAttribute("aria-invalid"));
          if (!flagged || (flagged === input && flagged.validity.valid)) clearTableError(flagged);
          return;
        }
        if (applyButton.disabled) {
          const inputs = Array.from(fieldGroup.querySelectorAll<HTMLInputElement>("input"));
          if (currentCommand === "link") {
            const value = inputs.find((control) => control.name === "href")?.value.trim();
            const linkText = inputs.find((control) => control.name === "text")?.value.trim();
            if (!value || !safeUrl(value) || !linkText) return;
          }
          applyButton.disabled = false;
        }
        for (const invalid of fieldGroup.querySelectorAll('[aria-invalid="true"]')) {
          invalid.removeAttribute("aria-invalid");
          invalid.removeAttribute("aria-describedby");
        }
        alert.textContent = "";
      });
      input.name = field.name;
      input.value = field.value ?? "";
      if (input instanceof HTMLInputElement) {
        input.type = field.type ?? "text";
        if (currentCommand === "link" && field.name === "href") {
          input.placeholder = "https://example.com";
          // Relative paths and fragment links are valid here, even though type="url" rejects them.
          input.inputMode = "url";
          input.setAttribute("autocapitalize", "none");
          input.setAttribute("autocorrect", "off");
          input.spellcheck = false;
        }
      }
      label.appendChild(input);
      fieldGroup.appendChild(label);
    }
    applyButton.textContent = options?.submitLabel ?? "適用";
    applyButton.type = "submit";
    const cancel = document.createElement("button");
    cancel.textContent = "キャンセル";
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      close();
      editor.view.focus();
    });
    const actions = document.createElement("div");
    actions.className = "document-command-actions";
    if (options?.removeLink) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "リンクを解除";
      remove.addEventListener("click", options.removeLink);
      actions.appendChild(remove);
    }
    [cancel, applyButton].forEach((child) => actions.appendChild(child));
    f.appendChild(fieldGroup);
    if (currentCommand === "table") f.appendChild(tableSummary);
    f.appendChild(alert);
    f.appendChild(actions);
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      if (currentCommand === "table") {
        const inputs = tableInputs();
        clearTableError(inputs.find((control) => control.hasAttribute("aria-invalid")));
        const input = inputs.find((control) => !control.validity.valid);
        if (input) {
          const name = input.name === "cols" ? "列数" : "データ行数";
          fieldError(
            input,
            name + "は" + input.min + "〜" + input.max + "の整数で入力してください",
          );
          return;
        }
      }
      if (currentCommand === "link") {
        const href = f.querySelector<HTMLInputElement>('input[name="href"]')!;
        const text = f.querySelector<HTMLInputElement>('input[name="text"]')!;
        const value = href.value.trim();
        if (!value || !safeUrl(value)) {
          fieldError(href, "URLの形式を確認してください\n例：https://example.com");
          return;
        }
        if (!text.value.trim()) {
          fieldError(text, "リンクにする文章を入力してください");
          return;
        }
      }
      commit(() =>
        apply(
          Object.fromEntries(
            Array.from(new FormData(f), ([key, value]) => {
              if (typeof value !== "string") throw new Error("テキストを入力してください");
              return [key, value];
            }),
          ),
        ),
      );
    });
    [heading, f].forEach((child) => dialog!.appendChild(child));
    dialogHost.appendChild(dialog);
    dialog.addEventListener("cancel", () => close());
    if (currentCommand === "table" || currentCommand === "link") {
      dialog.classList.add(
        "document-insert-popover",
        currentCommand === "table" ? "document-table-popover" : "document-link-popover",
      );
      heading.remove();
      if (currentCommand === "table") {
        f.noValidate = true;
        applyButton.textContent = title;
        const times = document.createElement("span");
        times.textContent = "×";
        times.setAttribute("aria-hidden", "true");
        fieldGroup.insertBefore(times, fieldGroup.children[1]);
        for (const input of tableInputs()) {
          input.min = input.name === "cols" ? "1" : "0";
          input.max = input.name === "cols" ? "30" : "100";
          input.required = true;
        }
        updateTableSummary();
      }
      const popup = dialog;
      const visibleAnchor = () =>
        [
          ...dialogHost.querySelectorAll<HTMLElement>(
            `.editor-formatting [data-toolbar-insert="${currentCommand}"], [data-toolbar-insert-anchor]`,
          ),
        ].find((control) => control.getClientRects().length);
      const visualViewport = window.visualViewport;
      const position = () => {
        const gap = 8;
        const viewLeft = (visualViewport?.offsetLeft ?? 0) + gap;
        const viewTop = (visualViewport?.offsetTop ?? 0) + gap;
        const viewRight = viewLeft + (visualViewport?.width ?? window.innerWidth) - gap * 2;
        const viewBottom = viewTop + (visualViewport?.height ?? window.innerHeight) - gap * 2;
        const rect =
          visibleAnchor()?.getBoundingClientRect() ?? editor.view.dom.getBoundingClientRect();
        popup.style.maxWidth = `${Math.max(0, viewRight - viewLeft)}px`;
        popup.style.maxHeight = `${Math.max(0, viewBottom - viewTop)}px`;
        // Keep the original anchor when it fits; a short keyboard viewport may need the entire pane.
        const height = popup.getBoundingClientRect().height;
        const width = popup.getBoundingClientRect().width;
        popup.style.left = `${Math.max(viewLeft, Math.min(viewRight - width, rect.left + (rect.width - width) / 2))}px`;
        popup.style.top = `${Math.max(viewTop, Math.min(viewBottom, rect.top - gap) - height)}px`;
      };
      let frame = 0;
      const schedulePosition = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          position();
        });
      };
      const dismiss = (event: Event) => {
        if (
          event.target instanceof Node &&
          !popup.contains(event.target) &&
          !visibleAnchor()?.contains(event.target)
        )
          close();
      };
      const dismissForInsertMenu = (event: MouseEvent) => {
        const target = event.target;
        if (
          target instanceof Element &&
          dialogHost.contains(target) &&
          target.closest("[data-toolbar-insert-anchor]")
        )
          close();
      };
      const escape = (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.isComposing) {
          close();
          editor.view.focus();
        }
      };
      popup.show();
      position();
      const resize = new ResizeObserver(schedulePosition);
      resize.observe(popup);
      if (editingViewport) resize.observe(editingViewport);
      visualViewport?.addEventListener("resize", schedulePosition);
      visualViewport?.addEventListener("scroll", schedulePosition);
      document.addEventListener("pointerdown", dismiss);
      document.addEventListener("click", dismissForInsertMenu, true);
      document.addEventListener("keydown", escape);
      window.addEventListener("resize", schedulePosition);
      window.addEventListener("scroll", schedulePosition, true);
      releasePopover = () => {
        cancelAnimationFrame(frame);
        resize.disconnect();
        visualViewport?.removeEventListener("resize", schedulePosition);
        visualViewport?.removeEventListener("scroll", schedulePosition);
        document.removeEventListener("pointerdown", dismiss);
        document.removeEventListener("click", dismissForInsertMenu, true);
        document.removeEventListener("keydown", escape);
        window.removeEventListener("resize", schedulePosition);
        window.removeEventListener("scroll", schedulePosition, true);
      };
      const text = fieldGroup.querySelector<HTMLInputElement>('input[name="text"]');
      const first =
        currentCommand === "link" && text?.value
          ? fieldGroup.querySelector<HTMLInputElement>('input[name="href"]')
          : fieldGroup.querySelector<HTMLInputElement>("input");
      first?.focus({ preventScroll: true });
    } else dialog.showModal();
  };
  const insert = (node: JSONContent) => {
    if (!editor.schema.nodes[node.type!].isBlock) return editor.commands.insertContent(node);
    const { $from } = editor.state.selection;
    if ($from.depth === 0) return editor.commands.insertContentAt(editor.state.selection.to, node);
    const empty = $from.parent.type.name === "paragraph" && !$from.parent.content.size;
    return editor.commands.insertContentAt(
      empty ? { from: $from.before(), to: $from.after() } : $from.after(),
      node,
    );
  };
  const uploadNotice = document.createElement("div");
  uploadNotice.className = "document-upload-status";
  let releaseUploadPosition: (() => void) | undefined;
  const clearUploadNotice = () => {
    releaseUploadPosition?.();
    releaseUploadPosition = undefined;
    uploadNotice.remove();
    editingViewport?.dispatchEvent(new Event(EDITOR_UPLOAD_POSITION));
  };
  const showUploadNotice = () => {
    if (uploadNotice.isConnected) return;
    dialogHost.appendChild(uploadNotice);
    const visual = window.visualViewport;
    const dock = editingViewport?.querySelector(".editor-dock");
    const place = () => {
      const gap = 8;
      const top = (visual?.offsetTop ?? 0) + gap;
      const bottom = top + (visual?.height ?? window.innerHeight) - gap * 2;
      const left = (visual?.offsetLeft ?? 0) + gap;
      const right = left + (visual?.width ?? window.innerWidth) - gap * 2;
      const dockTop = dock?.getBoundingClientRect().top ?? bottom;
      uploadNotice.style.bottom = "auto";
      uploadNotice.style.transform = "none";
      uploadNotice.style.maxHeight = `${Math.max(0, bottom - top)}px`;
      uploadNotice.style.setProperty("--upload-visible-width", `${Math.max(0, right - left)}px`);
      const { height, width } = uploadNotice.getBoundingClientRect();
      const preferredLeft = window.matchMedia("(max-width: 600px)").matches
        ? gap
        : (document.documentElement.clientWidth - width) / 2;
      uploadNotice.style.left = `${Math.max(left, Math.min(right - width, preferredLeft))}px`;
      uploadNotice.style.top = `${Math.max(top, Math.min(bottom, dockTop - gap) - height)}px`;
      editingViewport?.dispatchEvent(new Event(EDITOR_UPLOAD_POSITION));
    };
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(uploadNotice);
    if (dock) resize.observe(dock);
    if (editingViewport) resize.observe(editingViewport);
    visual?.addEventListener("resize", schedule);
    visual?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    releaseUploadPosition = () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visual?.removeEventListener("resize", schedule);
      visual?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
    place();
  };
  const uploadStatus = document.createElement("span");
  uploadNotice.appendChild(uploadStatus);
  const uploadActions = document.createElement("div");
  uploadActions.className = "document-command-actions";
  // As with the editor dock, keep pointer presses from moving focus and the layout
  // between pointerdown and the trusted click that opens the native file picker.
  uploadActions.addEventListener("mousedown", (event) => event.preventDefault());
  uploadNotice.appendChild(uploadActions);
  const retryUpload = document.createElement("button");
  retryUpload.type = "button";
  retryUpload.dataset.uploadPrimary = "";
  retryUpload.textContent = "画像を選び直す";
  let retrySelection: (() => void) | undefined;
  retryUpload.addEventListener("click", () => {
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    retrySelection?.();
  });
  const dismissUpload = document.createElement("button");
  dismissUpload.type = "button";
  dismissUpload.textContent = "閉じる";
  dismissUpload.addEventListener("click", () => {
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    clearUploadNotice();
    editor.view.dom.focus({ preventScroll: true });
  });
  uploadStatus.setAttribute("role", "status");
  let uploading = false;
  let editGeneration = 0;
  const uploadImages = async (
    files: File[],
    position = saved.from,
    replace = false,
    requestedSlash: typeof slash = null,
  ) => {
    if (!editor.isEditable || editor.isDestroyed) return;
    const generation = editGeneration;
    if (uploading) {
      uploadStatus.textContent = "別の画像を処理中です。完了後にもう一度追加してください";
      return;
    }
    showUploadNotice();
    if (position < 0 || position > editor.state.doc.content.size) {
      uploadStatus.textContent = "画像を入れる位置が変わりました。本文で位置を選び直してください";
      uploadActions.appendChild(dismissUpload);
      return;
    }
    if (!postId) {
      uploadStatus.textContent = "記事を作成してから画像を追加してください";
      return;
    }
    // The upload owns only the slash already associated with its picker.
    let uploadSlash = requestedSlash;
    const uploadSlashText = requestedSlash
      ? editor.state.doc.textBetween(requestedSlash.from, requestedSlash.to)
      : null;
    let resumeCursor: import("@tiptap/pm/state").SelectionBookmark | undefined;
    let replacementPosition = position;
    let replacementDeleted = false;
    const originalNode = replace ? editor.state.doc.nodeAt(position) : null;
    // Map the insertion point through edits made while the request is in flight.
    let bookmark: import("@tiptap/pm/state").SelectionBookmark = TextSelection.create(
      editor.state.doc,
      position,
    ).getBookmark();
    const mapPosition = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      bookmark = bookmark.map(transaction.mapping);
      resumeCursor = resumeCursor?.map(transaction.mapping);
      if (uploadSlash && transaction.docChanged) {
        const from = transaction.mapping.mapResult(uploadSlash.from, 1);
        const to = transaction.mapping.mapResult(uploadSlash.to, -1);
        uploadSlash =
          from.deleted || to.deleted || from.pos >= to.pos ? null : { from: from.pos, to: to.pos };
      }
      if (replace) {
        const mapped = transaction.mapping.mapResult(replacementPosition);
        replacementPosition = mapped.pos;
        replacementDeleted ||= mapped.deleted;
      }
    };
    editor.on("transaction", mapPosition);
    uploading = true;
    updateToolbar();
    retryUpload.remove();
    dismissUpload.remove();
    retrySelection = undefined;
    uploadStatus.textContent = "画像をアップロード中…";
    try {
      for (const file of files) {
        const url = await uploadImage(file, postId, (message) => {
          uploadStatus.textContent = message;
        });
        if (editor.isDestroyed) return;
        if (editor.view.composing) {
          uploadStatus.textContent = "入力の確定後に画像を挿入します…";
          const deadline = Date.now() + 15_000;
          while (!editor.isDestroyed && editor.view.composing && Date.now() < deadline)
            await new Promise<void>((resolve) => setTimeout(resolve, 50));
          if (editor.isDestroyed) return;
          if (editor.view.composing) throw new Error("変換を確定してから画像を選び直してください");
        }
        if (!editor.isEditable || generation !== editGeneration)
          throw new Error("編集を終了したため、画像を本文には挿入しませんでした");
        resumeCursor = editor.state.selection.getBookmark();
        const storedMarks = editor.state.storedMarks;
        try {
          editor.view.dispatch(
            closeHistory(editor.state.tr.setSelection(bookmark.resolve(editor.state.doc))),
          );
          if (replace) {
            const node = editor.state.doc.nodeAt(replacementPosition);
            if (
              replacementDeleted ||
              !node ||
              node.type !== originalNode?.type ||
              node.attrs.src !== originalNode.attrs.src
            )
              throw new Error("差し替え対象が変更されました。画像は管理画面から確認できます");
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(
                replacementPosition,
                undefined,
                { ...node.attrs, src: url },
                node.marks,
              ),
            );
            editor.view.dispatch(closeHistory(editor.state.tr));
            continue;
          }
          if (uploadSlash) {
            const chosen = uploadSlash;
            uploadSlash = null;
            if (editor.state.doc.textBetween(chosen.from, chosen.to) === uploadSlashText)
              editor.commands.deleteRange(chosen);
          }
          if (
            !insert({
              type: "figure",
              attrs: { src: url, alt: "" },
              content: [{ type: "paragraph" }],
            })
          )
            throw new Error("この位置には画像を挿入できません");
          editor.view.dispatch(closeHistory(editor.state.tr));
          bookmark = editor.state.selection.getBookmark();
        } finally {
          if (resumeCursor && !editor.isDestroyed) {
            const selection = resumeCursor.resolve(editor.state.doc);
            resumeCursor = undefined;
            if (!selection.eq(editor.state.selection) || editor.state.storedMarks !== storedMarks)
              editor.view.dispatch(
                editor.state.tr.setSelection(selection).setStoredMarks(storedMarks),
              );
          }
        }
      }
      clearUploadNotice();
    } catch (error) {
      uploadStatus.textContent = error instanceof Error ? error.message : String(error);
      if (!replace && editor.isEditable && !editor.isDestroyed) {
        const current = editor.state.doc;
        const failedPosition = bookmark.resolve(current).from;
        retrySelection = () => {
          const next = editor.state.doc === current ? failedPosition : editor.state.selection.from;
          chooseImage(undefined, next);
        };
        uploadActions.appendChild(retryUpload);
      }
      uploadActions.insertBefore(dismissUpload, uploadActions.firstChild);
    } finally {
      uploading = false;
      updateToolbar();
      editor.off("transaction", mapPosition);
    }
  };
  const drop = (event: DragEvent) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const position = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    close();
    slash = null;
    void uploadImages(files, position ?? editor.state.selection.from);
  };

  const paste = (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    slash = null;
    void uploadImages(files, editor.state.selection.from);
  };
  const chooseImage = (
    replacePosition?: number,
    insertionPosition = saved.from,
    requestedSlash: typeof slash = null,
    canAcceptReplacement?: () => boolean,
  ) => {
    const origin = editor.state.doc;
    const generation = editGeneration;
    slash = null;
    if (!canAcceptReplacement) close();
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.multiple = replacePosition === undefined;
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      if (!files.length || editor.isDestroyed || canAcceptReplacement?.() === false) return;
      if (!editor.isEditable || generation !== editGeneration || editor.state.doc !== origin) {
        showUploadNotice();
        uploadStatus.textContent =
          !editor.isEditable || generation !== editGeneration
            ? "ファイル選択中に編集を終了しました。編集を開いて位置を決めて選び直してください"
            : "ファイル選択中に本文が変わりました。本文で位置を決めて選び直してください";
        retryUpload.remove();
        uploadActions.appendChild(dismissUpload);
        return;
      }
      if (canAcceptReplacement) close();
      void uploadImages(
        files,
        replacePosition ?? insertionPosition,
        replacePosition !== undefined,
        requestedSlash,
      );
    });
    input.click();
  };
  editor.view.dom.addEventListener("paste", paste, true);
  editor.view.dom.addEventListener("drop", drop, true);
  editor.view.dom.addEventListener("dragover", dragover);
  const fields = (
    label: string,
    definitions: Field[],
    apply: (v: Record<string, string>) => boolean,
    options?: FormOptions,
  ) => form(label, definitions, apply, options);
  const run = (id: string, query = "") => {
    if (structuralFormatReason(editor, id)) return;
    currentCommand = id;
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
              selected?.node.attrs.latex ?? editor.state.doc.textBetween(saved.from, saved.to),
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
      if (saved.$from.doc !== doc) return;
      const existing = editor.getAttributes("link");
      const linkRange =
        !slash && existing.href
          ? getMarkRange(saved.$from, schema.marks.link, existing)
          : undefined;
      // Prefill the existing link without replacing the real caret on Cancel or Escape.
      if (saved.empty && linkRange) saved = TextSelection.create(doc, linkRange.from, linkRange.to);
      const isExisting = linkRange?.from === saved.from && linkRange?.to === saved.to;
      const originalText = doc.textBetween(saved.from, saved.to, " ");
      const originalDoc = doc;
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
          removeLink: isExisting
            ? () => {
                // A popover opened on an older document must not unlink at stale positions.
                if (editor.state.doc !== originalDoc) {
                  close();
                  editor.view.focus();
                  return;
                }
                commit(() => editor.commands.unsetLink());
              }
            : undefined,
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
      const imageDialog = dialog;
      const imageForm = imageDialog?.querySelector("form");
      if (imageForm) {
        const formDoc = saved.$from.doc;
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
                  saved.from,
                  null,
                  () => dialog === imageDialog && imageForm.isConnected && settingsUnchanged(),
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
      chooseImage(undefined, saved.from, slash);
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
  const open = (
    range?: { from: number; to: number },
    direct?: string,
    initial: Record<string, string> = {},
  ): boolean => {
    if (uploading && (range || !direct || !canFormatDuringUpload(direct))) {
      uploadStatus.textContent = "画像を処理中です。完了後にもう一度お試しください";
      return false;
    }
    slash = range ?? null;
    saved = editor.state.selection;
    close();
    editingViewport?.dispatchEvent(new Event(EDITOR_PALETTE_OPEN));
    if (direct) {
      run(direct);
      for (const [name, value] of Object.entries(initial)) {
        const input = dialog?.querySelector(`[name="${name}"]`);
        if (input instanceof HTMLInputElement) {
          if (input.type === "checkbox") input.checked = value === "true";
          else input.value = value;
        } else if (input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement) {
          input.value = value;
        }
        input?.dispatchEvent(new Event("input"));
      }
      return true;
    }
    const panel = document.createElement("div");
    suggestions = panel;
    panel.className = "document-command-suggestions";
    panel.setAttribute("aria-label", "本文コマンド");
    const list = document.createElement("div");
    list.id = "document-command-options";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "本文コマンド");
    const input = range ? null : document.createElement("input");
    if (input) {
      input.setAttribute("aria-label", "コマンド検索");
      input.placeholder = "コマンドを検索";
      panel.appendChild(input);
    }
    panel.appendChild(list);
    dialogHost.appendChild(panel);
    let index = -1;
    let commands: PaletteCommand[] = [];
    let query = "";
    const position = () => {
      const rect = editor.view.coordsAtPos(saved.from);
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = Math.min(
        top + (viewport?.height ?? window.innerHeight),
        dialogHost.querySelector(".editor-dock")?.getBoundingClientRect().top ?? window.innerHeight,
      );
      panel.style.left = `${Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, rect.left))}px`;
      const below = bottom - rect.bottom - 8;
      const above = rect.top - top - 8;
      const useBelow = below >= Math.min(panel.scrollHeight, 200) || below >= above;
      panel.style.maxHeight = `${Math.max(48, Math.min(224, useBelow ? below : above))}px`;
      panel.style.top = `${useBelow ? rect.bottom + 4 : Math.max(top + 4, rect.top - panel.offsetHeight - 4)}px`;
    };
    const choose = (command: PaletteCommand) => {
      if (structuralFormatReason(editor, command.id)) return;
      releaseSuggestions?.();
      releaseSuggestions = undefined;
      panel.remove();
      suggestions = null;
      choosingSlash = !!slash;
      if (slash) {
        editor.view.dispatch(closeHistory(editor.state.tr).delete(slash.from, slash.to));
        saved = editor.state.selection;
        slash = null;
      }
      try {
        run(command.id, query);
      } finally {
        choosingSlash = false;
      }
    };
    const render = (resetSelection = false) => {
      commands = searchCommands(query).filter((command) => !reason(editor, command));
      index = resetSelection
        ? commands.length === 1
          ? 0
          : -1
        : Math.min(index, commands.length - 1);
      list.replaceChildren();
      if (!commands.length) {
        const empty = document.createElement("p");
        empty.textContent = "候補なし";
        list.appendChild(empty);
      }
      commands.forEach((command, i) => {
        const button = document.createElement("button");
        button.type = "button";
        button.id = `document-command-option-${i}`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(i === index));
        const label = document.createElement("span");
        label.className = "document-command-label";
        label.textContent = command.label;
        const name = document.createElement("span");
        name.className = "document-command-name";
        name.textContent = `/${command.id}`;
        button.appendChild(label);
        button.appendChild(name);
        button.addEventListener("pointerdown", (event) => event.preventDefault());
        button.addEventListener("click", () => choose(command));
        list.appendChild(button);
      });
      const owner = input ?? editor.view.dom;
      owner.setAttribute("aria-controls", list.id);
      if (index >= 0)
        owner.setAttribute("aria-activedescendant", `document-command-option-${index}`);
      else owner.removeAttribute("aria-activedescendant");
      position();
    };
    const update = () => {
      if (!range) return;
      const selection = editor.state.selection;
      if (!selection.empty || selection.from < range.from + 1) {
        close();
        return;
      }
      const text = editor.state.doc.textBetween(range.from, selection.from, "\n");
      if (!text.startsWith("/") || /\s/.test(text)) {
        close();
        return;
      }
      saved = selection;
      slash = { from: range.from, to: selection.from };
      const nextQuery = text.slice(1);
      const changed = query !== nextQuery;
      query = nextQuery;
      render(changed);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || editor.view.composing) return;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const control = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const next =
        (plain && event.key === "ArrowDown") || (control && event.key.toLowerCase() === "n");
      const previous =
        (plain && event.key === "ArrowUp") || (control && event.key.toLowerCase() === "p");
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        editor.view.focus();
        return;
      }
      if (
        (plain && (event.key === "Enter" || event.key === "Tab")) ||
        (event.key === "Tab" && event.shiftKey)
      ) {
        if (index < 0 || event.shiftKey) {
          close();
          if (input) editor.view.focus();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(commands[index]);
        return;
      }
      if (!next && !previous) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!commands.length) return;
      index =
        index < 0
          ? next
            ? 0
            : commands.length - 1
          : (index + (next ? 1 : -1) + commands.length) % commands.length;
      render();
      list.children[index]?.scrollIntoView({ block: "nearest" });
    };
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !panel.contains(event.target)) close();
    };
    const keyTarget = input ?? editor.view.dom;
    keyTarget.addEventListener("keydown", keydown, true);
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    editor.on("transaction", update);
    releaseSuggestions = () => {
      keyTarget.removeEventListener("keydown", keydown, true);
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      editor.off("transaction", update);
      const owner = input ?? editor.view.dom;
      owner.removeAttribute("aria-controls");
      owner.removeAttribute("aria-activedescendant");
    };
    if (input) {
      input.addEventListener("input", () => {
        query = input.value;
        render(true);
      });
      render(true);
      input.focus();
    } else update();
    return true;
  };
  // These change text marks, not the insertion parent's schema or structure.
  const bodyToolBlock = () =>
    editingViewport?.querySelector(".editor-dock")?.getAttribute("data-body-tool-block");
  const toolbarUnavailable = (command: PaletteCommand) =>
    (editor.view.composing ? BODY_TOOL_COMPOSITION_REASON : "") ||
    bodyToolBlock() ||
    reason(editor, command) ||
    (uploading && !canFormatDuringUpload(command.id) ? "画像を処理中です。完了後に使えます" : "");
  const updateToolbar = () => {
    const controls = editingViewport?.querySelectorAll<HTMLButtonElement>(
      ".editor-dock [data-toolbar-insert]",
    );
    if (!controls?.length) return;
    const { selection, storedMarks, doc, schema } = editor.state;
    const mark = schema.marks[formatCommands.bold];
    let marked = false;
    let unmarked = false;
    if (selection.empty) {
      marked = !!mark?.isInSet(storedMarks ?? selection.$from.marks());
    } else if (mark) {
      doc.nodesBetween(selection.from, selection.to, (node) => {
        if (!node.isText) return;
        if (mark.isInSet(node.marks)) marked = true;
        else unmarked = true;
      });
    }
    for (const control of controls) {
      const command = toolbarCommand(control);
      if (!command) continue;
      const unavailable = toolbarUnavailable(command);
      control.setAttribute("aria-disabled", String(!!unavailable));
      if (unavailable) control.setAttribute("aria-description", unavailable);
      else control.removeAttribute("aria-description");
      const visibleReason = control.querySelector<HTMLElement>("[data-toolbar-reason]");
      if (visibleReason && visibleReason.textContent !== unavailable) {
        visibleReason.textContent = unavailable;
        visibleReason.hidden = true;
      }
      if (command.id === "bold")
        control.setAttribute("aria-pressed", marked && unmarked ? "mixed" : String(marked));
    }
  };
  const toolbarInsert = (event: Event) => {
    if (!editor.isEditable || !(event.target instanceof Element)) return;
    const control = event.target.closest<HTMLButtonElement>(".editor-dock [data-toolbar-insert]");
    const command = toolbarCommand(control);
    if (!command) return;
    updateToolbar();
    if (toolbarUnavailable(command)) return;
    // Open the file picker within the native click, before any lazy or asynchronous hop.
    open(undefined, command.id);
  };
  const ordinaryBodyInput = (event: Event) => {
    if (
      bodyToolBlock() === BODY_TOOL_COMPOSITION_REASON &&
      event.target === editor.view.dom &&
      event instanceof InputEvent &&
      resumedOrdinaryBodyInput(event, editor.view.composing)
    ) {
      editingViewport?.dispatchEvent(new Event(EDITOR_BODY_COMPOSITION_IDLE));
    }
  };
  // The edit host's ProseMirror listener runs first and may clear its composition
  // without an OS compositionend. Recover the dock only when normal input really returns.
  editor.view.dom.addEventListener("beforeinput", ordinaryBodyInput);
  editingViewport?.addEventListener("click", toolbarInsert);
  editingViewport?.addEventListener(EDITOR_BODY_TOOL_STATUS, updateToolbar);
  editor.on("transaction", updateToolbar);
  updateToolbar();
  return {
    open,
    close,
    isUploading: () => uploading,
    invalidateImagePicker() {
      editGeneration++;
    },
    destroy() {
      editor.view.dom.removeEventListener("beforeinput", ordinaryBodyInput);
      editingViewport?.removeEventListener("click", toolbarInsert);
      editingViewport?.removeEventListener(EDITOR_BODY_TOOL_STATUS, updateToolbar);
      editor.off("transaction", updateToolbar);
      close();
      clearUploadNotice();
      editor.view.dom.removeEventListener("paste", paste, true);
      editor.view.dom.removeEventListener("drop", drop, true);
      editor.view.dom.removeEventListener("dragover", dragover);
    },
    documentForSave() {
      return slash && dialog
        ? editor.state.tr.delete(slash.from, slash.to).doc.toJSON()
        : editor.getJSON();
    },
    getState() {
      if (!dialog) return null;
      const values: Record<string, string> = {};
      dialog.querySelectorAll("input[name],textarea[name],select[name]").forEach((element) => {
        if (!(
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement ||
          element instanceof HTMLSelectElement
        ))
          return;
        const input = element;
        if (input.type !== "file")
          values[input.name] =
            input instanceof HTMLInputElement && input.type === "checkbox"
              ? String(input.checked)
              : input.value;
      });
      return {
        command: currentCommand,
        values,
        slash,
        selection: { from: saved.from, to: saved.to },
      };
    },
    resume(state: unknown) {
      if (!state || typeof state !== "object") return;
      const selection = "selection" in state ? state.selection : undefined;
      const savedSlash = "slash" in state ? state.slash : undefined;

      const restored = restoredRange(selection);
      if (restored) editor.commands.setTextSelection(restored);
      const values: Record<string, string> = {};
      if ("values" in state && state.values && typeof state.values === "object") {
        for (const [key, value] of Object.entries(state.values))
          if (typeof value === "string") values[key] = value;
      }
      if ("command" in state && typeof state.command === "string")
        open(restoredRange(savedSlash), state.command, values);
    },
  };
}
export function paletteExtension(
  getPalette: () => ReturnType<typeof createCommandPalette> | undefined,
) {
  return Extension.create({
    name: "documentPalette",
    priority: 2000,
    addKeyboardShortcuts() {
      const editor = this.editor;
      return {
        ...Object.fromEntries(
          [0, 2, 3, 4, 5, 6, "c"].map((key) => [
            `Mod-Alt-${key}`,
            () => !!figureBoundaryReason(editor),
          ]),
        ),
        ...Object.fromEntries(
          ["b", 7, 8, 9].map((key) => [`Mod-Shift-${key}`, () => !!figureBoundaryReason(editor)]),
        ),
        "Mod-/": () => getPalette()?.open() ?? false,
        "Mod-k": () => {
          if (editor.isActive("codeBlock")) return true;
          return getPalette()?.open(undefined, "link") ?? false;
        },
        "Mod-Enter": () => getPalette()?.open(undefined, "exit-block") ?? false,
        Tab: () =>
          editor.isActive("codeBlock") &&
          editor.commands.insertContent({ type: "text", text: "  " }),
        "Mod-b": () => editor.isActive("codeBlock"),
        "Mod-i": () => editor.isActive("codeBlock"),
        "Mod-e": () => editor.isActive("codeBlock"),
        "Alt-Enter": () =>
          editor.isActive("paragraph") &&
          !editor.isActive("table") &&
          editor.commands.insertContent({ type: "softBreak" }),
        Enter: () => {
          if (editor.view.composing || editor.isActive("codeBlock")) return false;
          if (editor.isActive("table"))
            return editor.commands.unsetCode() && editor.commands.setHardBreak();
          const { $from } = editor.state.selection;
          if ($from.parent.type.name !== "paragraph") return false;
          const raw = $from.parent.textContent;
          if (
            ancestor(editor, ["figure"]) &&
            /^(?:---|```[^\s`~]*|\$\$|:::\{(?:note|warning|dropdown|figure)\}(?: .*)?)$/.test(raw)
          )
            return !editor.state.selection.empty || editor.commands.setHardBreak();
          const range = { from: $from.start(), to: $from.end() };
          if (/(?:\\| {2})$/.test(raw))
            return editor
              .chain()
              .deleteRange({ from: range.to - (raw.endsWith("  ") ? 2 : 1), to: range.to })
              .unsetCode()
              .setHardBreak()
              .run();
          if (raw === "---") return editor.chain().deleteRange(range).setHorizontalRule().run();
          const code = /^```([^\s`~]*)$/.exec(raw);
          if (code?.[1] === "mermaid") return getPalette()?.open(range, "mermaid") ?? false;
          if (code)
            return editor
              .chain()
              .deleteRange(range)
              .setCodeBlock(code[1] ? { language: code[1] } : undefined)
              .run();
          if (raw === "$$") return getPalette()?.open(range, "math-block") ?? false;
          const directive = /^:::\{(note|warning|dropdown|figure)\}(?: (.*))?$/.exec(raw);
          if (directive) {
            const command = directive[1],
              arg = directive[2] ?? "";
            if (command === "note" || command === "warning")
              return editor
                .chain()
                .deleteRange(range)
                .wrapIn("callout", { kind: command, title: arg || null })
                .run();
            if (command === "dropdown" && arg)
              return editor.chain().deleteRange(range).wrapIn("details", { title: arg }).run();
            return (
              getPalette()?.open(range, command, {
                [command === "figure" ? "src" : "title"]: arg,
              }) ?? false
            );
          }
          return false;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            handlePaste: (view, event) => {
              const text = event.clipboardData?.getData("text/plain");
              if (text === undefined) return false;
              event.preventDefault();
              if (this.editor.isActive("codeBlock")) {
                view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, "\n")));
                return true;
              }
              if (this.editor.isActive("table") || this.editor.isActive("heading")) {
                const content = text
                  .replace(/\r\n?/g, "\n")
                  .split("\n")
                  .flatMap((line, i) => [
                    ...(i ? [{ type: "hardBreak" }] : []),
                    ...(line ? [{ type: "text", text: line }] : []),
                  ]);
                this.editor.commands.insertContent(content);
                return true;
              }
              const paragraphs = text
                .split(/\r?\n/)
                .map((line) =>
                  view.state.schema.nodes.paragraph.create(
                    null,
                    line ? view.state.schema.text(line) : undefined,
                  ),
                );
              if (paragraphs.length === 1) view.dispatch(view.state.tr.insertText(text));
              else this.editor.commands.insertContent(paragraphs.map((p) => p.toJSON()));
              return true;
            },
            handleTextInput: (view, from, to, text) => {
              if (
                text !== "/" ||
                getPalette()?.isUploading() ||
                view.composing ||
                view.state.selection.$from.parent.type.name !== "paragraph"
              )
                return false;
              const before = view.state.selection.$from.parent.textBetween(
                0,
                view.state.selection.$from.parentOffset,
              );
              if (
                before &&
                !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]$/u.test(
                  before,
                )
              )
                return false;
              view.dispatch(view.state.tr.insertText(text, from, to));
              queueMicrotask(() => getPalette()?.open({ from, to: from + 1 }));
              return true;
            },
          },
        }),
      ];
    },
  });
}
