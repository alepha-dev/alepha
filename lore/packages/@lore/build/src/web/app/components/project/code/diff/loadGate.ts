export type LoadGate = <T>(load: () => Promise<T>) => Promise<T>;

/**
 * Runs at most `limit` loads at once, the others in the order they came: a
 * fast scroll through a large diff asks for its files a few at a time.
 */
export const loadGate = (limit: number): LoadGate => {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (load) => {
    if (running >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }
    try {
      return await load();
    } finally {
      // Its place goes to the next one, or is given back.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
};
