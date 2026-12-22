import { useLayoutEffect, useRef, useState } from "react";

import CardDesignFrame from "./CardDesignFrame.tsx";

export interface CardDesignCanvasProps {
  title: string;
  html: string;
  /**
   * The width the page is laid out at, in pixels.
   */
  width: number;
}

/**
 * A mockup laid out at one device's width (#Q5989), shrunk to fit where the
 * room is narrower: a desktop page on a phone stays a desktop page. It
 * scrolls inside its own frame.
 */
const CardDesignCanvas = (props: CardDesignCanvasProps) => {
  const canvas = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const measure = () =>
      setRoom({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = room.width ? Math.min(1, room.width / props.width) : 1;
  return (
    <div
      ref={canvas}
      className="bg-muted relative min-h-0 flex-1 overflow-hidden"
      data-testid="card-design-canvas"
      data-width={props.width}
    >
      <CardDesignFrame
        title={props.title}
        html={props.html}
        className="absolute top-0"
        style={{
          width: props.width,
          height: room.height / scale,
          left: Math.max(0, (room.width - props.width * scale) / 2),
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
      />
    </div>
  );
};

export default CardDesignCanvas;
