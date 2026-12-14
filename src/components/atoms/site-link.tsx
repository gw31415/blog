import { Link } from "@qwik.dev/router";
import { component$ } from "@qwik.dev/core";
import { BLOG_NAME } from "~/content/article";

export const JOURNAL_HREF = "/#journal";

export const SiteLink = component$<{ current?: boolean; archive?: boolean; prefetch?: boolean }>(
  (props) => (
    <Link
      css={{ fontWeight: 600 }}
      class="site-link article-sticky-site article-site-title"
      href={props.archive ? JOURNAL_HREF : "/"}
      data-archive-link={props.archive ? "" : undefined}
      prefetchBundles={props.prefetch === false ? "commit" : "intent"}
      prefetchData={props.prefetch === false ? "commit" : "intent"}
      aria-current={props.current ? "page" : undefined}
    >
      {props.archive ? "記事一覧" : BLOG_NAME}
    </Link>
  ),
);
