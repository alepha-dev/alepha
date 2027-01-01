import { cn } from "@alepha/ui";

/**
 * The pictures Lore is drawn with: one per pillar, and `shore`, the wide
 * landscape behind the sign-in pages.
 */
export type LorePictureName = "plan" | "remember" | "build" | "ship" | "shore";

export interface LorePictureProps {
  /**
   * Which picture, and so which pair of files: `<name>-light.webp` and
   * `<name>-dark.webp`, in `apps/lore/public/images/welcome`.
   */
  name: LorePictureName;
  /**
   * Added to both images: their size, fit and position.
   */
  className?: string;
}

/**
 * One of Lore's pictures, in the version made for the current mode.
 *
 * The files carry no background: the dark one is white ink on transparency and
 * the light one black ink, so a picture sits on any theme's surface without a
 * box around it. Decoration, always: the text beside it carries the message.
 */
const LorePicture = (props: LorePictureProps) => {
  const src = (mode: "light" | "dark") =>
    `/images/welcome/${props.name}-${mode}.webp`;

  return (
    <>
      <img
        src={src("light")}
        alt=""
        loading="lazy"
        decoding="async"
        className={cn("dark:hidden", props.className)}
      />
      <img
        src={src("dark")}
        alt=""
        loading="lazy"
        decoding="async"
        className={cn("hidden dark:block", props.className)}
      />
    </>
  );
};

export default LorePicture;
