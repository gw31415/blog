import { component$ } from "@qwik.dev/core";
import type { DocumentHead } from "@qwik.dev/router";
import { HttpErrorPage } from "~/components/templates/http-error-page";
import { errorPageCopy } from "~/content/http-error";

export default component$(() => <HttpErrorPage kind="thrown" />);

export const head: DocumentHead = ({ status }) => {
  const copy = errorPageCopy("thrown", status);
  return {
    title: copy.title,
    // Error pages are not canonical for the URL that failed: no canonical link, no social card.
    frontmatter: { errorPage: true },
    meta: [
      { name: "description", content: copy.lead },
      { name: "robots", content: "noindex" },
    ],
  };
};
