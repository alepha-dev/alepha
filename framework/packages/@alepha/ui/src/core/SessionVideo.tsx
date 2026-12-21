import { useFileSource } from "alepha/react";
import type { ComponentProps } from "react";

export type SessionVideoProps = ComponentProps<"video">;

/**
 * `<video>` whose `src` may be a file the server keeps behind the session,
 * such as `/api/files/:id`: a native shell loads it with its token first
 * ({@link useFileSource}). Any other `src` is used as it is.
 */
export const SessionVideo = (props: SessionVideoProps) => {
  const src = useFileSource(props.src);
  // oxlint-disable-next-line jsx-a11y/media-has-caption -- the caller's tracks come as children
  return <video {...props} src={src} />;
};
