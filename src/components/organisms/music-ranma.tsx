import { component$, useId } from "@qwik.dev/core";
import { css } from "@qstyle/qwik";

/** A carved opening, not an illustration laid on top of the page. */
export const MusicRanma = component$(() => {
  const instance = useId();
  const cutting = "ranma-violin-" + instance;
  const engraving = "ranma-lines-" + instance;
  return (
    <div css={ranmaStyles} class="music-ranma" aria-hidden="true">
      <svg viewBox="0 0 960 248" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false">
        <defs>
          <linearGradient id={engraving}>
            <stop offset="0" stop-color="currentColor" stop-opacity="0.08" />
            <stop offset=".17" stop-color="currentColor" />
            <stop offset=".83" stop-color="currentColor" />
            <stop offset="1" stop-color="currentColor" stop-opacity="0.08" />
          </linearGradient>
          <mask id={cutting} x="-52" y="-140" width="104" height="235" maskUnits="userSpaceOnUse">
            <path d="M-52-140H52V95H-52Z" fill="white" />
            <path d="M-1-90H1L2.5 4H-2.5ZM-7 45Q0 42 7 45L3 78H-3Z" fill="black" />
            <path d="M-11 28Q0 24 11 28" stroke="black" stroke-width="1.6" />
            <path
              d="M-11 14C-8 10-14 9-15 15C-18 23-14 30-20 36C-23 40-27 39-25 35M11 14C8 10 14 9 15 15C18 23 14 30 20 36C23 40 27 39 25 35"
              stroke="black"
              stroke-width="2.4"
              stroke-linecap="round"
            />
            <path
              d="M-2-132C-5-127-4-120-3-116M2-132C5-127 4-120 3-116M-2-109H2V-94H-2Z"
              stroke="black"
              stroke-width="1.3"
            />
          </mask>
        </defs>

        {/* The sill follows the outline of the opening without filling the paper beneath it. */}
        <path d="M0 0H960V10H0Z" fill="currentColor" />
        <path
          d="M0 187.5H265C298 187.5 323 202 347 219C365 231 381 239.5 409 239.5H551C579 239.5 595 231 613 219C637 202 662 187.5 695 187.5H960"
          stroke="currentColor"
          stroke-width="7"
        />

        {/* Two uneven pine boughs join the frame instead of forming separate ink blocks. */}
        <g fill="currentColor">
          <path d="M0 138C19 115 23 77 44 45L63 11H76L53 51C35 81 31 119 20 149L6 184H0ZM35 86C54 74 74 68 104 68L126 72 122 76 97 74C70 76 52 83 32 96ZM52 48 83 31 111 24 137 26 133 31 110 29 85 37 48 56ZM20 123 0 116V107L27 116Z" />
          <path d="M0 108V101L7 92 12 98 23 92 20 100 35 96 31 104 45 103 39 110 24 112 12 109 6 113ZM60 36 74 28 76 21 83 26 95 16 93 24 107 17 103 24 118 22 115 27 129 25 137 28 151 29 144 34 121 33 109 36 87 35 74 39Z" />
          <path d="M960 184H946C936 157 926 132 929 105C931 73 913 46 885 11H898C925 44 946 75 944 106C940 141 952 165 960 180ZM929 80C905 62 878 47 850 46L821 50 824 45 851 40C880 39 910 54 930 70ZM935 107 911 98 888 100 889 94 910 92 937 98ZM914 47 937 38 960 25V34L938 45 917 54Z" />
          <path d="M960 30 948 33 942 30 931 36 929 32 918 38 924 30 939 24 945 27 953 20 956 24 960 19ZM810 43 824 36 822 42 836 34 837 40 849 32 847 39 860 35 857 42 872 40 878 46 857 48 843 45 826 48ZM873 94 884 90 881 86 894 88 902 83 900 90 911 86 915 92 927 92 922 99 909 98 897 102 885 98Z" />
        </g>

        <g
          class="ranma-engraving"
          stroke={"url(#" + engraving + ")"}
          stroke-width="1.32"
          stroke-linecap="round"
        >
          <path d="M292 136C325 131 359 115 397 119M292 142C325 137 359 121 397 125M292 148C325 143 359 127 397 131M292 154C325 149 359 133 397 137M292 160C325 155 359 139 397 143" />
          <path d="M567 127C600 130 630 115 660 116M567 133C600 136 630 121 660 122M567 139C600 142 630 127 660 128M567 145C600 148 630 133 660 134M567 151C600 154 630 139 660 140" />
        </g>
        <g class="ranma-engraving" fill="currentColor">
          <path d="M351 141V119L365 115V138H362V120L354 122V141ZM352 139C347 137 342 141 343 144C344 147 352 145 354 141ZM364 136C359 134 354 138 355 141C357 144 364 142 365 138Z" />
          <path d="M607 138V114C611 118 620 116 621 123C616 120 613 121 610 120V138ZM608 136C604 134 599 138 600 141C601 144 609 142 610 138Z" />
        </g>

        {/* The moon and flyer share the right canopy's opening. */}
        <path
          class="ranma-engraving"
          d="M823 58A13 13 0 1 0 838 76A12 12 0 0 1 823 58Z"
          fill="currentColor"
        />
        <g transform="translate(735 78) scale(.56)" fill="currentColor">
          <g data-ranma-flyer>
            <path d="M-7 4C-11-13-3-27 12-39L8-24 20-34 14-16 19-20 9 5Z" />
            <path d="M-22-1C-11-7 0-5 10-5C15-11 23-10 27-5L37-2 27 0C16 5 9 10-3 9L-22 7ZM-17-1-49 1-52 4-51 10-44 13-15 7Z" />
            <path
              data-ranma-wing
              d="M-12 3C-7-12-4-25-26-47L-29-47-19-32-29-42-31-40-20-27-31-35-31-31-19-20-28-25-27-20C-16-12-17 2-7 7Z"
            />
          </g>
        </g>

        <g fill="currentColor" transform="translate(114 71) scale(.66)">
          <path d="M-8-11C-12-17-8-27 2-27C4-32 11-35 17-31L28-27 18-24C17-18 13-13 7-10Q0-6-8-8L-26-12-39-20-34-22-17-17Z" />
          <path
            d="M1-9 5 0 9 4H14M9-10 13-1 18 3H23"
            stroke="currentColor"
            stroke-width="2.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </g>

        {/* Four planted hooves, with the two forelegs and rear hocks reading separately. */}
        <g data-ranma-deer fill="currentColor" transform="translate(193 184) scale(.73)">
          <path d="M-67-77C-57-75-50-68-43-59C-43-50-49-39-54-32C-55-27-48-16-44-10Q-42-6-38-4L-35-2V0H-44Q-48-2-50-7L-64-30Q-66-34-63-47L-64-55Z" />
          <path d="M25-83C34-80 39-72 38-61C35-54 34-45 32-39L29-15Q28-9 29-6L33-3V0H25Q22-1 22-6L23-19 24-39Q23-50 21-57L14-67Z" />
          <path d="M-74-74C-82-69-90-72-91-76L-81-78-75-83C-61-98-43-94-26-90-11-87 6-88 19-94 30-102 36-113 46-123 39-125 32-129 28-138 37-137 47-134 54-127 61-132 68-131 75-128 79-125 82-122 87-121L97-118 99-114 94-109 86-108 76-110C70-110 65-108 61-103 57-97 55-85 51-78 48-71 47-64 46-57C48-49 48-38 48-27L48-12Q48-7 51-5L55-3V0H46Q43-1 43-6L43-25Q42-39 38-49L35-58C22-54 5-52-9-54-25-55-35-58-45-57L-58-46Q-66-36-73-30L-70-13Q-69-8-64-6L-59-4-58 0H-70Q-72-1-73-6L-81-28Q-83-32-80-36L-72-54C-77-63-79-69-74-74Z" />
          <path d="M62-127 58-133 52-137 45-140 36-141 29-147 25-154 33-149 39-146 50-144 47-150 40-154 35-163 42-160 45-156 52-153 55-144 62-138 68-133 70-127Z" />
          <path d="M67-127 68-137 65-147 59-156 55-167 57-175 60-178 60-168 63-160 70-153 74-146 81-149 87-155 90-165 92-160 91-152 84-145 75-141 76-134 74-127Z M70-153 71-163 76-170 80-173 78-166 75-161 75-148Z" />
        </g>
        <g fill="currentColor" transform="translate(768 184) scale(.83)">
          <path d="M-12-62-8-36-13-9-20-4-24-4-26-1H-16L-11-3-4-1H2L-4-4-7-7-1-35-4-64ZM11-65 14-39 21-8 29-4 34-3 35-1H23L18-3 13-1H7L12-4 15-8 8-38 4-64Z" />
          <path d="M-18-93C-9-101 11-101 24-93C33-87 36-76 44-70L55-64 41-65 46-60Q26-63 17-59C2-55-15-59-23-70Q-29-82-18-93Z" />
          <g data-ranma-crane>
            <path
              d="M-19-86C-33-90-41-78-55-83C-67-87-67-102-74-107Q-81-113-91-109"
              stroke="currentColor"
              stroke-width="6.6"
              stroke-linecap="round"
            />
            <path
              transform="translate(-91 -109)"
              d="M-5-3Q-2-6 3-5Q8-4 8-1Q7 4 2 4L-7 2-35 0-7-2Z"
            />
          </g>
        </g>

        <g fill="currentColor">
          <path d="M57 184Q53 161 36 151Q52 156 61 170Q61 148 72 137Q67 157 67 172Q75 158 88 154Q74 168 70 184ZM112 184Q107 170 100 166Q110 165 115 176Q117 162 124 158Q124 173 120 184ZM830 184Q829 174 821 166Q830 168 834 175Q835 155 842 150Q841 168 839 177Q847 169 853 168Q845 177 842 184ZM897 184Q895 167 881 159Q895 162 901 175Q901 154 912 146Q907 163 906 175Q915 166 925 163Q913 173 909 184Z" />
        </g>

        <g transform="translate(480 147.5) rotate(8) scale(.93)">
          <g mask={"url(#" + cutting + ")"} fill="currentColor">
            <path d="M0-52C-19-53-34-40-33-27C-33-16-27-9-30-3C-22-5-20 1-20 10C-20 21-24 33-35 31C-32 40-39 47-40 60C-43 80-24 88 0 88C24 88 43 80 40 60C39 47 32 40 35 31C24 33 20 21 20 10C20 1 22-5 30-3C27-9 33-16 33-27C34-40 19-53 0-52Z" />
            <path d="M-4-91H4L5-51H-5ZM-5-113H5L6-87H-6ZM-3-134C-6-133-6-128-7-124C-12-125-14-118-10-114L-6-111H6L10-114C14-118 12-125 7-124C6-128 6-133 3-134ZM-6-103H-12V-100H-6ZM6-109H12V-106H6ZM-6-90H-12V-97H-6ZM6-96H12V-93H6Z" />
            <ellipse cx="-13" cy="-101.5" rx="4" ry="3.1" />
            <ellipse cx="13" cy="-107.5" rx="4" ry="3.1" />
            <ellipse cx="-13" cy="-94" rx="4" ry="3.1" />
            <ellipse cx="13" cy="-94.5" rx="4" ry="3.1" />
          </g>
          <g transform="translate(0 -6)" stroke="currentColor" stroke-linejoin="round">
            <path d="M63 78Q68-11 64-103Q64-109 70-112L70-99" stroke-width="3" />
            <path d="M70 76 70-101" stroke-width="1.7" />
            <path d="M62 66H70V78H62Z" fill="currentColor" stroke-width="1.2" />
            <path d="M64 78V84" stroke-width="3" />
          </g>
        </g>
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
  & .ranma-engraving {
    opacity: 0.62;
  }
  & mask {
    mask-type: luminance;
  }
  @supports (animation-timeline: --ranma-opening) and (animation-duration: auto) and
    (view-timeline-inset: 1px 0px) and (animation-range: exit-crossing 0% exit-crossing 38%) {
    @media screen and (scripting: enabled) and (prefers-reduced-motion: no-preference) and (forced-colors: none) {
      /* The carving leaves the visible opening at the header, not the viewport edge. */
      view-timeline-name: --ranma-opening;
      view-timeline-axis: block;
      view-timeline-inset: var(--site-header-height, 52px) 0px;

      & [data-ranma-flyer],
      & [data-ranma-wing],
      & [data-ranma-crane] {
        animation-timeline: --ranma-opening;
        animation-duration: auto;
        animation-fill-mode: both;
      }
      & [data-ranma-flyer] {
        transform-origin: 0 0;
        animation-name: ranma-glide;
        animation-timing-function: cubic-bezier(0.24, 0.08, 0.64, 0.92);
        animation-range: exit-crossing 0% exit-crossing 38%;
      }
      & [data-ranma-wing] {
        transform-origin: -9px 5px;
        animation-name: ranma-wing-trim;
        animation-timing-function: ease-in-out;
        animation-range: exit-crossing 0% exit-crossing 38%;
      }
      & [data-ranma-crane] {
        transform-origin: -19px -86px;
        animation-name: ranma-crane-bow;
        animation-timing-function: ease-in-out;
        animation-range: exit-crossing 2% exit-crossing 34%;
      }
    }
  }
  @keyframes ranma-glide {
    from {
      transform: none;
    }
    to {
      transform: translate(106px, 21px) rotate(3deg);
    }
  }
  @keyframes ranma-wing-trim {
    0% {
      transform: none;
    }
    58% {
      transform: rotate(-13deg);
    }
    100% {
      transform: rotate(-7deg);
    }
  }
  @keyframes ranma-crane-bow {
    0%,
    100% {
      transform: none;
    }
    53% {
      transform: rotate(-10deg);
    }
  }
  @media (forced-colors: active) {
    & svg {
      color: CanvasText;
      forced-color-adjust: none;
    }
    & .ranma-engraving {
      opacity: 0.7;
    }
  }
  @media print {
    display: none;
  }
`;
