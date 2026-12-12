import { component$ } from "@qwik.dev/core";
import type { DocumentHead } from "@qwik.dev/router";
import { HttpErrorNotice } from "~/components/organisms/http-error-notice";
import { errorPageCopy, firstSentence } from "~/content/http-error";

export default component$(() => <HttpErrorNotice kind="not-found" />);

const copy = errorPageCopy("not-found", 404);

// Client navigation to an unmatched URL sees status 200 in head functions, so keep this static.
export const head: DocumentHead = {
  title: copy.title,
  meta: [
    { name: "description", content: firstSentence(copy.lead) },
    { name: "robots", content: "noindex" },
  ],
};
