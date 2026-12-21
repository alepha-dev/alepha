import { useFileSource } from "alepha/react";
import type { ComponentProps } from "react";

export type SessionImageProps = ComponentProps<"img">;

/**
 * `<img>` whose `src` may be a file the server keeps behind the session,
 * such as `/api/files/:id`: a native shell loads it with its token first
 * ({@link useFileSource}). Any other `src` is used as it is.
 */
export const SessionImage = (props: SessionImageProps) => {
  const src = useFileSource(props.src);
  // The alternative text is the caller's, as on a plain `<img>`.
  // oxlint-disable-next-line jsx-a11y/alt-text
  return <img {...props} src={src} />;
};
