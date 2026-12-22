import type { ReactNode } from "react";

import type { FileKind } from "./fileKind.ts";
import { stroke } from "./glyphStroke.tsx";

const tile = (letters: ReactNode) => (
  <>
    <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor" />
    <g
      fill="none"
      stroke="var(--fi-ink)"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {letters}
    </g>
  </>
);
const S = (
  <path d="M12.2 7.6c-.4-.5-.9-.7-1.6-.7-.9 0-1.5.4-1.5 1.1 0 1.6 3.3.8 3.3 2.6 0 .8-.7 1.3-1.7 1.3-.8 0-1.4-.3-1.8-.8" />
);
const T = <path d="M3.8 7h3.9M5.75 7v4.8" />;
const J = <path d="M6.6 7v3.5c0 .9-.5 1.4-1.3 1.4-.6 0-1-.2-1.4-.7" />;
const atom = (
  <>
    <circle cx="8" cy="8" r="1.35" fill="currentColor" />
    <g fill="none" stroke="currentColor" strokeWidth="1.1">
      <ellipse cx="8" cy="8" rx="6.6" ry="2.55" />
      <ellipse cx="8" cy="8" rx="6.6" ry="2.55" transform="rotate(60 8 8)" />
      <ellipse cx="8" cy="8" rx="6.6" ry="2.55" transform="rotate(120 8 8)" />
    </g>
  </>
);
const braces = stroke(
  "M6 2.4c-1.5 0-2 .7-2 1.9v1.8C4 7.3 3.5 8 2.3 8 3.5 8 4 8.7 4 9.9v1.800c0 1.2.5 1.9 2 1.9M10 2.4c1.500 0 2 .7 2 1.9v1.800c0 1.2.5 1.9 1.7 1.9-1.2 0-1.7.7-1.7 1.9v1.800c0 1.2-.5 1.9-2 1.9",
  1.35,
);
const page = (extra: ReactNode) => (
  <>
    {stroke(
      "M9.300 1.7H4.500A1.500 1.5 0 0 0 3 3.2v9.600a1.500 1.5 0 0 0 1.5 1.5h7a1.500 1.5 0 0 0 1.5-1.5V5.400zM9.200 1.8v2.400c0 .8.5 1.3 1.3 1.3h2.400",
    )}
    {extra}
  </>
);
const gear = (
  <>
    <circle
      cx="8"
      cy="8"
      r="2.1"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
    />
    {stroke(
      "M8 1.7v2M8 12.3v2M1.700 8h2M12.300 8h2M3.550 3.55l1.400 1.4M11.050 11.05l1.400 1.4M12.450 3.55l-1.4 1.4M4.950 11.05l-1.4 1.4",
      1.7,
    )}
    <circle
      cx="8"
      cy="8"
      r="4.3"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
    />
  </>
);

/**
 * Each kind's hue (a `--fi-*` token of the app's `code.css`, so one drawing
 * reads on both grounds) and its marks. What is cut out of a filled shape is
 * drawn in `--fi-ink`.
 */
