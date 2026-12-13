import { component$ } from "@qwik.dev/core";
import type { DocumentHead } from "@qwik.dev/router";
import { HttpErrorPage } from "~/components/templates/http-error-page";
import { errorPageCopy } from "~/content/http-error";

export default component$(() => <HttpErrorPage kind="thrown" />);

export const head: DocumentHead = ({ status }) => {
  const copy = errorPageCopy("thrown", status);
  return {
    title: copy.title,
    meta: [
      { name: "description", content: copy.description },
      { name: "robots", content: "noindex" },
    ],
  };
};
