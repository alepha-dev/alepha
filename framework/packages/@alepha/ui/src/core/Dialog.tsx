import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import * as React from "react";

import { Button } from "./Button.tsx";
import { cn } from "./utils.ts";

export type DialogProps = DialogPrimitive.Root.Props;

const Dialog = (props: DialogProps) => {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
};

export type DialogTriggerProps = DialogPrimitive.Trigger.Props;

const DialogTrigger = (props: DialogTriggerProps) => {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
};

export type DialogPortalProps = DialogPrimitive.Portal.Props;

const DialogPortal = (props: DialogPortalProps) => {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
};

export type DialogCloseProps = DialogPrimitive.Close.Props;

const DialogClose = (props: DialogCloseProps) => {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
};

export type DialogOverlayProps = DialogPrimitive.Backdrop.Props;

const DialogOverlay = (props: DialogOverlayProps) => {
  const { className, ...rest } = props;
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs",
        className,
      )}
      {...rest}
    />
  );
};

export type DialogContentProps = DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
};

const DialogContent = (props: DialogContentProps) => {
  const { className, children, showCloseButton = true, ...rest } = props;
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          // `left-1/2` with `-translate-x-1/2` is physical on purpose: centring
          // lands on the same point in either reading direction. The height is
          // bound to the viewport and the popup scrolls, so a tall body never
          // pushes the footer's buttons out of reach. A dialog that sizes and
          // scrolls itself overrides both (`overflow-visible` keeps what it
          // had before the cap). `grid-cols-1` is `minmax(0, 1fr)`: without it
          // the one implicit column is `auto`, sized to the min-content of its
          // widest child, so a long value in a select trigger widened the form
          // past `max-w-*`, the popup scrolled sideways and the footer's
          // buttons left the screen. With it the column is the popup's width,
          // and the trigger's `truncate` ends the value with an ellipsis. A
          // dialog sized to its content (`w-fit`) passes `grid-cols-[auto]`,
          // or a narrow screen squeezes it below that content.
          "bg-popover text-popover-foreground ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 grid-cols-1 gap-4 overflow-y-auto rounded-xl p-4 text-sm ring-1 duration-100 outline-none sm:max-w-sm",
          className,
        )}
        {...rest}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="minimal"
                className="absolute end-2 top-2"
                size="icon-sm"
              />
            }
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
};

export type DialogHeaderProps = React.ComponentProps<"div">;

const DialogHeader = (props: DialogHeaderProps) => {
  const { className, ...rest } = props;
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...rest}
    />
  );
};

export type DialogFooterProps = React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
};

const DialogFooter = (props: DialogFooterProps) => {
  const { className, showCloseButton = false, children, ...rest } = props;
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "bg-muted/50 -mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t p-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...rest}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outlined" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  );
};

export type DialogTitleProps = DialogPrimitive.Title.Props;

const DialogTitle = (props: DialogTitleProps) => {
  const { className, ...rest } = props;
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className,
      )}
      {...rest}
    />
  );
};

export type DialogDescriptionProps = DialogPrimitive.Description.Props;

const DialogDescription = (props: DialogDescriptionProps) => {
  const { className, ...rest } = props;
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-muted-foreground *:[a]:hover:text-foreground text-sm *:[a]:underline *:[a]:decoration-current/40 *:[a]:decoration-[0.5px] *:[a]:underline-offset-4 *:[a]:transition-colors *:[a]:hover:decoration-current *:[a]:hover:decoration-1",
        className,
      )}
      {...rest}
    />
  );
};

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
