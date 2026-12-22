import { useEffect, useState } from "react";

import { CardDesignDocument } from "./CardDesignDocument.ts";

export interface CardDesignTheme {
  theme: Record<string, string>;
  dark: boolean;
}

/**
 * Lore's theme as the page shows it (#Q5989), read again when the reader
 * switches it: a mockup's frame inherits none of the page's variables.
 * Undefined until the page is mounted.
 */
export const useCardDesignTheme = (): CardDesignTheme | undefined => {
  const [current, setCurrent] = useState<CardDesignTheme>();
  useEffect(() => {
    const root = document.documentElement;
    const read = () =>
      setCurrent({
        theme: CardDesignDocument.themeOf(root),
        dark: root.classList.contains("dark"),
      });
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, []);
  return current;
};
