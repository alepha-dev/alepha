import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import * as React from "react";

import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
  type DrawerDescriptionProps,
  type DrawerTitleProps,
  type DrawerTriggerProps,
} from "./Drawer.tsx";
import { POPUP_ARROW_CLASS, PopupArrowSvg } from "./PopupArrowSvg.tsx";
import { useIsMobile } from "./useIsMobile.ts";
import { cn } from "./utils.ts";

type PopoverContextValue = {
  mobile: boolean;
};

/**
 * Context exemption: the parts of ONE compound `Popover` share whether they
 * render as an anchored popover (desktop) or a bottom-sheet `Drawer` (mobile).
 */
const PopoverContext = React.createContext<PopoverContextValue>({
  mobile: false,
});

export type PopoverMobileMode = "drawer" | "popover";

export type PopoverProps = PopoverPrimitive.Root.Props & {
  /**
   * How the popover renders on phones (below `md`, `useIsMobile()`):
   *
   * - `"drawer"` (default): renders a swipe-to-dismiss bottom sheet (`Drawer`).
   * - `"popover"`: keeps the anchored `@base-ui/react/popover` popup on phones.
   *
   * @default "drawer"
   */
  mobile?: PopoverMobileMode;
};

const Popover = (props: PopoverProps) => {
  const {
    mobile = "drawer",
    open: controlledOpen,
    defaultOpen = false,
    onOpenChange,
    modal,
    children,
    ...rest
  } = props;
  const isMobile = useIsMobile();
  const useDrawer = isMobile && mobile === "drawer";

  const [internalOpen, setInternalOpen] = React.useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean, eventDetails?: unknown) => {
      if (!isControlled) {
        setInternalOpen(nextOpen);
      }
      onOpenChange?.(nextOpen, eventDetails as never);
    },
    [isControlled, onOpenChange],
  );

  const contextValue = React.useMemo<PopoverContextValue>(
    () => ({ mobile: useDrawer }),
    [useDrawer],
  );

  if (useDrawer) {
    return (
      <PopoverContext.Provider value={contextValue}>
        <Drawer
          open={open}
          onOpenChange={(next, details) => handleOpenChange(next, details)}
          modal={modal ?? true}
          showSwipeHandle
          swipeDirection="down"
        >
          {children}
        </Drawer>
      </PopoverContext.Provider>
    );
  }

  return (
    <PopoverContext.Provider value={contextValue}>
      <PopoverPrimitive.Root
        data-slot="popover"
        open={controlledOpen}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange}
        modal={modal}
        {...rest}
      >
        {children}
      </PopoverPrimitive.Root>
    </PopoverContext.Provider>
  );
};

export type PopoverTriggerProps = PopoverPrimitive.Trigger.Props;

const PopoverTrigger = (props: PopoverTriggerProps) => {
  const ctx = React.useContext(PopoverContext);
  if (ctx.mobile) {
    const {
      openOnHover: _openOnHover,
      delay: _delay,
      closeDelay: _closeDelay,
      ...drawerProps
    } = props;
    return (
      <DrawerTrigger
        data-slot="popover-trigger"
        {...(drawerProps as DrawerTriggerProps)}
      />
    );
  }
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
};

export type PopoverContentProps = PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "arrowPadding" | "side" | "sideOffset"
  > & {
    /**
     * Render a floating arrow pointing toward the trigger across all 12
     * `side` × `align` placements and collision flips (#Q5617). Ignored when
     * the popover renders as a mobile bottom-sheet `Drawer`.
     *
     * @default false
     */
    arrow?: boolean;
  };

const PopoverContent = (props: PopoverContentProps) => {
  const ctx = React.useContext(PopoverContext);
  const {
    className,
    align = "center",
    alignOffset = 0,
    arrow = false,
    arrowPadding = 10,
    side = "bottom",
    sideOffset = arrow ? 8 : 4,
    children,
    ...rest
  } = props;

  if (ctx.mobile) {
    const {
      initialFocus: _initialFocus,
      finalFocus: _finalFocus,
      ...divRest
    } = rest;
    return (
      <DrawerContent className="max-h-[85dvh] w-full!">
        <div
          data-slot="popover-content"
          className={cn(
            "flex flex-col gap-2.5 overflow-y-auto p-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm",
            typeof className === "string" ? className : undefined,
            "w-full! max-w-none!",
          )}
          {...(divRest as React.ComponentProps<"div">)}
        >
          {children as React.ReactNode}
        </div>
      </DrawerContent>
    );
  }

  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        arrowPadding={arrowPadding}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "bg-popover text-popover-foreground ring-foreground/10 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-start-2 data-[side=inline-start]:slide-in-from-end-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 z-50 flex w-72 origin-(--transform-origin) flex-col gap-2.5 rounded-lg p-2.5 text-sm shadow-md ring-1 outline-hidden duration-100",
            className,
          )}
          {...rest}
        >
          {children}
          {arrow && (
            <PopoverPrimitive.Arrow
              data-slot="popover-arrow"
              className={POPUP_ARROW_CLASS}
            >
              <PopupArrowSvg />
            </PopoverPrimitive.Arrow>
          )}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
};

export type PopoverHeaderProps = React.ComponentProps<"div">;

const PopoverHeader = (props: PopoverHeaderProps) => {
  const { className, ...rest } = props;
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...rest}
    />
  );
};

export type PopoverTitleProps = PopoverPrimitive.Title.Props;

const PopoverTitle = (props: PopoverTitleProps) => {
  const ctx = React.useContext(PopoverContext);
  const { className, ...rest } = props;
  if (ctx.mobile) {
    return (
      <DrawerTitle
        data-slot="popover-title"
        className={cn(
          "font-medium",
          typeof className === "string" ? className : undefined,
        )}
        {...(rest as DrawerTitleProps)}
      />
    );
  }
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...rest}
    />
  );
};

export type PopoverDescriptionProps = PopoverPrimitive.Description.Props;

const PopoverDescription = (props: PopoverDescriptionProps) => {
  const ctx = React.useContext(PopoverContext);
  const { className, ...rest } = props;
  if (ctx.mobile) {
    return (
      <DrawerDescription
        data-slot="popover-description"
        className={cn(
          "text-muted-foreground",
          typeof className === "string" ? className : undefined,
        )}
        {...(rest as DrawerDescriptionProps)}
      />
    );
  }
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...rest}
    />
  );
};

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
