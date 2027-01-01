import type { ReactNode } from "react";

import { stroke } from "./glyphStroke.tsx";

/**
 * The folders with a mark of their own, by name: hue, then what is cut into
 * the folder's front.
 */
export const FOLDER_GLYPHS: Record<string, [string, ReactNode]> = {
  src: ["blue", stroke("M6.600 8.2 5 9.9l1.600 1.7M9.400 8.2 11 9.9l-1.6 1.7")],
  test: [
    "green",
    stroke("M7 7.7h2M7.300 7.7v1.500l-1.3 2.5h4L8.700 9.2V7.700"),
  ],
  e2e: ["green", stroke("M6.700 7.9v4l3.200-2z")],
  public: [
    "cyan",
    stroke(
      "M8 7.5a2.400 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8zM5.700 9.9h4.600M8 7.6c-1.2 1.5-1.2 3.1 0 4.6M8 7.6c1.200 1.5 1.2 3.1 0 4.6",
      0.9,
    ),
  ],
  migrations: [
    "rose",
    stroke(
      "M5.800 8.3c0-.5 1-.9 2.2-.9s2.200.4 2.2.9v3.100c0 .5-1 .9-2.2.9s-2.2-.4-2.2-.9zM5.800 8.4c0 .5 1 .9 2.2.9s2.200-.4 2.2-.9",
      1,
    ),
  ],
  // The two databases of an app's `migrations`: a feather and an elephant.
  sqlite: [
    "cyan",
    stroke(
      "M10.400 7.4c-2.7.2-4.2 1.7-4.2 3.800M5.700 12.400l2.900-3.100M6.300 11.1c1.9.2 3.700-1 4.100-3.700",
      1,
    ),
  ],
  postgres: [
    "indigo",
    stroke(
      "M5.300 8.2c.9-.9 2.300-.7 2.700.3.4-1 1.800-1.200 2.700-.3.5.8-.1 2.200-1.300 2.200M5.300 8.2c-.5.8.1 2.200 1.300 2.200M8 8.500v3.100a.9.9 0 0 0 1.700.3",
      1.05,
    ),
  ],
  api: [
    "violet",
    stroke("M5.500 8.5h5M5.500 11.3h5M9.800 8.5h.02M9.800 11.3h.02", 1.3),
  ],
  web: ["cyan", stroke("M5.300 7.7h5.400v4.400H5.300zM5.300 9.2h5.400", 1)],
  shared: [
    "slate",
    stroke("M6 10h4M10 8.2h.02M10 11.7h.02M6 10l3.900-1.8M6 10l3.900 1.7", 1.1),
  ],
  components: [
    "cyan",
    stroke(
      "M5.500 7.6h2v2h-2zM8.700 7.6h2v2h-2zM5.500 10.6h2v1.900h-2zM8.700 10.6h2v1.900h-2z",
      0.9,
    ),
  ],
  hooks: [
    "violet",
    stroke("M9.600 8.4a.8.8 0 1 0-.02 0v1.900a1.700 1.7 0 0 1-3.4 0v-.4", 1.1),
  ],
  helpers: [
    "amber",
    stroke("M6 11.9l2.500-2.5M8.400 7.9a1.500 1.5 0 1 0 1.9 1.9", 1.15),
  ],
  services: [
    "orange",
    stroke("M8 7.5v4.800M5.900 8.7l4.200 2.4M10.100 8.7l-4.2 2.4", 1.15),
  ],
  controllers: [
    "violet",
    stroke("M5.500 8.6h5M5.500 11.2h5M7 7.9v1.400M9 10.5v1.400", 1.1),
  ],
  entities: [
    "rose",
    stroke("M5.500 7.8h5v4.200h-5zM5.500 9.3h5M7.400 9.3v2.700", 1),
  ],
  schemas: [
    "amber",
    stroke(
      "M7 7.6c-.8 0-1 .4-1 1v.5c0 .5-.3.8-.7.8.4 0 .7.3.7.8v.5c0 .6.2 1 1 1M9 7.6c.8 0 1 .4 1 1v.5c0 .5.3.8.7.8-.4 0-.7.3-.7.8v.5c0 .6-.2 1-1 1",
      1,
    ),
  ],
  locales: [
    "green",
    stroke("M5.900 12l2.100-4.5 2.1 4.5M6.700 10.6h2.600", 1.1),
  ],
  ".vscode": [
    "slate",
    stroke(
      "M8 8.5a1.400 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM8 7.4v.6M8 11.8v.6M5.600 9.9h.6M9.800 9.9h.6",
      1,
    ),
  ],
};
