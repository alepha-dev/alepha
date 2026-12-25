import {
  type DependencyList,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

/**
 * Listens to a form for as long as the component is mounted, from the moment
 * its DOM is on screen (#Q6349). `attach` returns what detaches it.
 *
 * Neither React effect does it alone:
 *
 * - a passive effect runs after the paint: an edit made in between was never
 *   heard, and the field, or `dirty`, stayed wrong for good;
 * - a layout effect is undone while a `<Suspense>` above hides the component,
 *   which then misses whatever the form says until it is shown again.
 *
 * So it attaches in a layout effect, and detaches in the cleanup of a passive
 * one, which a hidden component keeps.
 *
 * @internal
 */
export const useFormListener = (
  attach: () => (() => void) | undefined,
  deps: DependencyList,
): void => {
  // A new object each time a dependency changes: what this render listens to.
  // `deps` is this hook's own dependency list, so it cannot be an array
  // literal here.
  // oxlint-disable-next-line react/use-memo
  const target = useMemo(() => ({}), deps);
  const attached = useRef<{ target: object; detach?: () => void }>(undefined);

  useLayoutEffect(() => {
    // Shown again after a `<Suspense>` hid it: still listening.
    if (attached.current?.target === target) return;
    attached.current?.detach?.();
    attached.current = { target, detach: attach() };
  }, [target]);

  useEffect(
    () => () => {
      // On a dependency change the layout effect above has already moved on.
      if (attached.current?.target !== target) return;
      attached.current.detach?.();
      attached.current = undefined;
    },
    [target],
  );
};
