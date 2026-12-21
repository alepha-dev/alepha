import { useContext, useEffect, useMemo, useState } from "react";

import { AlephaContext } from "../contexts/AlephaContext.ts";
import { FileSources } from "../services/FileSources.ts";

/**
 * What an `<img>`, a `<video>` or an `<audio>` takes as `src` for a file the
 * server keeps behind a session.
 *
 * On the web it is the URL itself, from the first render. In a native shell
 * the file is loaded with the session's token first: `undefined` until then,
 * and the URL itself when it could not be, so the element fails as it would on
 * the web and its `onError` still runs.
 *
 * @example
 * ```tsx
 * const src = useFileSource(`/api/files/${props.fileId}`);
 * return <img src={src} alt={props.name} />;
 * ```
 */
export const useFileSource = (url?: string): string | undefined => {
  // Read without `useInject`: an avatar also renders outside an app.
  const alepha = useContext(AlephaContext);
  const files = useMemo(() => alepha?.inject(FileSources), [alepha]);
  const [loaded, setLoaded] = useState<{ url: string; src: string }>();
  const direct = url && files ? files.direct(url) : url;

  useEffect(() => {
    if (!files || !url || direct !== undefined) {
      return;
    }
    let shown = true;
    files.acquire(url).then(
      (src) => shown && setLoaded({ url, src }),
      () => shown && setLoaded({ url, src: url }),
    );
    return () => {
      shown = false;
      files.release(url);
    };
  }, [files, url, direct]);

  return direct ?? (loaded?.url === url ? loaded?.src : undefined);
};
