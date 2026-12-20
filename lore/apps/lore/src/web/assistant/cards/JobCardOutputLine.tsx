import type { ReactNode } from "react";

export interface JobCardOutputLineProps {
  line: string;
}

/**
 * One line of a command's output in a job card (#Q5767): `file:line`
 * references dimmed, the word "error" in red, the rest as printed.
 */
const JobCardOutputLine = (props: JobCardOutputLineProps) => {
  const parts: ReactNode[] = [];
  const pattern =
    /([\w@./-]+\.[A-Za-z]{1,5}(?::\d+(?::\d+)?|\(\d+,\d+\)))|(\b(?:error|ERROR|Error)\b)/g;
  let last = 0;
  for (const match of props.line.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(props.line.slice(last, index));
    parts.push(
      match[1] ? (
        <span key={index} className="text-muted-foreground">
          {match[1]}
        </span>
      ) : (
        <span key={index} className="text-danger-text">
          {match[2]}
        </span>
      ),
    );
    last = index + match[0].length;
  }
  if (last < props.line.length) parts.push(props.line.slice(last));
  return (
    <div className="min-h-[1lh] break-all whitespace-pre-wrap">{parts}</div>
  );
};

export default JobCardOutputLine;