export const FILE_GLYPHS: Record<FileKind, [string, ReactNode]> = {
  ts: [
    "blue",
    tile(
      <>
        {T}
        {S}
      </>,
    ),
  ],
  js: [
    "amber",
    tile(
      <>
        {J}
        {S}
      </>,
    ),
  ],
  tsx: ["cyan", atom],
  jsx: ["amber", atom],
  json: [
    "amber",
    <>
      {braces}
      <circle cx="8" cy="8" r="1" fill="currentColor" />
    </>,
  ],
  css: [
    "violet",
    stroke(
      "M6.300 2.3 4.9 13.7M11.100 2.3 9.7 13.7M2.600 5.7h11.200M2.200 10.3h11.200",
      1.45,
    ),
  ],
  html: [
    "orange",
    stroke(
      "M5 4.3 1.6 8 5 11.7M11 4.3 14.4 8 11 11.7M9.200 2.8 6.8 13.2",
      1.35,
    ),
  ],
  md: [
    "slate",
    <>
      {stroke(
        "M2.900 3.2h10.200a1.400 1.4 0 0 1 1.4 1.4v6.800a1.400 1.4 0 0 1-1.4 1.4H2.900a1.400 1.4 0 0 1-1.4-1.4V4.600a1.400 1.4 0 0 1 1.4-1.4z",
        1.15,
      )}
      {stroke(
        "M4 10.2V5.900l1.900 2.3 1.9-2.3v4.300M11.200 5.9v4.100M9.700 8.6l1.500 1.5 1.5-1.5",
        1.2,
      )}
    </>,
  ],
  readme: [
    "blue",
    stroke(
      "M8 4.2C6.800 3.2 5.2 2.8 1.7 2.8v9.500c3.500 0 5.1.4 6.3 1.4 1.2-1 2.8-1.4 6.3-1.4V2.800C10.800 2.8 9.2 3.2 8 4.2zM8 4.2v9.500M4 5.8c.8.05 1.4.2 2 .4M4 8.4c.8.05 1.4.2 2 .4",
    ),
  ],
  agents: [
    "violet",
    <>
      {stroke(
        "M3.900 5.3h8.200a1.600 1.6 0 0 1 1.6 1.6v4.300a1.600 1.6 0 0 1-1.6 1.6H3.900a1.600 1.6 0 0 1-1.6-1.6V6.900a1.600 1.6 0 0 1 1.6-1.6zM8 5.2V2.700",
      )}
      <circle cx="8" cy="2.3" r="1.05" fill="currentColor" />
      {stroke("M5.900 8.3v1.300M10.100 8.3v1.300", 1.5)}
    </>,
  ],
  yml: [
    "rose",
    <>
      <circle cx="3.3" cy="3.6" r="1.3" fill="currentColor" />
      {stroke(
        "M3.300 4.5v6.200c0 .9.5 1.4 1.4 1.4h1.500M3.300 8h2.900M8.400 3.6h5.200M8.400 8h5.200M8.400 12.1h5.200",
        1.35,
      )}
    </>,
  ],
  toml: [
    "orange",
    stroke(
      "M4.700 2.5H2.300v11h2.400M11.300 2.5h2.400v11h-2.4M5.700 5.3h4.600M8 5.3v5.700",
      1.35,
    ),
  ],
  config: ["slate", gear],
  tsconfig: [
    "blue",
    <>
      {stroke(
        "M4.500 1.9h7A2.600 2.6 0 0 1 14.1 4.5v7a2.600 2.6 0 0 1-2.6 2.6h-7a2.600 2.6 0 0 1-2.6-2.6v-7a2.600 2.6 0 0 1 2.6-2.6z",
        1.2,
      )}
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {T}
        {S}
      </g>
    </>,
  ],
  lock: [
    "slate",
    <>
      <rect x="3" y="7" width="10" height="7" rx="1.7" fill="currentColor" />
      {stroke("M5.200 7V4.900a2.800 2.8 0 0 1 5.6 0V7", 1.4)}
      <path
        d="M8 9.6v1.800"
        stroke="var(--fi-ink)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </>,
  ],
  env: [
    "amber",
    <>
      <circle
        cx="5"
        cy="10.6"
        r="3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      {stroke("M7.300 8.3l5.900-5.9M10.400 5.2l2.100 2.1", 1.4)}
    </>,
  ],
  sql: [
    "rose",
    <>
      <ellipse cx="8" cy="3.9" rx="5" ry="2.1" fill="currentColor" />
      {stroke(
        "M3 3.9v8.100c0 1.2 2.2 2.1 5 2.1s5-.9 5-2.1V3.900M3 8c0 1.2 2.2 2.1 5 2.1S13 9.2 13 8",
      )}
    </>,
  ],
  image: [
    "green",
    <>
      {stroke(
        "M3.500 2.5h9a1.500 1.5 0 0 1 1.5 1.5v8a1.500 1.5 0 0 1-1.5 1.5h-9A1.500 1.5 0 0 1 2 12V4a1.500 1.5 0 0 1 1.5-1.5zM2.200 11.7l3.500-3.5 2.5 2.5M7.400 10l2.400-2.4 4 4",
      )}
      <circle cx="5.5" cy="5.7" r="1.1" fill="currentColor" />
    </>,
  ],
  svg: [
    "orange",
    <>
      <rect
        x="1.3"
        y="10.9"
        width="3.3"
        height="3.3"
        rx=".8"
        fill="currentColor"
      />
      <rect
        x="11.4"
        y="10.9"
        width="3.3"
        height="3.3"
        rx=".8"
        fill="currentColor"
      />
      <rect
        x="6.35"
        y="2.1"
        width="3.3"
        height="3.3"
        rx=".8"
        fill="currentColor"
      />
      {stroke("M3 10.7c0-3.7 1.3-5.9 3.2-6.7M13 10.7c0-3.7-1.3-5.9-3.2-6.7")}
    </>,
  ],
  sh: [
    "green",
    <>
      {stroke(
        "M3.300 2.5h9.400A1.600 1.6 0 0 1 14.3 4.1v7.800a1.600 1.6 0 0 1-1.6 1.6H3.300a1.600 1.6 0 0 1-1.6-1.6V4.100a1.600 1.6 0 0 1 1.6-1.6z",
        1.15,
      )}
      {stroke("M4.500 6l2 2-2 2M8.300 10.2h3", 1.3)}
    </>,
  ],
  git: [
    "orange",
    <>
      <circle cx="4.5" cy="3.6" r="1.6" fill="currentColor" />
      <circle cx="4.5" cy="12.4" r="1.6" fill="currentColor" />
      <circle cx="11.7" cy="5.4" r="1.6" fill="currentColor" />
      {stroke("M4.500 5v6M11.700 7c0 2.3-2.3 2.9-7 3.3", 1.35)}
    </>,
  ],
  docker: [
    "blue",
    <>
      <g fill="currentColor">
        <rect x="2.2" y="6.3" width="2.1" height="2.1" rx=".3" />
        <rect x="4.8" y="6.3" width="2.1" height="2.1" rx=".3" />
        <rect x="7.4" y="6.3" width="2.1" height="2.1" rx=".3" />
        <rect x="4.8" y="3.7" width="2.1" height="2.1" rx=".3" />
        <rect x="7.4" y="3.7" width="2.1" height="2.1" rx=".3" />
        <path d="M1.200 9.1h10.300c1 0 1.5-.5 1.6-1.3.8 0 1.5.3 1.9.8-.4.7-1.1 1-2 1-.7 2.6-2.7 4-5.7 4-3.6 0-5.7-1.5-6.1-4.5z" />
      </g>
    </>,
  ],
  test: [
    "green",
    <>
      {stroke(
        "M6.200 1.9h3.600M6.800 2v4.100l-3.9 6.2c-.6 1 .1 2 1.2 2h7.800c1.100 0 1.8-1 1.2-2L9.200 6.1V2",
        1.3,
      )}
      <path
        d="M5.300 9.8h5.400l1.500 2.5c.2.4 0 .8-.5.8H4.300c-.5 0-.7-.4-.5-.8z"
        fill="currentColor"
      />
    </>,
  ],
  package: [
    "red",
    stroke(
      "M8 1.7l5.600 3.1v6.400L8 14.3l-5.6-3.1V4.800zM2.600 4.9 8 7.9l5.400-3M8 8v6.200M5.200 3.3l5.500 3",
      1.25,
    ),
  ],
  bun: [
    "bun",
    <>
      <path
        d="M8 3.2c3.800 0 6.6 2.2 6.6 5.1 0 2.7-2.7 4.7-6.6 4.7S1.400 11 1.4 8.3c0-2.9 2.8-5.1 6.6-5.1z"
        fill="currentColor"
      />
      <g
        stroke="var(--fi-ink)"
        strokeWidth="1.2"
        strokeLinecap="round"
        fill="none"
      >
        <path d="M5.300 8.2v.5M10.700 8.2v.5M7.200 9.6c.4.5 1.2.5 1.6 0M8.300 3.3c.7.7.8 1.5.5 2.3" />
      </g>
    </>,
  ],
  lint: [
    "violet",
    <>
      {stroke("M2.500 13.5l7.300-7.3M8.300 4.7l3 3", 1.5)}
      {stroke(
        "M12.200 1.8v2.400M11 3h2.400M13.700 9v1.800M12.800 9.9h1.800M5.300 2.3v1.800M4.400 3.2h1.800",
        1.15,
      )}
    </>,
  ],
  editor: [
    "slate",
    stroke(
      "M2.200 3.3h11.600M6.300 6.5h7.500M6.300 9.6h7.500M2.200 12.7h11.600M2.200 6.5 4 8.05 2.2 9.6",
      1.35,
    ),
  ],
  mcp: [
    "cyan",
    stroke(
      "M5.600 1.9v3.400M10.400 1.9v3.400M3.700 5.3h8.600v2.200A4.300 4.3 0 0 1 8 11.8a4.300 4.3 0 0 1-4.3-4.3zM8 11.9v2.400",
      1.35,
    ),
  ],
  lore: [
    "indigo",
    <>
      <path
        d="M8 1.2c.6 3.9 2.1 5.7 6.2 6.8C10.100 9.1 8.6 10.9 8 14.8 7.4 10.9 5.9 9.1 1.8 8 5.9 6.9 7.4 5.1 8 1.2z"
        fill="currentColor"
      />
    </>,
  ],
  alepha: [
    "green",
    <>{stroke("M2.200 13.3 8 2.7l5.800 10.6M4.900 9.6h6.200", 1.75)}</>,
  ],
  license: [
    "amber",
    stroke(
      "M8 2v11.600M4.800 13.6h6.400M3 4.3h10M3 4.5 1.3 8.9c.9 1.3 2.5 1.3 3.4 0zM13 4.5l-1.7 4.4c.9 1.3 2.5 1.3 3.4 0z",
    ),
  ],
  pdf: [
    "red",
    page(<rect x="3.2" y="8.8" width="9.6" height="3.2" fill="currentColor" />),
  ],
  font: [
    "slate",
    stroke(
      "M2 12.8 5.9 3.2l3.900 9.6M3.400 9.7h5M14 7.8v5M14 10.3a2 2.3 0 1 1-4 0 2 2.3 0 1 1 4 0",
      1.3,
    ),
  ],
  audio: [
    "rose",
    stroke("M2 6.7v2.600M5 4.2v7.600M8 2.3v11.400M11 5v6M14 6.7v2.600", 1.5),
  ],
  video: [
    "rose",
    <>
      {stroke(
        "M3.100 3h9.800a1.500 1.5 0 0 1 1.5 1.5v7a1.500 1.5 0 0 1-1.5 1.5H3.100a1.500 1.5 0 0 1-1.5-1.5v-7A1.500 1.5 0 0 1 3.1 3z",
        1.15,
      )}
      <path d="M6.500 5.7v4.600l3.900-2.3z" fill="currentColor" />
    </>,
  ],
  zip: [
    "amber",
    page(
      stroke(
        "M6.800 3.2h.02M8.200 5h.02M6.800 6.8h.02M8.200 8.6h.02M7.500 10.6v1.300",
        1.5,
      ),
    ),
  ],
  binary: [
    "slate",
    page(stroke("M5.700 8.3v3.300M8.200 8.3h2v3.300h-2z", 1.15)),
  ],
  text: ["slate", page(stroke("M5.500 8h5M5.500 10.7h3.400"))],
};
