# 依存パッケージのパッチ

適用一覧の正本は [pnpm-workspace.yaml](../pnpm-workspace.yaml) の `patchedDependencies`、パッチ本体は [patches/](../patches/) です。依存更新時は、上流での修正と以下の対象動作を確認してから解除します。

## Tiptap static renderer: mark nesting

`@tiptap__static-renderer@3.31.3.patch` fixes the shared static renderer's mark
fold direction (`reduce` → `reduceRight`). ProseMirror's schema orders marks
from outermost to innermost; wrapping the accumulated HTML in that same order
inverts nesting. The editor's DOM serializer instead wraps the last mark first.
This affects linked inline code, including inherited colors and underlines.

The patch changes the source and its published ESM/CJS bundles. It does not
change stored JSON or compensate with CSS. pnpm applies it through
`patchedDependencies`. When upgrading Tiptap, remove it only after verifying
[rendering-regressions.test.ts](../src/components/editor/rendering-regressions.test.ts) and
[inline-link-code-parity.spec.ts](../tests/layout/inline-link-code-parity.spec.ts) against the
unpatched renderer.

## qstyle: Vite runtime version

`@qstyle__vite@0.2.0.patch` reads Vite's exported `version` for its compatibility
check. Vite+ publishes `@voidzero-dev/vite-plus-core` under its own version
(`1.0.0` in the current override), independently of its Vite 8 API version. Package metadata therefore produces
a false unsupported-version warning. Qwik's package check and all diagnostics
remain enabled. Remove the patch when qstyle checks the runtime API version.

The same patch makes the dev-server middleware that serves
`/virtual:qstyle/dev/*.css` accept Vite 8's load result, `{ code }`, as well as a
plain string. Without it every dev stylesheet answers 404, so pages render
unstyled until client code injects the CSS. Remove this part when qstyle reads
`code` from the load result itself.

## qstyle: 開発サーバーのCSS配信

qstyle 0.2.0 の開発用ミドルウェアは `pluginContainer.load` の戻り値を文字列と仮定し、それ以外を404にする。vite-plus 1.10 のViteは `{ code }` を返すため、devのSSRが出力する `/virtual:qstyle/…css` の `<link>` がすべて404になり、編集ランタイムがCSSを注入するまで記事が無装飾で表示される（閲覧と編集の座標比較も崩れる）。[vite.config.ts](../vite.config.ts) の `qstyle-dev-css` が同じURLを先に処理し、文字列と `{ code }` の両方を返す。本番ビルドは影響を受けない。qstyleが戻り値の形を両方扱うようになったら削除する。

## Qwik CLI: color environment

`@qwik.dev__core@2.0.0-beta.45.patch` preserves `NO_COLOR` when launching build
subprocesses, instead of unconditionally forcing color and making Node print a
warning in every child process. It also preserves an explicit `FORCE_COLOR`
when `NO_COLOR` is absent. Remove when Qwik's CLI respects these settings.

## Qwik Router: visible-link bundle prefetch

`@qwik.dev__router-prefetch@2.0.0-beta.45.patch` resolves visible links through
the route trie before asking the bundle graph preloader for their JavaScript.
The unpatched observer passes a concrete pathname to a graph keyed by route
names, so dynamic article URLs can prefetch loader data without prefetching the
matching route bundles. Remove when the observer delegates both bundle and data
prefetching to `prefetchRoute()` upstream.

## Miniflare: local CLI exit

`miniflare@5.20260926.0-alpha.patch` sets the development registry watcher to
`persistent: false`. On macOS, a watcher can remain after runtime disposal and
keep completed `cf d1` commands running. The watcher still receives events while
the development server is running. Remove when unpatched local migration and SQL
commands exit normally after completion.

## Qwik Router: error pages (workarounds, not patches)

These are not patched dependencies, but they depend on `@qwik.dev/router@2.0.0-beta.45` behaviour. Recheck them on every router upgrade.

- **Failed loader fetch on client navigation.** When a loader throws a `ServerError` (a missing article, a 403), the router rethrows it as an unhandled rejection and renders nothing, so the address changes while the old page stays (a blank page in a production build). [route-error-fallback.ts](../src/browser/route-error-fallback.ts) turns that rejection into a full document load, which renders `error.tsx` with the real status. Remove it when the router renders the error route itself. The guards are tests 7 and 7c in [not-found.spec.ts](../tests/layout/not-found.spec.ts), which need a production build.
- **Prerendered `404.html`.** The adapter prerenders `routes/404.tsx` to `dist/404.html`, which the asset binding would serve with status 200. [finalize-worker.mjs](../scripts/finalize-worker.mjs) deletes it, and the Worker entry renders the 404 page for `/404.html`, because the router's static-path list is generated before the deletion. CI checks that `dist/404.html` is absent.
