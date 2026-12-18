import { useAlepha, useInject, useStore } from "alepha/react";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";

import {
  formatReference,
  isReferenceKind,
} from "../../../schemas/typedReference.ts";
import {
  type InspectorReference,
  inspectorReferenceAtom,
} from "../atoms/inspectorReferenceAtom.ts";
import { sidePanelAtom } from "../atoms/sidePanelAtom.ts";
import { ElementReferenceRegistry } from "../registries/ElementReferenceRegistry.ts";

/**
 * True only for an unmodified primary click (no Cmd/Ctrl/Shift/Alt, left
 * button, not already prevented). Modifier and middle clicks keep the browser's
 * default link behaviour (new tab / window).
 */
export const isPlainLeftClick = (
  event: Pick<
    MouseEvent,
    | "button"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "defaultPrevented"
  >,
): boolean =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

export interface UseInspectorReferenceOptions {
  surface: "chat" | "agents";
  projectId: number;
  projectSlug: string;
  /**
   * True only where the inspector is a docked pane (Chat >= 1280 px, Agents
   * >= lg). Below that, clicks navigate as usual.
   */
  enabled: boolean;
  /**
   * Optional active room or session id; when it changes, any open reference
   * owned by this surface is cleared so switching rooms or sessions returns
   * the inspector to its tabs.
   */
  scopeKey?: string;
  /**
   * Called when a reference opens so a collapsed inspector expands onto it.
   */
  onOpen?: () => void;
}

export interface UseInspectorReferenceResult {
  /**
   * The active reference for this surface and project, if any.
   */
  active: InspectorReference | undefined;
  /**
   * Attempts to open `href` inside this inspector pane. Returns `true` when
   * `enabled` is true and the link matches a registered reference kind with a
   * read `panel` (`#Q`, `#F`, `#E`); returns `false` otherwise so the link
   * falls through to normal navigation.
   */
  openHref: (href: string) => boolean;
  /**
   * Closes the active reference view and returns the inspector to its tabs.
   */
  close: () => void;
}

/**
 * Coordinates the docked read-only reference view in Chat and Agents inspectors
 * with `ElementReferenceRegistry` and `sidePanelAtom` (#Q5583).
 */
export const useInspectorReference = (
  options: UseInspectorReferenceOptions,
): UseInspectorReferenceResult => {
  const { surface, projectId, projectSlug, enabled, scopeKey, onOpen } =
    options;
  const alepha = useAlepha();
  const references = useInject(ElementReferenceRegistry);
  const [reference, setReference] = useStore(inspectorReferenceAtom);
  const [side, setSide] = useStore(sidePanelAtom);

  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  const active =
    enabled &&
    reference &&
    reference.surface === surface &&
    reference.projectId === projectId
      ? reference
      : undefined;

  // Another right-side panel took over (e.g. JobSidePanel or the floating
  // agent): clear the reference view so the two stay mutually exclusive.
  useEffect(() => {
    if (
      reference &&
      reference.surface === surface &&
      side?.panel !== "reference"
    ) {
      setReference(undefined);
    }
  }, [reference, surface, side?.panel, setReference]);

  // Narrowing the viewport or leaving the project clears this surface's
  // reference view.
  useEffect(() => {
    if (
      reference &&
      reference.surface === surface &&
      (!enabled || reference.projectId !== projectId)
    ) {
      setReference(undefined);
      if (alepha.store.get(sidePanelAtom)?.panel === "reference") {
        setSide({});
      }
    }
  }, [reference, surface, enabled, projectId, setReference, setSide, alepha]);

  // Switching rooms or agent sessions clears any reference owned by this surface.
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    const current = alepha.store.get(inspectorReferenceAtom);
    if (current?.surface === surface) {
      setReference(undefined);
      if (alepha.store.get(sidePanelAtom)?.panel === "reference") {
        setSide({});
      }
    }
  }, [scopeKey, surface, alepha, setReference, setSide]);

  // Unmounting the mode page clears any reference this surface owned.
  useEffect(
    () => () => {
      const current = alepha.store.get(inspectorReferenceAtom);
      if (current?.surface === surface) {
        alepha.store.set(inspectorReferenceAtom, undefined);
        if (alepha.store.get(sidePanelAtom)?.panel === "reference") {
          alepha.store.set(sidePanelAtom, {});
        }
      }
    },
    [alepha, surface],
  );

  const openHref = useCallback(
    (href: string): boolean => {
      if (!enabled || !projectId || !projectSlug) return false;
      const path = normalizeSameOriginPath(href);
      if (!path) return false;
      const hit = references.match(path, projectSlug);
      if (!hit || !hit.kind.panel) return false;
      const label =
        isReferenceKind(hit.kind.kind) && /^\d+$/.test(hit.id)
          ? formatReference(hit.kind.kind, Number(hit.id))
          : `#${hit.id}`;
      setSide({ panel: "reference" });
      setReference({
        surface,
        projectId,
        projectSlug,
        kind: hit.kind.kind,
        id: hit.id,
        href: path,
        label,
      });
      onOpenRef.current?.();
      return true;
    },
    [
      enabled,
      projectId,
      projectSlug,
      references,
      surface,
      setSide,
      setReference,
    ],
  );

  const close = useCallback(() => {
    setReference(undefined);
    if (alepha.store.get(sidePanelAtom)?.panel === "reference") {
      setSide({});
    }
  }, [alepha, setReference, setSide]);

  return { active, openHref, close };
};

const normalizeSameOriginPath = (href: string): string | undefined => {
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  if (typeof window === "undefined") return undefined;
  try {
    const url = new URL(href);
    if (url.origin !== window.location.origin) return undefined;
    return url.pathname + url.search + url.hash;
  } catch {
    return undefined;
  }
};
