import { AlephaError } from "alepha";
/**
 * The runtime images an archive app runs on, pinned by digest. Debian slim,
 * never Alpine: musl breaks native modules. A static site runs no image:
 * Bay's proxy serves its files. Refreshed with each Bay release; between
 * releases `bay runtimes pull` resolves each tag to its newest digest and
 * records it in state.json, which beats the table.
 */
export interface RuntimeImage {
  runtime: "node" | "bun";
  major: string;
  tag: string;
  digest: string;
}

export const RUNTIME_IMAGES: RuntimeImage[] = [
  {
    runtime: "node",
    major: "22",
    tag: "node:22-slim",
    digest:
      "sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d",
  },
  {
    runtime: "node",
    major: "24",
    tag: "node:24-slim",
    digest:
      "sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205",
  },
  {
    runtime: "node",
    major: "26",
    tag: "node:26-slim",
    digest:
      "sha256:36793bcbb160a6a16cede1e62b93f84e26b78a972a8a4c0b879c1c12f22761ec",
  },
  {
    runtime: "bun",
    major: "1",
    tag: "oven/bun:1-slim",
    digest:
      "sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4",
  },
];

export const DEFAULT_MAJOR: Record<string, string> = { node: "26", bun: "1" };

export const imageRef = (image: RuntimeImage): string =>
  `${image.tag}@${image.digest}`;

export interface RuntimeSelection {
  ref: string;
  image?: RuntimeImage;
  warning?: string;
}

const numeric = (major: string) => Number.parseInt(major, 10) || 0;

export const supportedMajors = (runtime: string): string[] =>
  RUNTIME_IMAGES.filter((i) => i.runtime === runtime)
    .map((i) => i.major)
    .sort((a, b) => numeric(a) - numeric(b));

/**
 * The image for a runtime and major. A lock (`bay runtimes pull`) beats
 * the table's digest; a major the table lacks is refused with the list,
 * never run on a nearby one.
 */
export const selectRuntime = (
  runtime: string,
  major: string | undefined,
  locks: Record<string, string> = {},
): RuntimeSelection => {
  let warning: string | undefined;
  let wanted = major;
  if (!wanted) {
    wanted = DEFAULT_MAJOR[runtime];
    if (!wanted)
      throw new AlephaError(
        `no runtime image for "${runtime}": Bay runs node and bun`,
      );
    warning = `the manifest names no ${runtime} major, so it runs on ${runtime} ${wanted}; rebuild with a current alepha to record the one it was built for`;
  }
  const image = RUNTIME_IMAGES.find(
    (i) => i.runtime === runtime && i.major === wanted,
  );
  if (!image) {
    const supported = supportedMajors(runtime);
    if (!supported.length)
      throw new AlephaError(
        `no runtime image for "${runtime}": Bay runs node and bun`,
      );
    throw new AlephaError(
      `${runtime} ${wanted} is not supported by this Bay; supported majors: ${supported.join(", ")}. Build for one of them (engines.${runtime} in package.json), or upgrade Bay`,
    );
  }
  return {
    ref: locks[image.tag] || imageRef(image),
    image,
    ...(warning ? { warning } : {}),
  };
};
