import { safeUrl } from "../../content/document";

export function configureImageForm(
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
