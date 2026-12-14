import { component$, useSignal, useVisibleTask$ } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const phase = (progress: number, from: number, to: number) =>
  clamp((progress - from) / (to - from));

const curveCoordinate = (t: number, first: number, second: number, end: number) =>
  t * (3 * (1 - t) ** 2 * first + 3 * (1 - t) * t * second + t ** 2 * end);

const easeThrough = (t: number) => t ** 2 * (3 - 2 * t);

// The difference curve gives the flight tangent without sampling a second position.
const curveTangent = (t: number, first: number, second: number, end: number) =>
  (1 - t) ** 2 * first + 2 * (1 - t) * t * (second - first) + t ** 2 * (end - second);

const flightPose = (progress: number) => {
  const glide = easeThrough(progress);
  const horizontal = [70, 102, 142] as const;
  const vertical = [29, 101, 53] as const;
  const x = 612 + curveCoordinate(glide, ...horizontal);
  const y = 38 + curveCoordinate(glide, ...vertical);
  const heading = Math.atan2(curveTangent(glide, ...vertical), curveTangent(glide, ...horizontal));
  const bank = (35 / Math.PI) * heading * Math.sin(Math.PI * progress);
  return `translate(${x} ${y}) rotate(${bank}) scale(.57)`;
};

const driftPose = (t: number, travel: number, lift: number) => {
  const x = travel * t;
  const y = curveCoordinate(t, lift, lift * 0.8, 0);
  return `translate(${x} ${y})`;
};

const stagTorso = "M-74-74C-82-69-90-72-91-76L-81-78-75-83C-61-98-43-94-26-90-11-87 6-88 19-94 ";
const stagHead =
  "30-102 36-113 46-123 39-125 32-129 28-138 37-137 47-134 54-127 61-132 68-131 75-128 79-125 82-122 87-121L97-118 99-114 94-109 86-108 76-110C70-110 65-108 61-103 57-97";
const stagChinToHooves =
  " 55-85 51-78 48-71 47-64 46-57C48-49 48-38 48-27L48-12Q48-7 51-5L55-3V0H46Q43-1 43-6L43-25Q42-39 38-49L35-58C22-54 5-52-9-54-25-55-35-58-45-57L-58-46Q-66-36-73-30L-70-13Q-69-8-64-6L-59-4-58 0H-70Q-72-1-73-6L-81-28Q-83-32-80-36L-72-54C-77-63-79-69-74-74Z";
const stagLiftPivot = [47, -105] as const;

// Bend the upper neck into the rigid skull, keeping one closed body contour.
const stagLiftContour = (angle: number) => {
  if (angle === 0) return stagTorso + stagHead + stagChinToHooves;
  const [px, py] = stagLiftPivot;
  const tilt = (angle * Math.PI) / 180;
  const head = stagHead.replace(/(\d+)(-\d+)/g, (_, rawX: string, rawY: string) => {
    const x = Number(rawX);
    const y = Number(rawY);
    const a = tilt * easeThrough(phase(-y, 97, 108));
    const dx = x - px;
    const dy = y - py;
    return `${(px + dx * Math.cos(a) - dy * Math.sin(a)).toFixed(3)} ${(
      py +
      dx * Math.sin(a) +
      dy * Math.cos(a)
    ).toFixed(3)}`;
  });
  return stagTorso + head + stagChinToHooves;
};

const craneRestNeck = "M-16-82C-27-74-22-47-39-49S-47.13-53.45-63.13-44.45";
const craneRestHead = "translate(-63.13 -44.45) rotate(-61.88)";

