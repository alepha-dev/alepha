import { ArrowLeft } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { Button } from "../core/Button.tsx";
import { Skeleton } from "../core/Skeleton.tsx";
import { cn } from "../core/utils.ts";
import type { DetailNotFound } from "./DetailLayout.tsx";

export interface ConfigLayoutBack {
  /**
   * What the link goes back to, the list this thing belongs to: "Bots".
   */
  label: string;
  /**
   * The list's address, so a middle click or "Open link in new tab" works.
   */
  href?: string;
  /**
   * A plain click, which navigates in place. Without it the browser follows
   * `href`.
   */
  onClick?: () => void;
}

export interface ConfigLayoutProps {
  /**
   * The way back to the list, above the header.
   */
  back?: ConfigLayoutBack;
  /**
   * What the thing looks like: an avatar, an icon tile. Drawn at the start of
   * the header, at whatever size the caller gives it (`size-12` reads best).
   */
  identity?: ReactNode;
  /**
   * Its name.
   */
  title: ReactNode;
  /**
   * One line under the name: a handle, a kind, an address.
   */
  subtitle?: ReactNode;
  /**
   * Small badges after the name: built-in, overridden, disabled.
   */
  badges?: ReactNode;
  /**
   * What acts on the whole thing rather than on a field: delete, reset,
   * duplicate. `size="sm"` buttons, at the end of the header.
   */
  actions?: ReactNode;
  /**
   * The bar that saves: pinned to the bottom of the page while it scrolls,
   * so Save is always in reach however long the sections. Usually the form's
   * Cancel and Save, end-aligned. Omit it for a page that saves field by
   * field.
   */
  footer?: ReactNode;
  /**
   * Replaces the page with a skeleton. Only for the first load: gate it on
   * "loading **and** no data yet", never on a refetch.
   */
  loading?: boolean;
  /**
   * Replaces the page with a message and a way back.
   */
  notFound?: DetailNotFound;
  /**
   * `ConfigSection`s.
   */
  children?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * The page where ONE thing is configured: a bot, an integration, a webhook.
 * The third detail standard, beside `PlateLayout` (a thing with views big
 * enough to be tabs) and `DetailLayout` (an identity aside, its records in
 * tabs).
 *
 * Here there is nothing to switch between: the thing IS its settings, read
 * top to bottom in one scroll.
 *
 * - **A header**: the way back to the list, the thing's identity, name and
 *   one line, and the actions on the whole of it.
 * - **Sections** (`ConfigSection`): each a row, its title and what it
 *   governs on the start side, its fields on the end side, the GitHub and
 *   Stripe settings shape; stacked on a phone.
 * - **A save bar** pinned to the bottom, so a form taller than the screen
 *   never hides its Save.
 *
 * The body is capped at a readable measure (`max-w-5xl`) and centred: a
 * form stretched across a wide screen puts its labels a long way from their
 * fields. It does not scroll itself: put it in a scrolling parent.
 */
export const ConfigLayout = (props: ConfigLayoutProps) => {
  if (props.loading) {
    return (
      <div
        data-slot="config-layout"
        data-testid={props["data-testid"]}
        data-loading=""
        className={cn(
          "mx-auto flex w-full max-w-5xl flex-col gap-6",
          props.className,
        )}
      >
        <div className="flex items-center gap-4">
          <Skeleton className="size-12 rounded-xl" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-32" />
          </div>
        </div>
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (props.notFound) {
    return (
      <div
        data-slot="config-layout"
        data-testid={props["data-testid"]}
        className={cn(
          "mx-auto flex w-full max-w-5xl flex-col items-start gap-3 py-8",
          props.className,
        )}
      >
        <p className="text-muted-foreground text-sm">
          {props.notFound.message}
        </p>
        <Button variant="outlined" size="sm" onClick={props.notFound.onBack}>
          <ArrowLeft />
          {props.notFound.backLabel}
        </Button>
      </div>
    );
  }

  const back = props.back;
  const onBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!back?.onClick) return;
    // A modified or middle click opens a new tab: the browser's.
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    back.onClick();
  };

  return (
    <div
      data-slot="config-layout"
      data-testid={props["data-testid"]}
      className={cn("mx-auto flex w-full max-w-5xl flex-col", props.className)}
    >
      <header data-slot="config-layout-header" className="flex flex-col gap-3">
        {back && (
          <a
            href={back.href ?? "#"}
            onClick={onBack}
            data-slot="config-layout-back"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex w-fit items-center gap-1 rounded-sm text-xs font-medium outline-none focus-visible:ring-2"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            {back.label}
          </a>
        )}
        <div className="flex flex-wrap items-center gap-4">
          {props.identity && (
            <div data-slot="config-layout-identity" className="shrink-0">
              {props.identity}
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold tracking-tight">
                {props.title}
              </h1>
              {props.badges}
            </div>
            {props.subtitle && (
              <p className="text-muted-foreground truncate text-sm">
                {props.subtitle}
              </p>
            )}
          </div>
          {props.actions && (
            <div
              data-slot="config-layout-actions"
              className="flex shrink-0 items-center gap-2"
            >
              {props.actions}
            </div>
          )}
        </div>
      </header>

      <div
        data-slot="config-layout-body"
        className="border-border mt-6 flex flex-col divide-y border-t"
      >
        {props.children}
      </div>

      {props.footer && (
        <div
          data-slot="config-layout-footer"
          className="bg-background/95 supports-[backdrop-filter]:bg-background/80 border-border sticky bottom-0 z-10 -mx-1 mt-2 flex items-center justify-end gap-2 border-t px-1 py-3 backdrop-blur"
        >
          {props.footer}
        </div>
      )}
    </div>
  );
};
