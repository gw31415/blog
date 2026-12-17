import { safeUrl } from "../../content/document";
import { createRenderSourceDialog } from "./render-source-dialog";
import { ancestor } from "./palette-catalog";
import type { PaletteSession } from "./palette-session";

interface Field {
  name: string;
  label: string;
  value?: string;
  multiline?: boolean;
  type?: string;
  choices?: Array<string | { value: string; label: string }>;
  mermaid?: boolean;
}

export function createPaletteForm(palette: PaletteSession) {
  const { editor, dialogHost, editingViewport, close, commit } = palette;
  type FormOptions = { submitLabel?: string; removeLink?: () => void };
  const form = (
    title: string,
    fields: Field[],
    apply: (values: Record<string, string>) => boolean,
    options?: FormOptions,
  ) => {
    close();
    palette.dialog = document.createElement("dialog");
    palette.dialog.className = "document-command-dialog";
    palette.dialog.dataset.commandForm = "";
    palette.dialog.setAttribute("aria-label", title);
    const source = fields.find((field) => field.mermaid || field.name === "latex");
    if (source) {
      const math = ancestor(editor, ["inlineMath", "blockMath"]);
      const sourceDialog = palette.dialog;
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
            : math?.node.type.name === "inlineMath" || palette.currentCommand === "math-inline"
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
      palette.releasePopover = () => observer?.disconnect();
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
      if (palette.currentCommand !== "table") applyButton.disabled = true;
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
        if (palette.currentCommand === "table") {
          updateTableSummary();
          const flagged = tableInputs().find((control) => control.hasAttribute("aria-invalid"));
          if (!flagged || (flagged === input && flagged.validity.valid)) clearTableError(flagged);
          return;
        }
        if (applyButton.disabled) {
          const inputs = Array.from(fieldGroup.querySelectorAll<HTMLInputElement>("input"));
          if (palette.currentCommand === "link") {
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
        if (palette.currentCommand === "link" && field.name === "href") {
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
    if (palette.currentCommand === "table") f.appendChild(tableSummary);
    f.appendChild(alert);
    f.appendChild(actions);
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      if (palette.currentCommand === "table") {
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
      if (palette.currentCommand === "link") {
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
    [heading, f].forEach((child) => palette.dialog!.appendChild(child));
    dialogHost.appendChild(palette.dialog);
    palette.dialog.addEventListener("cancel", () => close());
    if (palette.currentCommand === "table" || palette.currentCommand === "link") {
      palette.dialog.classList.add(
        "document-insert-popover",
        palette.currentCommand === "table" ? "document-table-popover" : "document-link-popover",
      );
      heading.remove();
      if (palette.currentCommand === "table") {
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
      const popup = palette.dialog;
      const visibleAnchor = () =>
        [
          ...dialogHost.querySelectorAll<HTMLElement>(
            `.editor-formatting [data-toolbar-insert="${palette.currentCommand}"], [data-toolbar-insert-anchor]`,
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
      palette.releasePopover = () => {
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
        palette.currentCommand === "link" && text?.value
          ? fieldGroup.querySelector<HTMLInputElement>('input[name="href"]')
          : fieldGroup.querySelector<HTMLInputElement>("input");
      first?.focus({ preventScroll: true });
    } else palette.dialog.showModal();
  };
  return form;
}
