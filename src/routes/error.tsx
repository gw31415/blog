import { component$ } from "@qwik.dev/core";
import type { DocumentHead } from "@qwik.dev/router";
import { HttpErrorNotice } from "~/components/organisms/http-error-notice";
import { errorPageCopy, firstSentence } from "~/content/http-error";

export default component$(() => <HttpErrorNotice kind="thrown" />);

export const head: DocumentHead = ({ status }) => {
  const copy = errorPageCopy("thrown", status);
  return {
    title: copy.title,
    meta: [
      { name: "description", content: firstSentence(copy.lead) },
      { name: "robots", content: "noindex" },
    ],
  };
};