const cranePose = (progress: number) => {
  const reach =
    easeThrough(phase(progress, 0.24, 0.42)) * (1 - easeThrough(phase(progress, 0.49, 0.59)));
  if (reach === 0) return { neckPath: craneRestNeck, headTransform: craneRestHead };

  const peck =
    easeThrough(phase(progress, 0.438, 0.48)) * (1 - easeThrough(phase(progress, 0.493, 0.58)));
  const x = -63.13 - 12 * reach - 5 * peck;
  const y = -44.45 + 7 * reach + 11 * peck;
  const tilt = -61.88 + 16 * reach + 13 * peck;
  // The neck follows the bill; its start and tip stay welded to the two cutouts.
  const bend = reach ** 2;
  const shoulderX = -39 - 5 * bend;
  const shoulderY = -49 + 8 * bend;
  return {
    neckPath: `M-16 -82 C-27 -74 -22 -47 ${shoulderX} ${shoulderY} S${x + 16} ${y - 9 - 4 * peck} ${x} ${y}`,
    headTransform: `translate(${x} ${y}) rotate(${tilt})`,
  };
};

/** Scroll scrubs the SVG; no timers or reactive renders run while the page rests. */
export const MusicRanma = component$(() => {
  const scene = useSignal<HTMLDivElement>();
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(
    ({ cleanup }) => {
      const element = scene.value;
      if (!element) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      let frame = 0;
      let start = 0;
      let distance = 1;
      let painted = -1;
      const bird = element.querySelector(".ranma-flight-origin");
      const farCloud = element.querySelector(".ranma-cloud-far");
      const nearCloud = element.querySelector(".ranma-cloud-near");
      const stagBody = element.querySelector(".ranma-stag-lift-body");
      const stagAntlers = element.querySelector(".ranma-stag-lift-antlers");
      let previousLift = 0;
      const neck = element.querySelector(".ranma-peck-neck");
      const head = element.querySelector(".ranma-peck-head");
      const paint = () => {
        frame = 0;
        const progress = reduced.matches ? 0 : clamp((window.scrollY - start) / distance);
        // Past the scenery, and with reduced motion, scrolling changes nothing here.
        if (progress === painted) return;
        painted = progress;
        element.style.setProperty("--ranma-progress", String(progress));
        // A single curve links the dive and glide without stopping at their join.
        bird?.setAttribute("transform", flightPose(progress));
        farCloud?.setAttribute("transform", driftPose(easeThrough(phase(progress, 0.1, 1)), 37, 8));
        nearCloud?.setAttribute(
          "transform",
          driftPose(easeThrough(phase(progress, 0, 0.86)), 55, -8),
        );
        // The stag listens before the other gestures reach their peak.
        const stagLift =
          -8 *
          easeThrough(phase(progress, 0.075, 0.19)) *
          (1 - easeThrough(phase(progress, 0.225, 0.425)));
        if (stagLift !== previousLift) {
          previousLift = stagLift;
          stagBody?.setAttribute("d", stagLiftContour(stagLift));
          if (stagLift === 0) stagAntlers?.removeAttribute("transform");
          else
            stagAntlers?.setAttribute(
              "transform",
              `rotate(${stagLift} ${stagLiftPivot.join(" ")})`,
            );
        }
        const crane = cranePose(progress);
        neck?.setAttribute("d", crane.neckPath);
        head?.setAttribute("transform", crane.headTransform);
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(paint);
      };
      const measure = () => {
        const bounds = element.getBoundingClientRect();
        const top = bounds.top + window.scrollY;
        start = Math.max(0, top - window.innerHeight * 0.55);
        // The bird crosses the upper opening before that part of the carving scrolls out of sight.
        distance = Math.max(1, top + bounds.height * 0.25 - start);
        schedule();
      };
      const resize = new ResizeObserver(measure);
      resize.observe(element);
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", measure);
      reduced.addEventListener("change", schedule);
      measure();
      cleanup(() => {
        cancelAnimationFrame(frame);
        resize.disconnect();
        window.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", measure);
        reduced.removeEventListener("change", schedule);
      });
    },
    { strategy: "document-ready" },
  );
  return (
    <div ref={scene} css={ranmaStyles} class="music-ranma" aria-hidden="true">
      <svg viewBox="0 0 960 248" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false">
        <defs>
          {/* Front elevation: broad bouts, long C-bouts and four pointed corners. */}
          <g id="ranma-violin-solid">
            <path d="M0-52C-19-53-34-40-33-27C-33-16-27-9-30-3C-22-5-20 1-20 10C-20 21-24 33-35 31C-32 40-39 47-40 60C-43 80-24 88 0 88C24 88 43 80 40 60C39 47 32 40 35 31C24 33 20 21 20 10C20 1 22-5 30-3C27-9 33-16 33-27C34-40 19-53 0-52Z" />
            <path d="M-4-91H4L5-51H-5ZM-5-113H5L6-87H-6Z" />
            <path d="M-3-134C-6-133-6-128-7-124C-12-125-14-118-10-114L-6-111H6L10-114C14-118 12-125 7-124C6-128 6-133 3-134Z" />
            <path d="M-6-103H-12V-100H-6ZM6-109H12V-106H6ZM-6-90H-12V-87H-6ZM6-96H12V-93H6Z" />
            <ellipse cx="-13" cy="-101.5" rx="4" ry="3.1" />
            <ellipse cx="13" cy="-107.5" rx="4" ry="3.1" />
            <ellipse cx="-13" cy="-88.5" rx="4" ry="3.1" />
            <ellipse cx="13" cy="-94.5" rx="4" ry="3.1" />
          </g>
          <g id="ranma-f-hole" fill="black">
            <path
              d="M-10 14C-9 10-14 9-15 15C-17 22-15 31-20 36C-23 40-27 38-25 35"
              fill="none"
              stroke="black"
              stroke-width="2"
              stroke-linecap="round"
            />
            <circle cx="-10" cy="14" r="1.8" />
            <circle cx="-25" cy="35" r="2.1" />
            <path d="m-16.5 25 2.5-1-1 2Z" />
          </g>
          <linearGradient id="ranma-score-fade">
            <stop offset="0" stop-color="black" />
            <stop offset=".08" stop-color="white" />
            <stop offset=".9" stop-color="white" />
            <stop offset="1" stop-color="black" />
          </linearGradient>
          <mask
            id="ranma-score-space"
            maskUnits="userSpaceOnUse"
            x="300"
            y="55"
            width="370"
            height="130"
          >
            <path d="M300 55H670V185H300Z" fill="url(#ranma-score-fade)" />
          </mask>
          <mask
            id="ranma-staff-depth"
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="960"
            height="248"
          >
            <path d="M0 0H960V248H0Z" fill="white" />
            <use
              href="#ranma-violin-solid"
              transform="translate(480 134) rotate(14) scale(.84)"
              fill="black"
              stroke="black"
              stroke-width="4"
            />
            <use
              href="#ranma-flight"
              color="black"
              stroke="black"
              stroke-width="8"
              stroke-linejoin="round"
            />
          </mask>
          <mask
            id="ranma-cloud-space"
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="960"
            height="248"
          >
            <path d="M0 0H960V248H0Z" fill="white" />
            <g transform="translate(165 173)" style="color: black">
              <use href="#ranma-stag" stroke="black" stroke-width="14" stroke-linejoin="round" />
            </g>
            <use
              href="#ranma-bird"
              transform="translate(358 55) scale(.75)"
              style="color: black"
              stroke="black"
              stroke-width="14"
            />
            <use
              href="#ranma-violin-solid"
              transform="translate(480 134) rotate(14) scale(.84)"
              fill="black"
              stroke="black"
              stroke-width="14"
            />
            <use
              href="#ranma-crane"
              transform="translate(805 173)"
              style="color: black"
              stroke="black"
              stroke-width="12"
              stroke-linejoin="round"
            />
          </mask>
          <mask
            id="ranma-violin-cutouts"
            x="-60"
            y="-140"
            width="120"
            height="245"
            maskUnits="userSpaceOnUse"
          >
            <path d="M-60-140H60V105H-60Z" fill="white" />
            <path d="M-1-88H1L2.4 3H-2.4Z" fill="black" />
            <path d="M-6 48Q0 46 6 48L2.5 76H-2.5Z" fill="black" />
            <path d="M-9 28Q0 25 9 28" fill="none" stroke="black" stroke-width="1.4" />
            <use href="#ranma-f-hole" />
            <use href="#ranma-f-hole" transform="scale(-1 1)" />
            {/* Paired grooves describe the scroll from the same frontal viewpoint. */}
            <path
              d="M-2-132C-3-126-5-120-3-114M2-132C3-126 5-120 3-114M-8-122C-11-120-10-117-7-116M8-122C11-120 10-117 7-116"
              fill="none"
              stroke="black"
              stroke-width="1.2"
              stroke-linecap="round"
            />
            <path d="M-2-109H2V-94H-2Z" fill="black" />
          </mask>
          <clipPath id="ranma-opening">
            <path
              transform="translate(0 248) scale(1 -1)"
              d="M0 76H258Q276 76 285 61L303 38H399Q420 38 437 26H523Q540 38 561 38H657L675 61Q684 76 702 76H960V237H0Z"
            />
          </clipPath>
          {/* Sweeping outlined cloud banks, glimpsed behind the branches. */}
          <g id="ranma-cloud" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
            <path d="M-90 13H192Q218 13 218 24Q218 35 197 35H166Q150 35 150 43Q150 51 171 51H359Q389 51 389 63Q389 75 363 75H87Q62 75 62 83Q62 92 84 92H148Q165 92 165 101Q165 110 142 110H-90" />
            <path d="M-80 48H36Q53 48 53 42Q53 36 37 36H11M261 29H379Q399 29 399 20Q399 11 382 11H351" />
          </g>
          {/* A lower, longer bank balances the dense upper-left canopy without filling the sky. */}
          <g id="ranma-cloud-low" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
            <path d="M1030 63H904Q880 63 880 73Q880 83 906 83H935Q950 83 950 90Q950 97 932 97H756Q724 97 724 109Q724 121 756 121H1030" />
          </g>
          <g id="ranma-grass" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M0 0Q-3-25-16-37M0 0Q4-28 10-43M0 0Q15-17 26-20M0 0Q-17-13-25-16" />
            <path
              d="M-16-37Q-29-40-31-54Q-14-48-16-37M10-43Q7-57 18-68Q21-49 10-43M6-23Q18-37 34-35Q24-22 6-23"
              fill="currentColor"
              stroke="none"
            />
          </g>
          <g id="ranma-leaf" fill="currentColor">
            <path d="M0 0C-20-5-33-22-40-47-19-33-7-19 0 0ZM1 0C9-22 27-33 49-36 28-17 16-7 1 0Z" />
          </g>
        </defs>

        <g clip-path="url(#ranma-opening)">
          <g transform="translate(697 40)">
            <g fill="currentColor">
              <path d="M9-22A24 24 0 1 0 22 9A24 24 0 0 1 9-22Z" />
            </g>
          </g>
          <g mask="url(#ranma-cloud-space)">
            <g transform="translate(-8 0) scale(1 .7)">
              <use class="ranma-cloud-far" href="#ranma-cloud" />
            </g>
            <use class="ranma-cloud-near" href="#ranma-cloud-low" />
          </g>
          <g mask="url(#ranma-staff-depth)">
            <g mask="url(#ranma-score-space)">
              <g class="ranma-motion ranma-current" stroke="currentColor" stroke-width="1.5">
                {[0, 8, 16, 24, 32].map((offset) => (
                  <path
                    key={offset}
                    transform={`translate(0 ${offset})`}
                    d="M-80 98C86 35 194 39 298 74S483 126 596 83S813 41 1040 98"
                  />
                ))}
              </g>
            </g>
          </g>
          <g transform="translate(0 -32)">
            <g stroke="currentColor" stroke-width="3" stroke-linecap="round">
              <path d="M0 237C101 235 179 257 254 214S360 182 422 256M538 256C600 182 631 172 706 214S859 235 960 237" />
            </g>
            <g transform="translate(292 198) rotate(22) scale(.58)">
              <use class="ranma-motion ranma-branch-leaves" href="#ranma-leaf" />
            </g>
            <g transform="translate(668 198) rotate(-22) scale(.58)">
              <use class="ranma-motion ranma-branch-leaves ranma-late-leaves" href="#ranma-leaf" />
            </g>

            <g
              class="ranma-motion ranma-current"
              fill="currentColor"
              stroke="currentColor"
              stroke-width="2.5"
            >
              <g transform="translate(190 46)">
                <g>
                  <path d="M155 111V76L183 70V104" fill="none" />
                  <path d="M155 76 183 70V75L155 81Z" />
                  <ellipse cx="149" cy="112" rx="7" ry="4.5" transform="rotate(-22 149 112)" />
                  <ellipse cx="177" cy="105" rx="7" ry="4.5" transform="rotate(-22 177 105)" />
                </g>
              </g>
              <g transform="translate(-135 10)">
                <g>
                  <path d="M752 138V103" fill="none" />
                  <path
                    d="M752 103C755 112 773 111 764 125C769 115 758 117 752 111Z"
                    stroke="none"
                  />
                  <ellipse cx="746" cy="139" rx="7" ry="4.5" transform="rotate(-22 746 139)" />
                </g>
              </g>
            </g>
          </g>
          {/* Pines: the visible crowns lead into tapering limbs and a rooted trunk. */}
          <g fill="currentColor">
            <path d="M-12 183 8 161C18 143 24 124 27 102C32 78 43 61 61 44L76 15 84 16 72 48C53 73 48 92 47 111C46 138 48 158 60 180Z" />
            <path d="M32 111C12 98-2 89-22 86L-25 77C1 79 24 90 39 97ZM42 85C67 73 86 62 96 44L100 27 107 29 104 48C94 70 71 82 43 94ZM59 59 31 49 3 51-2 46 31 40 64 49ZM76 39 111 24 150 27 156 32 111 31 70 49Z" />
            <path d="M905 182C923 159 927 136 925 115C922 91 911 72 902 51L896 9 907 7 914 48C930 65 939 88 944 111L949 155 969 183Z" />
            <path d="M932 112C951 90 971 85 992 86V77C965 78 945 85 929 100ZM923 85C888 81 871 72 852 56L833 35 839 31 859 50C879 65 901 68 917 69ZM907 54 938 43 963 19 970 24 944 49 913 64Z" />
            {[
              [18, 62, -7, 1.15],
              [89, 39, 6, 1.1],
              [146, 21, 3, 0.65],
              [34, 16, -4, 1.2],
              [850, 39, -7, 0.85],
              [907, 21, 8, 1.2],
              [961, 61, -9, 1.15],
            ].map(([x, y, angle, scale]) => (
              <g key={x} transform={`translate(${x} ${y}) rotate(${angle}) scale(${scale})`}>
                <path d="M-51 8-43 0-42 5-36-9-33-4-26-17-25-9-16-22-17-13-5-26-8-16 4-24 3-14 15-21 13-12 24-15 21-7 34-10 31-3 43-3 39 3 53 8Q26 17 2 10Q-26 18-51 8Z" />
                <path d="M-38 11-3 22 32 11 4 26 1 36-3 35-5 26Z" />
              </g>
            ))}
            <path d="M308-14 326 36Q338 55 378 69L391 74Q340 70 317 40L294-14Z" />
            <path d="M319 27 350 17 369 20 371 23 350 22 323 34Z" />
          </g>
          <g transform="translate(358 55) scale(.75)">
            <g>
              <g id="ranma-bird" fill="currentColor">
                <path d="M-7 5C-10-6-4-17 5-21L25-18C25-7 22 1 13 9L-17 25Z" />
                <g class="ranma-motion ranma-perched-head">
                  <path d="M2-17C5-29 19-32 27-25L37-22 27-20 24-11Z" />
                </g>
                <g class="ranma-motion ranma-perched-tail">
                  <path d="M-5 0 12 9-16 37-23 39-18 29-30 41-33 40-19 17Z" />
                </g>
                <path d="M5 5 8 15 17 17 9 18 5 16 2 8M13 3 16 13 23 15 15 16 11 6Z" />
              </g>
            </g>
          </g>
          <g id="ranma-flight" class="ranma-flight-origin" transform="translate(612 38) scale(.57)">
            <g>
              <g id="ranma-flying-bird" fill="currentColor">
                <g class="ranma-motion ranma-far-wing">
                  <path d="M-7 4C-11-13-3-27 12-39L8-24 20-34 14-16 19-20 9 5Z" />
                </g>
                <path d="M-22-1C-11-7 0-5 10-5C15-11 23-10 27-5L37-2 27 0C16 5 9 10-3 9L-22 7Z" />
                <g class="ranma-motion ranma-flight-tail">
                  <path d="M-17-1-49 1-52 4-51 10-44 13-15 7Z" />
                </g>
                <g class="ranma-motion ranma-wing">
                  <path d="M-12 3C-7-12-4-25-26-47L-29-47-19-32-29-42-31-40-20-27-31-35-31-31-19-20-28-25-27-20C-16-12-17 2-7 7Z" />
                </g>
              </g>
            </g>
          </g>
          <g class="ranma-animal-ground" transform="translate(165 173)">
            <g id="ranma-stag" fill="currentColor" transform="scale(.73)">
              <path d="M-67-77C-57-75-50-68-43-59C-43-50-49-39-54-32C-55-27-48-16-44-10Q-42-6-38-4L-35-2V0H-44Q-48-2-50-7L-64-30Q-66-34-63-47L-64-55Z" />
              <path d="M25-83C34-80 39-72 38-61C35-54 34-45 32-39L29-15Q28-9 29-6L33-3V0H25Q22-1 22-6L23-19 24-39Q23-50 21-57L14-67Z" />
              <path class="ranma-stag-lift-body" d={stagLiftContour(0)} />
              <g class="ranma-stag-lift-antlers">
                <path d="M62-127 58-133 52-137 45-140 36-141 29-147 25-154 33-149 39-146 50-144 47-150 40-154 35-163 42-160 45-156 52-153 55-144 62-138 68-133 70-127Z" />
                <path d="M67-127 68-137 65-147 59-156 55-167 57-175 60-178 60-168 63-160 70-153 74-146 81-149 87-155 90-165 92-160 91-152 84-145 75-141 76-134 74-127Z M70-153 71-163 76-170 80-173 78-166 75-161 75-148Z" />
              </g>
            </g>
          </g>
          <g class="ranma-animal-ground" transform="translate(805 173)">
            <g id="ranma-crane" fill="currentColor">
              <path d="M-21-91C-6-99 18-92 29-76C33-66 40-54 49-46L34-49 39-41 25-47 28-38 13-46C-9-41-36-57-21-91Z" />
              <path d="M-12-51-8-26-10-4-24 0H-6L-4-3 7 0H14L-3-6-2-28-5-53Z" />
              <g>
                <path d="M9-49 16-28 21-4 33 0H18L16-4 8 0H3L15-7 10-28 3-50Z" />
              </g>
              <path
                class="ranma-peck-neck"
                d={craneRestNeck}
                fill="none"
                stroke="currentColor"
                stroke-width="9"
                stroke-linecap="round"
              />
              <g class="ranma-peck-head" transform={craneRestHead}>
                <path d="M-4-6C5-10 13-3 9 4Q5 9-5 5L-37 1Z" />
              </g>
            </g>
          </g>
          <g class="ranma-reeds">
            {[32, 65, 893, 934].map((x) => (
              <g key={x} transform={`translate(${x} 173) scale(${x > 480 ? -0.65 : 0.65} .65)`}>
                <use class="ranma-motion ranma-reed" href="#ranma-grass" />
              </g>
            ))}
          </g>
          {[[258, 126]].map(([x, y]) => (
            <g key={x} transform={`translate(${x} ${y})`}>
              <path
                class="ranma-motion ranma-petal"
                d="M0 0Q-11-12-5-19Q8-15 0 0Z"
                fill="currentColor"
              />
            </g>
          ))}
          <g transform="translate(480 134) rotate(14) scale(.84)">
            {/* Transparent f-holes keep the instrument a single cut-paper silhouette. */}
            <g mask="url(#ranma-violin-cutouts)">
              <use href="#ranma-violin-solid" fill="currentColor" />
            </g>
            <g stroke="currentColor" stroke-linejoin="round">
              <path d="M61 80Q74-9 65-108L73-114 73-100" stroke-width="3" />
              <path d="M68 77 73-104" stroke-width="1.8" />
              <path d="M60 67H69V80H60Z" fill="currentColor" stroke-width="1" />
              <path d="M62 80V86" stroke-width="3" />
            </g>
          </g>
        </g>

        {/* The top is flush and straight; the carved shoulders belong to the lower edge. */}
        <path
          transform="translate(0 248) scale(1 -1)"
          d="M0 66H256Q268 66 277 53L296 27H397Q418 27 433 15H527Q542 27 563 27H664L683 53Q692 66 704 66H960V248H0ZM0 76V237H960V76H702Q684 76 675 61L657 38H561Q540 38 523 26H437Q420 38 399 38H303L285 61Q276 76 258 76Z"
          fill="currentColor"
          fill-rule="evenodd"
        />
      </svg>
    </div>
  );
});

