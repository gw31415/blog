import { component$ } from "@qwik.dev/core";
import type { DocumentHead } from "@qwik.dev/router";
import { HttpErrorPage } from "~/components/templates/http-error-page";
import { errorPageCopy } from "~/content/http-error";

export default component$(() => <HttpErrorPage kind="not-found" />);

const copy = errorPageCopy("not-found", 404);

// Client navigation to an unmatched URL sees status 200 in head functions, so keep this static.
export const head: DocumentHead = {
  title: copy.title,
  // Error pages are not canonical for the URL that failed: no canonical link, no social card.
  frontmatter: { errorPage: true },
  meta: [
    { name: "description", content: copy.lead },
    { name: "robots", content: "noindex" },
  ],
};
