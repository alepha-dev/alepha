import { type ReactNode, useState } from "react";

export interface FadeInProps {
  as?: "span" | "div" | "pre";
  /**
   * How long ago it was first drawn, in milliseconds. Absent: it is shown
   * at once.
   */
  age?: number;
  className?: string;
  children?: ReactNode;
}

/**
 * A word, or a whole block, that fades in from where its age puts it. The
 * age it mounts with is the one that counts: changing the delay of a running
 * animation would make it jump.
 */
export const FadeIn = (props: FadeInProps) => {
  const Tag = props.as ?? "span";
  const [age] = useState(props.age);
  const fades = age !== undefined;
  const className = [props.className, fades && "alepha-fade-in"]
    .filter(Boolean)
    .join(" ");
  return (
    <Tag
      className={className || undefined}
      style={fades ? { animationDelay: `-${age}ms` } : undefined}
    >
      {props.children}
    </Tag>
  );
};
