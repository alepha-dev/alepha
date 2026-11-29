import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Segmented,
} from "@alepha/ui";
import {
  IconChevronLeft,
  IconChevronRight,
  IconMaximize,
} from "@tabler/icons-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import AdminShot from "./AdminShot.tsx";

export interface TourShot {
  /** The capture's path without `-light.png` or `-dark.png`. */
  base: string;
  label: string;
  caption: string;
}

export interface ShotTourProps {
  id: string;
  /** The alternate section background, as the page's blocks take turns. */
  alt?: boolean;
  title: ReactNode;
  /** The pitch under the title: one or two `admin-lead` paragraphs. */
  children: ReactNode;
  shots: TourShot[];
  /** The switcher's accessible name. */
  label: string;
  /** The `alt` text before each screen's name. */
  altPrefix: string;
  /** The captures' pixel size. */
  width?: number;
  height?: number;
  /** Put the screens on the left and the pitch on the right. */
  reverse?: boolean;
}

/**
 * A section of a product page: the pitch on one side, real screens of the
 * product on the other, switched with a `Segmented` and opened full size in a
 * lightbox whose arrows step through them.
 */
const ShotTour = (props: ShotTourProps) => {
  const { shots } = props;
  const [index, setIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);

  const go = useCallback(
    (next: number) => setIndex((next + shots.length) % shots.length),
    [shots.length],
  );

  // Arrow keys drive the lightbox. Dialog already owns Escape.
  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(index + 1);
      if (e.key === "ArrowLeft") go(index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed, index, go]);

  const shot = shots[index];
  const size = { width: props.width, height: props.height };

  return (
    <section
      id={props.id}
      className={`home-block home-section${props.alt ? " home-section-alt" : ""}`}
    >
      <div className="container-wide container">
        <div className={`admin-layout${props.reverse ? " is-reversed" : ""}`}>
          <div className="admin-left">
            <h2 className="section-title">{props.title}</h2>
            {props.children}
          </div>

          <div className="admin-right">
            <Segmented
              aria-label={props.label}
              className="mx-auto h-auto! max-w-full flex-wrap"
              options={shots.map((it, i) => ({
                value: String(i),
                label: it.label,
              }))}
              value={String(index)}
              onChange={(value) => setIndex(Number(value))}
            />

            <button
              type="button"
              className="admin-thumb"
              onClick={() => setZoomed(true)}
              aria-label={`Open ${shot.label} full size`}
            >
              <AdminShot
                base={shot.base}
                label={shot.label}
                altPrefix={props.altPrefix}
                {...size}
              />
              <span className="admin-thumb-zoom" aria-hidden="true">
                <IconMaximize size={16} />
              </span>
            </button>

            <p className="admin-caption">{shot.caption}</p>
          </div>
        </div>
      </div>

      <Dialog open={zoomed} onOpenChange={setZoomed}>
        <DialogContent className="admin-lightbox w-[min(1200px,calc(100%-2rem))] max-w-none! sm:max-w-none!">
          <div className="flex items-baseline gap-3 pe-8">
            <DialogTitle>{shot.label}</DialogTitle>
            <span className="text-muted-foreground font-mono text-xs">
              {index + 1} / {shots.length}
            </span>
          </div>

          <div className="admin-lightbox-frame">
            <Button
              variant="outlined"
              size="icon"
              className="admin-nav admin-nav-prev"
              onClick={() => go(index - 1)}
              aria-label="Previous screen"
            >
              <IconChevronLeft />
            </Button>

            <AdminShot
              base={shot.base}
              label={shot.label}
              altPrefix={props.altPrefix}
              {...size}
            />

            <Button
              variant="outlined"
              size="icon"
              className="admin-nav admin-nav-next"
              onClick={() => go(index + 1)}
              aria-label="Next screen"
            >
              <IconChevronRight />
            </Button>
          </div>

          <DialogDescription>{shot.caption}</DialogDescription>
        </DialogContent>
      </Dialog>
    </section>
  );
};

export default ShotTour;
