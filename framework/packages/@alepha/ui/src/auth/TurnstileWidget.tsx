import { AlephaError } from "alepha";
import { TrustedTypes } from "alepha/react";
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

/**
 * Cloudflare Turnstile global, injected by the api.js script.
 */
declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          "error-callback"?: () => void;
          "expired-callback"?: () => void;
          theme?: "light" | "dark" | "auto";
          appearance?: TurnstileAppearance;
          "before-interactive-callback"?: () => void;
          "after-interactive-callback"?: () => void;
        },
      ) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

/**
 * When the Turnstile widget is on screen: `always`, `execute` (once a
 * challenge runs), or `interaction-only` (only when Cloudflare needs the
 * visitor to click).
 */
export type TurnstileAppearance = "always" | "execute" | "interaction-only";

/**
 * Cloudflare Turnstile loader, idempotent across remounts.
 * Resolves once the global `window.turnstile` is ready.
 */
let turnstileLoader: Promise<void> | undefined;
const loadTurnstile = (): Promise<void> => {
  if (turnstileLoader) return turnstileLoader;
  turnstileLoader = new Promise<void>((resolve, reject) => {
    if (typeof window === "undefined") return resolve();
    if (window.turnstile) return resolve();
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-turnstile="1"]',
    );
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => {
        turnstileLoader = undefined;
        reject(new AlephaError("Turnstile script failed to load"));
      });
      return;
    }
    const s = document.createElement("script");
    // A fixed URL, through the framework's Trusted Types policy.
    s.src = TrustedTypes.scriptURL(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
    s.async = true;
    s.dataset.turnstile = "1";
    s.onload = () => resolve();
    s.onerror = () => {
      turnstileLoader = undefined;
      reject(new AlephaError("Turnstile script failed to load"));
    };
    document.head.appendChild(s);
  });
  return turnstileLoader;
};

export interface TurnstileWidgetHandle {
  /**
   * Force a fresh challenge (e.g. after a failed form submission: Turnstile
   * tokens are single-use). Emits `onToken(undefined)` until the user solves
   * the new challenge.
   */
  reset: () => void;
  /**
   * The current token, or the next one once the challenge is solved: a
   * submit awaits it rather than failing while Turnstile is still at work.
   * Resolves `undefined` when the widget errors out, so the server refuses
   * the send with its own message.
   */
  token: () => Promise<string | undefined>;
}

export interface TurnstileWidgetProps {
  /**
   * The imperative handle (`reset()`), passed as a prop since React 19.
   */
  ref?: Ref<TurnstileWidgetHandle>;
  /**
   * Public Turnstile site key (from the realm config or a public endpoint:
   * never ship the secret key to the browser).
   */
  siteKey: string;
  /**
   * Called with the challenge token once solved, and with `undefined` when
   * the token expires, errors out, or the widget is reset. Read the latest
   * value from state at submit time; tokens are single-use.
   */
  onToken?: (token: string | undefined) => void;
  /**
   * Called with `true` when Cloudflare asks the visitor to click the widget,
   * and with `false` once they did, or once the widget is gone. A submit
   * waiting for `token()` is then waiting for the person: disable its button
   * rather than show it at work.
   */
  onInteractive?: (interactive: boolean) => void;
  /**
   * When the widget is on screen. Defaults to `interaction-only`: nothing
   * shows, and no room is taken, unless Cloudflare challenges the visitor.
   */
  appearance?: TurnstileAppearance;
  className?: string;
}

/**
 * Cloudflare Turnstile captcha widget (explicit render, SPA-friendly).
 *
 * Loads the api.js script once per page, renders the challenge into a div,
 * and reports token state through `onToken`. Pair with the server-side
 * `CaptchaProvider.verify()` from `alepha/captcha`.
 *
 * ```tsx
 * const widget = useRef<TurnstileWidgetHandle>(null);
 * {siteKey && <TurnstileWidget ref={widget} siteKey={siteKey} />}
 * // on submit: const captchaToken = await widget.current?.token();
 * // after the send: widget.current?.reset();
 * ```
 */
export const TurnstileWidget = (props: TurnstileWidgetProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | undefined>(undefined);
  const appearance = props.appearance ?? "interaction-only";
  // Shown from the first frame only when asked to be; otherwise only while
  // Cloudflare asks the visitor something.
  const [interactive, setInteractive] = useState(false);
  const onInteractiveRef = useRef(props.onInteractive);
  useEffect(() => {
    onInteractiveRef.current = props.onInteractive;
  }, [props.onInteractive]);
  const interact = (value: boolean) => {
    setInteractive(value);
    onInteractiveRef.current?.(value);
  };
  // The render effect must not re-run when the parent passes a fresh
  // `onToken` arrow each render: route the latest callback through a ref.
  const onTokenRef = useRef(props.onToken);
  useEffect(() => {
    onTokenRef.current = props.onToken;
  }, [props.onToken]);

  // The latest token, and the submits waiting for the next one.
  const tokenRef = useRef<string | undefined>(undefined);
  const waitersRef = useRef<Array<(token: string | undefined) => void>>([]);
  // Set once the script failed to load or the widget errored out: no token is
  // coming, so a later submit must not wait for one.
  const failedRef = useRef(false);
  const settle = (token: string | undefined, final: boolean) => {
    tokenRef.current = token;
    if (token !== undefined) failedRef.current = false;
    onTokenRef.current?.(token);
    if (token !== undefined || final) {
      const waiters = waitersRef.current;
      waitersRef.current = [];
      for (const resolve of waiters) resolve(token);
    }
  };
  const fail = () => {
    failedRef.current = true;
    settle(undefined, true);
  };

  useImperativeHandle(props.ref, () => ({
    reset: () => {
      const id = widgetIdRef.current;
      if (id && window.turnstile) {
        try {
          window.turnstile.reset(id);
          // A widget runs its challenge again: a token may come after all.
          failedRef.current = false;
        } catch {}
      }
      settle(undefined, false);
    },
    token: () =>
      tokenRef.current !== undefined || failedRef.current
        ? Promise.resolve(tokenRef.current)
        : new Promise<string | undefined>((resolve) => {
            waitersRef.current.push(resolve);
          }),
  }));

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    failedRef.current = false;
    settle(undefined, false);
    let disposed = false;
    loadTurnstile()
      .then(() => {
        if (disposed || !window.turnstile || !el) return;
        widgetIdRef.current = window.turnstile.render(el, {
          sitekey: props.siteKey,
          appearance,
          theme: document.documentElement.classList.contains("dark")
            ? "dark"
            : "light",
          callback: (token) => settle(token, true),
          "expired-callback": () => settle(undefined, false),
          "error-callback": fail,
          "before-interactive-callback": () => interact(true),
          "after-interactive-callback": () => interact(false),
        });
      })
      .catch(fail);
    return () => {
      disposed = true;
      const id = widgetIdRef.current;
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {}
      }
      widgetIdRef.current = undefined;
      interact(false);
      // A submit still waiting gets no token: the server says why.
      settle(undefined, true);
    };
  }, [props.siteKey, appearance]);

  const shown = appearance !== "interaction-only" || interactive;
  return (
    <div
      ref={containerRef}
      data-testid="captcha"
      data-shown={shown}
      className={props.className}
      // Hidden, it stays in the page for Turnstile to run in, out of the
      // layout's flow: no gap, no reserved height.
      style={
        shown
          ? undefined
          : {
              position: "absolute",
              width: 0,
              height: 0,
              overflow: "hidden",
            }
      }
    />
  );
};
