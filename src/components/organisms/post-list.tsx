import { css } from "@qstyle/qwik";
import { PostCard } from "../molecules/post-card";
import { MonthMarker } from "../molecules/month-marker";
import { ConfirmationDialog } from "../molecules/confirmation-dialog";
import { groupPostsByDay, groupPostsByMonth } from "../../content/post-groups";
import { $, component$, Slot, useSignal, useVisibleTask$, type QRL } from "@qwik.dev/core";
import type { PostSummary } from "~/server/post-list";

export const PostList = component$<{
  posts: PostSummary[];
  layout?: "list" | "grid";
  canManage?: boolean;
  onDelete$?: QRL<(id: string) => Promise<boolean>>;
}>((props) => {
  const dialog = useSignal<HTMLDialogElement>();
  const stream = useSignal<HTMLDivElement>();
  const selected = useSignal<PostSummary>();
  const busy = useSignal(false);
  const error = useSignal("");
  // Install passive native listeners once so the first scroll pauses CSS hover immediately.
  // Qwik event loading would defer that first event; cleanup also cancels the idle timer.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(
    ({ cleanup }) => {
      const element = stream.value;
      if (!element) return;
      let idleTimer: number | undefined;
      const endScroll = () => {
        window.clearTimeout(idleTimer);
        idleTimer = undefined;
        element.removeAttribute("data-scrolling");
      };
      const onScroll = () => {
        if (!element.hasAttribute("data-scrolling")) element.setAttribute("data-scrolling", "");
        window.clearTimeout(idleTimer);
        idleTimer = window.setTimeout(endScroll, 150);
      };
      // Only pointers that can hover have a hover state to pause while scrolling.
      const hover = window.matchMedia("(hover: hover) and (pointer: fine)");
      const sync = () => {
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("scrollend", endScroll);
        endScroll();
        if (!hover.matches) return;
        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("scrollend", endScroll);
      };
      sync();
      hover.addEventListener("change", sync);
      cleanup(() => {
        hover.removeEventListener("change", sync);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("scrollend", endScroll);
        endScroll();
      });
    },
    { strategy: "document-ready" },
  );
  const confirm = $(async () => {
    if (!selected.value || busy.value || !props.onDelete$) return;
    busy.value = true;
    error.value = "";
    try {
      if (await props.onDelete$(selected.value.id)) dialog.value?.close();
      else error.value = "削除できませんでした。もう一度お試しください。";
    } catch {
      error.value = "通信に失敗しました。もう一度お試しください。";
    } finally {
      busy.value = false;
    }
  });
  // Continue the original rotation rhythm across day-group boundaries.
  const archiveOrder = new Map(props.posts.map((post, i) => [post.id, i % 4]));
  return (
    <div class="post-stream" css={postListStyles} ref={stream}>
      <div class="post-desk" data-layout={props.layout ?? "list"}>
        <Slot name="stream-start" />
        {groupPostsByMonth(props.posts).map((group) => (
          <section
            class="post-month"
            data-single-letter={group.posts.length === 1 ? "" : undefined}
            key={group.month}
            aria-label={`${group.month.slice(0, 4)}年${Number(group.month.slice(5))}月の記事`}
          >
            <MonthMarker month={group.month} />
            <div class="month-days">
              {groupPostsByDay(group.posts).map((day) => (
                <section
                  class="post-day"
                  data-single-letter={day.posts.length === 1 ? "" : undefined}
                  key={day.date}
                  aria-label={`${day.date}の記事`}
                >
                  <time class="letter-day" dateTime={day.date} aria-label={day.date}>
                    {day.date.slice(8)}
                  </time>
                  <ul class="letters">
                    {day.posts.map((post) => (
                      <PostCard
                        key={post.id}
                        post={post}
                        layout={props.layout}
                        archiveVariant={
                          props.layout === "grid" ? undefined : archiveOrder.get(post.id)
                        }
                        canManage={props.canManage}
                        onDeleteRequest$={(selectedPost) => {
                          selected.value = selectedPost;
                          error.value = "";
                          dialog.value?.showModal();
                        }}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </section>
        ))}
        <Slot name="stream-end" />
      </div>
      <Slot name="stream-after" />
      {props.canManage && (
        <ConfirmationDialog
          id="delete"
          dialog={dialog}
          title="記事を削除しますか"
          subject={selected.value?.title || "無題"}
          description="削除した記事は元に戻せません。"
          confirmLabel="削除する"
          busy={busy.value}
          error={error.value}
          onConfirm$={confirm}
        />
      )}
    </div>
  );
});

const postListStyles = css`
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  overflow-x: clip;
  --archive-header-height: var(--site-header-height, 52px);
  --archive-month-top: calc(var(--archive-header-height) + 8px);
  --archive-day-offset: 38px;
  --envelope-lift: -60px;
  --envelope: #f8f6f0;
  --fold: #eee6d2;
  --date-ink: var(--muted);
  position: relative;

  & .post-desk {
    position: relative;
    flex: 1 0 auto;
    padding-top: var(--body-leading);
  }
  @media screen {
    & .post-desk[data-layout="list"] {
      padding-top: 0;
    }
  }
  & .post-month {
    position: relative;
    display: grid;
    grid-template-columns: var(--month-track, 68px) minmax(0, 1fr);
    align-items: start;
  }
  & .post-desk[data-layout="list"] .post-month:first-of-type {
    /* Reserve room for the first envelope's entrance, independent of calendar labels. */
    margin-top: 80px;
  }
  & .month-days {
    min-width: 0;
    padding: 0 24px 8px 0;
  }
  /* The opened flap, tilt and hover scale can reach back past the letter.
     Leave that movement intact and reserve its reach beside the date ink. */
  & .post-day {
    position: relative;
    display: grid;
    grid-template-columns: var(--day-track, 68px) minmax(0, 1fr);
    align-items: start;
  }
  & .post-desk[data-layout="grid"] .post-day {
    grid-template-columns: var(--grid-day-track, 36px) minmax(0, 1fr);
  }
  & .letter-day {
    position: sticky;
    z-index: 3;
    align-self: start;
    padding: 4px 0;
    color: var(--date-ink);
    font: var(--small-size)/1.5 var(--sans);
    font-variant-numeric: tabular-nums;
    text-align: left;
  }
  /* One letter's date travels with it; only group labels need to remain on screen. */
  & .post-desk[data-layout="list"] .post-month[data-single-letter] > .month-marker,
  & .post-desk[data-layout="list"] .post-day[data-single-letter] > .letter-day {
    position: relative;
    inset-block-start: auto;
  }
  @media screen and (prefers-reduced-motion: no-preference) {
    @supports (animation-timeline: view()) {
      & .post-desk[data-layout="list"] .letter,
      & .post-desk[data-layout="list"] .post-month[data-single-letter] > .month-marker,
      & .post-desk[data-layout="list"] .post-day[data-single-letter] > .letter-day {
        animation-name: envelope-position;
        animation-duration: 1ms;
        animation-timing-function: linear;
        animation-fill-mode: both;
        animation-timeline: --envelope-view;
        animation-range: cover;
      }
    }
    @supports (timeline-scope: --envelope-view) {
      /* Scope across siblings only where exactly one card defines the timeline. */
      & .post-desk[data-layout="list"] .post-month[data-single-letter],
      &
        .post-desk[data-layout="list"]
        .post-month:not([data-single-letter])
        .post-day[data-single-letter] {
        timeline-scope: --envelope-view;
      }
      /* Yield before the next singleton's date reaches the same calendar track. */
      &
        .post-desk[data-layout="list"]
        .post-month:not([data-single-letter]):has(+ .post-month[data-single-letter])
        > .month-marker,
      &
        .post-desk[data-layout="list"]
        .post-day:not([data-single-letter]):has(+ .post-day[data-single-letter])
        > .letter-day,
      &
        .post-desk[data-layout="list"]
        .post-month:has(+ .post-month > .month-days > .post-day:first-child[data-single-letter])
        .post-day:not([data-single-letter]):last-child
        > .letter-day {
        margin-block-end: calc(4px - var(--envelope-lift));
      }
    }
  }
  @keyframes envelope-position {
    0%,
    86%,
    100% {
      translate: 0;
    }
    9% {
      translate: 0 var(--envelope-lift);
    }
    55% {
      translate: 0 var(--envelope-lift);
      animation-timing-function: cubic-bezier(0.45, 0.05, 0.85, 0.4);
    }
  }
  & .letters {
    grid-column: 2;
    list-style: none;
    display: grid;
    gap: 8px;
    padding: 0;
    margin: 0;
  }
  & .post-desk[data-layout="grid"] .letters {
    gap: 28px;
  }
  &
    .post-desk[data-layout="list"]
    .post-month:first-of-type
    .post-day:first-child
    .dated-letter:first-child {
    margin-bottom: 12px;
  }
  & .stream-footer {
    position: relative;
    background: transparent;
  }
  @media (max-width: 600px) {
    /* Keep the dates in separate tracks: sticky offsets don't reserve space for one another. */
    --month-track: minmax(3rem, max-content);
    --day-track: 2.65rem;
    --grid-day-track: minmax(1.5rem, max-content);

    & .post-month {
      padding: 0 0 4px;
    }
    & .month-days {
      padding: 0 6px 4px 0;
    }
    & .post-desk[data-layout="list"] .month-days {
      padding-right: 10px;
    }
    & .letter-day {
      top: var(--archive-month-top);
    }
    & .post-desk[data-layout="grid"] .letters {
      grid-template-columns: 1fr;
    }
  }
  @media (forced-colors: active) {
    &.post-stream {
      background: Canvas;
    }
  }
  @media not all and (max-width: 600px) {
    & .letter-day {
      top: calc(var(--archive-month-top) + var(--archive-day-offset));
    }
    & .post-month {
      padding: 0 0 8px;
    }
    & .post-day:first-child > .letter-day {
      margin-top: var(--archive-day-offset);
    }
    & .post-desk[data-layout="grid"] .letters {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
`;
