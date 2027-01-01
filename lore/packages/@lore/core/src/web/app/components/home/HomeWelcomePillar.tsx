import { ArrowUpRight } from "lucide-react";

import LorePicture from "../shared/LorePicture.tsx";

export interface HomeWelcomePillarProps {
  /**
   * Which pillar, and so which picture (`LorePicture`).
   */
  pillar: "plan" | "remember" | "build" | "ship";
  title: string;
  description: string;
  /**
   * The guide that opens this pillar's section, on alepha.dev.
   */
  href: string;
}

/**
 * One of Lore's four pillars (Plan, Remember, Build, Ship): a cell of the welcome
 * page's ruled band, an image fading into the card above its words.
 *
 * ## The picture is a background
 *
 * It fills the top of the card and fades out before the title, so the words
 * always sit on the page background. It has no background of its own
 * (`LorePicture`), so its sides need no fade. At rest it is held back; hover
 * raises its opacity and grows it slightly, which reads as the picture
 * surfacing. The mask never changes on hover: a mask does not transition, so a
 * second one would jump. Opacity and transform only, so the hover stays on the
 * compositor.
 *
 * The whole cell is a link to the pillar's guide, like the feature cells
 * under it (`HomeWelcomeFeature`), and shows the same arrow on hover.
 */
const HomeWelcomePillar = (props: HomeWelcomePillarProps) => {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noreferrer"
      className="bg-background group relative block overflow-hidden"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_bottom,black_48%,transparent_66%)] opacity-75 transition-[opacity,transform] duration-500 ease-out group-hover:scale-[1.03] group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        <LorePicture
          name={props.pillar}
          className="h-[88%] w-full object-contain object-top md:object-cover"
        />
      </div>
      {/*
        Bottom-aligned while the pillars stack; side by side, the words start
        at one height in every cell, so a shorter description (Ship's) no
        longer drops its title below the others. A longer one grows the row.
      */}
      <div className="relative flex min-h-56 flex-col justify-end gap-1 p-5 md:min-h-72 md:justify-start md:p-6 md:pt-44">
        <span className="flex items-center gap-1 text-base font-semibold">
          {props.title}
          <ArrowUpRight className="text-muted-foreground size-4 opacity-0 transition-opacity group-hover:opacity-100" />
        </span>
        <span className="text-muted-foreground text-sm leading-snug">
          {props.description}
        </span>
      </div>
    </a>
  );
};

export default HomeWelcomePillar;
