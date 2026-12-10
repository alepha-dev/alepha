/**
 * The React surface of the package: `@alepha/lore`.
 *
 * A subpath of its own, and **condition-free** — `types`, `import`, `default`
 * and `browser` all resolve this same file. That is the whole point. These
 * symbols used to live only behind the `browser` condition, which meant
 * `import { SigilRoot } from "@alepha/lore/sigil"` type-checked as a missing export
 * everywhere except a client bundle, and an SSR host failed on the server pass
 * of the very component it was told to render.
 *
 * It is not folded into the `.` entry either: that entry registers the module
 * and reaches `alepha/server`, so a headless API app imports it with no React
 * in sight. Rendering is opt-in, and paying for React should be too.
 *
 * Nothing here is mounted automatically. `<SigilRoot />` is the
 * batteries-included default; {@link useFeedbackUrl} is for a host app that
 * would rather render its own link, and {@link useOpenFeedback} for one that
 * opens the form from its own control, with a pre-filled text.
 */
export {
  type OpenSigilFeedbackOptions,
  openSigilFeedback,
  SigilFeedbackButton,
  type SigilFeedbackButtonProps,
} from "./components/SigilFeedbackButton.tsx";
export { SigilRoot } from "./components/SigilRoot.tsx";
export * from "./useFeedbackUrl.ts";
export * from "./useOpenFeedback.ts";
