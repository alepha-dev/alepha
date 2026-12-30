import { cn } from "@alepha/ui";
import { Circle } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import LorePenCaret from "./LorePenCaret.tsx";
import type { LoreWritten } from "./LoreWriting.ts";

export interface LoreWritingBoxProps {
  written: LoreWritten;
}

/**
 * The few lines a call is written in: the last ones stay in sight, the ones
 * before scroll up and out, faded once there are some.
 */
const LoreWritingBox = (props: LoreWritingBoxProps) => {
  const { text, objectives, at } = props.written;
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useLayoutEffect(() => {
    const paper = box.current?.firstElementChild;
    if (!box.current || !paper) return;
    setFull(paper.scrollHeight > box.current.clientHeight + 1);
  }, [text, objectives.length]);
  return (
    <div
      ref={box}
      data-testid="lore-writing"
      className={cn(
        "mt-1 flex h-[72px] flex-col justify-end overflow-hidden",
        full && "lore-paper",
      )}
    >
      <div className="text-muted-foreground min-h-full shrink-0 text-[13px] leading-5 break-words whitespace-pre-line">
        {text}
        {at === "text" && <LorePenCaret />}
        {objectives.map((title, index) => (
          <div key={index} className="flex gap-2">
            <Circle aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
            <span className="min-w-0">
              {title}
              {at === "objectives" && index === objectives.length - 1 && (
                <LorePenCaret />
              )}
            </span>
          </div>
        ))}
        {at === "objectives" && objectives.length === 0 && <LorePenCaret />}
      </div>
    </div>
  );
};

export default LoreWritingBox;
