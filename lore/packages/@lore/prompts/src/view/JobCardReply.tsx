import { Button, cn } from "@alepha/ui/view";
import { useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import JobCardReplyLink from "./JobCardReplyLink.tsx";

export interface JobCardReplyProps {
  text: string;
  /**
   * The machine kept only a part of it.
   */
  cut: boolean;
}

/**
 * The agent's reply, as the Markdown it wrote, folded after a few lines.
 *
 * An agent wrote it and the frame is sandboxed: a link opens through the
 * host, a full web address only, an image is its alternative text since the
 * frame loads nothing, and raw HTML is not drawn, which is
 * `react-markdown`'s default.
 */
const JobCardReply = (props: JobCardReplyProps) => {
  const long =
    props.text.length > 320 || props.text.trim().split("\n").length > 4;
  const [open, setOpen] = useState(false);
  const folded = long && !open;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <div
        data-testid="job-reply"
        data-folded={folded}
        className={cn(
          "flex w-full min-w-0 flex-col gap-2 break-words",
          "[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_h4]:font-semibold",
          "[&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5",
          "[&_code]:bg-muted [&_code]:rounded [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs",
          "[&_pre]:bg-muted [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:p-2 [&_pre_code]:p-0",
          "[&_blockquote]:text-muted-foreground [&_blockquote]:border-s-2 [&_blockquote]:ps-3",
          "[&_table]:block [&_table]:overflow-x-auto [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:px-2 [&_th]:py-1 [&_th]:text-start",
          folded &&
            "max-h-24 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
        )}
      >
        <Markdown remarkPlugins={PLUGINS} components={COMPONENTS}>
          {props.text}
        </Markdown>
      </div>
      {long && (
        <Button
          size="xs"
          variant="link"
          intent="none"
          className="px-0"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show all"}
        </Button>
      )}
      {props.cut && (
        <p className="text-muted-foreground text-xs">
          The reply was cut: it was too long to keep whole.
        </p>
      )}
    </div>
  );
};

/*
 * Held outside the component: a new one on each render would mount every
 * link again.
 */
const PLUGINS = [remarkGfm];
const COMPONENTS: Components = {
  a: JobCardReplyLink,
  img: ({ alt }) => alt,
};

export default JobCardReply;