const ranmaStyles = css`
  width: 100%;
  color: var(--ink);
  margin: 0 0 clamp(24px, 4vw, 44px);
  box-sizing: border-box;
  pointer-events: none;
  & svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: hidden;
  }
  --ranma-progress: 0;
  & .ranma-current {
    animation-name: ranma-current;
  }
  & .ranma-wing {
    transform-origin: -10px 5px;
    animation-name: ranma-wing;
  }
  & .ranma-far-wing {
    transform-origin: -1px 4px;
    animation-name: ranma-far-wing;
  }
  & .ranma-flight-tail {
    transform-origin: -18px 3px;
    animation-name: ranma-flight-tail;
  }
  & .ranma-perched-head {
    transform-origin: 11px -14px;
    animation-name: ranma-perched-head;
  }
  & .ranma-perched-tail {
    transform-origin: -3px 7px;
    animation-name: ranma-perched-tail;
  }
  & .ranma-petal {
    animation-name: ranma-petal;
  }
  & .ranma-motion {
    animation-duration: 1s;
    animation-timing-function: linear;
    animation-fill-mode: both;
    animation-play-state: paused;
    animation-delay: calc(var(--ranma-progress) * -1s);
  }
  & .ranma-motion.ranma-wing,
  & .ranma-motion.ranma-far-wing,
  & .ranma-motion.ranma-flight-tail,
  & .ranma-motion.ranma-perched-head,
  & .ranma-motion.ranma-perched-tail {
    animation-timing-function: ease-in-out;
  }
  @media (prefers-reduced-motion: no-preference) {
    & .ranma-motion.ranma-reed,
    & .ranma-motion.ranma-branch-leaves {
      transform-origin: 0px 0px;
      animation-name: ranma-breeze;
      animation-duration: calc(var(--ranma-breeze-length) * 1s);
      animation-delay: calc((var(--ranma-breeze-arrival) - var(--ranma-progress)) * 1s);
      animation-timing-function: ease-in-out;
    }
  }
  & .ranma-reeds > g:nth-child(1) {
    --ranma-breeze-arrival: 0.14;
    --ranma-breeze-length: 0.43;
    --ranma-breeze-lean: -14deg;
  }
  & .ranma-reeds > g:nth-child(2) {
    --ranma-breeze-arrival: 0.22;
    --ranma-breeze-length: 0.5;
    --ranma-breeze-lean: -10deg;
  }
  & .ranma-reeds > g:nth-child(3) {
    /* The right-hand roots already mirror the SVG, not the direction of the wind. */
    --ranma-breeze-arrival: 0.31;
    --ranma-breeze-length: 0.52;
    --ranma-breeze-lean: 11deg;
  }
  & .ranma-reeds > g:nth-child(4) {
    --ranma-breeze-arrival: 0.39;
    --ranma-breeze-length: 0.56;
    --ranma-breeze-lean: 15deg;
  }
  & .ranma-branch-leaves {
    --ranma-breeze-arrival: 0.26;
    --ranma-breeze-length: 0.48;
    --ranma-breeze-lean: -8deg;
  }
  & .ranma-branch-leaves.ranma-late-leaves {
    --ranma-breeze-arrival: 0.36;
    --ranma-breeze-length: 0.53;
    --ranma-breeze-lean: -10deg;
  }
  @keyframes ranma-current {
    0%,
    12% {
      transform: translate(0, 0);
      animation-timing-function: cubic-bezier(0.42, 0, 0.68, 1);
    }
    52% {
      transform: translate(13px, -2px);
      animation-timing-function: ease-in-out;
    }
    92%,
    100% {
      transform: translate(19px, -1px);
    }
  }
  /* Fold at the shoulder; a negative scale made both wings vanish edge-on at once. */
  @keyframes ranma-wing {
    0%,
    12% {
      transform: rotate(0) scaleY(1);
    }
    28% {
      transform: rotate(-78deg) scaleY(0.85);
    }
    48% {
      transform: rotate(-23deg) scaleY(0.94);
    }
    75%,
    100% {
      transform: rotate(-14deg) scaleY(0.96);
    }
  }
  @keyframes ranma-far-wing {
    0%,
    16% {
      transform: rotate(0) scaleY(1);
    }
    32% {
      transform: rotate(58deg) scaleY(0.81);
    }
    53% {
      transform: rotate(26deg) scaleY(0.91);
    }
    81%,
    100% {
      transform: rotate(17deg) scaleY(0.96);
    }
  }
  @keyframes ranma-narrow-wing {
    0% {
      transform: rotate(0) scaleY(1);
    }
    27% {
      transform: rotate(-79deg) scaleY(0.85);
    }
    57%,
    100% {
      transform: rotate(-39deg) scaleY(0.94);
    }
  }
  @keyframes ranma-narrow-far-wing {
    0%,
    2% {
      transform: rotate(0) scaleY(1);
    }
    32% {
      transform: rotate(48deg) scaleY(0.82);
    }
    63%,
    100% {
      transform: rotate(35deg) scaleY(0.94);
    }
  }
  @keyframes ranma-flight-tail {
    0%,
    19% {
      transform: rotate(0);
    }
    39% {
      transform: rotate(-10deg);
    }
    76%,
    100% {
      transform: rotate(0);
    }
  }
  @keyframes ranma-perched-head {
    0%,
    18%,
    67%,
    100% {
      transform: rotate(0);
    }
    33% {
      transform: rotate(-8deg);
    }
    48% {
      transform: rotate(-4deg);
    }
  }
  @keyframes ranma-perched-tail {
    0%,
    28%,
    79%,
    100% {
      transform: rotate(0);
    }
    48% {
      transform: rotate(6deg);
    }
    65% {
      transform: rotate(2deg);
    }
  }
  @keyframes ranma-breeze {
    0%,
    100% {
      transform: skewX(0deg);
    }
    39% {
      transform: skewX(var(--ranma-breeze-lean));
    }
    76% {
      transform: skewX(calc(-0.15 * var(--ranma-breeze-lean)));
    }
  }
  @keyframes ranma-petal {
    0%,
    17% {
      transform: translate(0, 0) rotate(0);
      animation-timing-function: ease-in-out;
    }
    62% {
      transform: translate(8px, 6px) rotate(11deg);
      animation-timing-function: ease-in-out;
    }
    100% {
      transform: translate(9px, 17px) rotate(22deg);
    }
  }
  @media (max-width: 600px) and (prefers-reduced-motion: no-preference) {
    /* With less sky below the header, settle into a low glide instead of raising the wings again. */
    & .ranma-motion.ranma-wing {
      animation-name: ranma-narrow-wing;
    }
    & .ranma-motion.ranma-far-wing {
      animation-name: ranma-narrow-far-wing;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    & .ranma-motion {
      animation: none;
    }
  }
  @media print {
    display: none;
  }
`;
