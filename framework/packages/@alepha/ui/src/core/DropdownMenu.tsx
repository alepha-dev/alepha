import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";

import {
  Drawer,
  DrawerContent,
  DrawerTrigger,
  type DrawerTriggerProps,
} from "./Drawer.tsx";
import { POPUP_ARROW_CLASS, PopupArrowSvg } from "./PopupArrowSvg.tsx";
import { useIsMobile } from "./useIsMobile.ts";
import { cn } from "./utils.ts";

type DropdownMenuContextValue = {
  mobile: boolean;
  closeMenu: () => void;
};

/**
 * Context exemption: the parts of ONE compound `DropdownMenu` share whether
 * they render as an anchored menu (desktop) or a bottom-sheet `Drawer`
 * (mobile), and how a leaf item closes the menu stack.
 */
const DropdownMenuContext = React.createContext<DropdownMenuContextValue>({
  mobile: false,
  closeMenu: () => {},
});

type DropdownMenuRadioContextValue = {
  value: unknown;
  onValueChange?: (value: any, eventDetails: any) => void;
};

/**
 * Context exemption: scopes a `DropdownMenuRadioGroup`'s selection state to
 * its descendant `DropdownMenuRadioItem`s when rendered in a mobile `Drawer`.
 */
const DropdownMenuRadioContext =
  React.createContext<DropdownMenuRadioContextValue | null>(null);

export type DropdownMenuMobileMode = "drawer" | "menu";

export type DropdownMenuProps = MenuPrimitive.Root.Props & {
  /**
   * How the menu renders on phones (below `md`, `useIsMobile()`):
   *
   * - `"drawer"` (default): renders a swipe-to-dismiss bottom sheet (`Drawer`)
   *   with touch-sized items and stacked nested drawers for `DropdownMenuSub`.
   * - `"menu"`: keeps the anchored `@base-ui/react/menu` popup on phones.
   *
   * @default "drawer"
   */
  mobile?: DropdownMenuMobileMode;
};

const DropdownMenu = (props: DropdownMenuProps) => {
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

  const closeMenu = React.useCallback(() => {
    handleOpenChange(false);
  }, [handleOpenChange]);

  const contextValue = React.useMemo<DropdownMenuContextValue>(
    () => ({ mobile: useDrawer, closeMenu }),
    [useDrawer, closeMenu],
  );

  if (useDrawer) {
    return (
      <DropdownMenuContext.Provider value={contextValue}>
        <Drawer
          open={open}
          onOpenChange={(next, details) => handleOpenChange(next, details)}
          modal={modal ?? true}
          showSwipeHandle
          swipeDirection="down"
        >
          {children}
        </Drawer>
      </DropdownMenuContext.Provider>
    );
  }

  return (
    <DropdownMenuContext.Provider value={contextValue}>
      <MenuPrimitive.Root
        data-slot="dropdown-menu"
        open={controlledOpen}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange}
        modal={modal}
        {...rest}
      >
        {children}
      </MenuPrimitive.Root>
    </DropdownMenuContext.Provider>
  );
};

export type DropdownMenuPortalProps = MenuPrimitive.Portal.Props;

const DropdownMenuPortal = (props: DropdownMenuPortalProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  if (ctx.mobile) {
    return <>{props.children}</>;
  }
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
};

export type DropdownMenuTriggerProps = MenuPrimitive.Trigger.Props;

const DropdownMenuTrigger = (props: DropdownMenuTriggerProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  if (ctx.mobile) {
    const {
      openOnHover: _openOnHover,
      delay: _delay,
      closeDelay: _closeDelay,
      ...drawerProps
    } = props;
    return (
      <DrawerTrigger
        data-slot="dropdown-menu-trigger"
        {...(drawerProps as DrawerTriggerProps)}
      />
    );
  }
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
};

export type DropdownMenuContentProps = MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "arrowPadding" | "side" | "sideOffset"
  > & {
    /**
     * Draw an arrow pointing at the trigger, the one `HoverCard` and `Popover`
     * draw. Never on a submenu, in a `Menubar`, or in the phone's bottom sheet.
     *
     * @default true
     */
    arrow?: boolean;
  };

/**
 * The menu's popup: centered under its trigger by default, moved along its
 * side when there is no room, with an arrow pointing at the trigger. A long
 * menu scrolls inside the popup, so the scroll never clips the arrow.
 *
 * `arrowPadding` is 6, not the 10 of `HoverCard` and `Popover`: with half the
 * arrow's 20 px it makes 16, half a 32 px icon trigger. Any more and Floating
 * UI moves a menu aligned to `start` or `end` off its trigger's edge, to keep
 * the arrow pointing at it.
 */
const DropdownMenuContent = (props: DropdownMenuContentProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const {
    arrow = true,
    align = "center",
    alignOffset = 0,
    arrowPadding = 6,
    side = "bottom",
    sideOffset = arrow ? 8 : 4,
    className,
    children,
    ...rest
  } = props;

  if (ctx.mobile) {
    const rawSlot = (rest as Record<string, unknown>)["data-slot"];
    const dataSlot =
      typeof rawSlot === "string" ? rawSlot : "dropdown-menu-content";
    const { "data-slot": _ignoredSlot, ...contentRest } = rest as Record<
      string,
      unknown
    >;
    return (
      <DrawerContent className="max-h-[85dvh] w-full!">
        <div
          role="menu"
          data-slot={dataSlot}
          className={cn(
            "flex flex-col gap-0.5 overflow-y-auto p-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
            typeof className === "string" ? className : undefined,
            "w-full! max-w-none!",
          )}
          {...(contentRest as React.ComponentProps<"div">)}
        >
          {children as React.ReactNode}
        </div>
      </DrawerContent>
    );
  }

  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        arrowPadding={arrowPadding}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            // `w-auto`, not `w-(--anchor-width)`: a menu is not a select, and
            // sizing it to a 32px icon trigger wrapped every label past
            // `min-w-32`. `max-w-(--available-width)` keeps `w-auto` from
            // running off the viewport. The popup does not scroll: its inner
            // list does, or it would clip the arrow drawn outside it. The list
            // takes the padding and the popup's `max-h` (`max-h-[inherit]`,
            // a caller's `max-h-80` included), so a caller sets neither
            // padding nor overflow on the popup.
            "bg-popover text-popover-foreground ring-foreground/10 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-start-2 data-[side=inline-start]:slide-in-from-end-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 z-50 max-h-(--available-height) w-auto max-w-(--available-width) min-w-32 origin-(--transform-origin) rounded-lg shadow-md ring-1 duration-100 outline-none",
            className,
          )}
          {...rest}
        >
          <div
            data-slot="dropdown-menu-scroll"
            className="max-h-[inherit] overflow-x-hidden overflow-y-auto rounded-[inherit] p-1"
          >
            {children}
          </div>
          {arrow && (
            <MenuPrimitive.Arrow
              data-slot="dropdown-menu-arrow"
              className={POPUP_ARROW_CLASS}
            >
              <PopupArrowSvg />
            </MenuPrimitive.Arrow>
          )}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
};

export type DropdownMenuGroupProps = MenuPrimitive.Group.Props;

const DropdownMenuGroup = (props: DropdownMenuGroupProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  if (ctx.mobile) {
    const { className, children, ...rest } = props;
    return (
      <div
        role="group"
        data-slot="dropdown-menu-group"
        className={cn(
          "flex flex-col gap-0.5",
          typeof className === "string" ? className : undefined,
        )}
        {...(rest as React.ComponentProps<"div">)}
      >
        {children as React.ReactNode}
      </div>
    );
  }
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
};

export type DropdownMenuLabelProps = MenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
};

const DropdownMenuLabel = (props: DropdownMenuLabelProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const { className, inset, children, ...rest } = props;
  if (ctx.mobile) {
    return (
      <div
        data-slot="dropdown-menu-label"
        data-inset={inset}
        className={cn(
          "text-muted-foreground px-3 py-2 text-xs font-medium data-inset:ps-9",
          typeof className === "string" ? className : undefined,
        )}
        {...(rest as React.ComponentProps<"div">)}
      >
        {children as React.ReactNode}
      </div>
    );
  }
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "text-muted-foreground px-1.5 py-1 text-xs font-medium data-inset:ps-7",
        className,
      )}
      {...rest}
    >
      {children}
    </MenuPrimitive.GroupLabel>
  );
};

export type DropdownMenuItemProps = MenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
};

const DropdownMenuItem = (props: DropdownMenuItemProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const {
    className,
    inset,
    variant = "default",
    closeOnClick,
    disabled,
    onClick,
    render,
    children,
    ...rest
  } = props;

  if (ctx.mobile) {
    const itemClassName = cn(
      "group/dropdown-menu-item hover:bg-hover-weak focus:bg-hover active:bg-hover focus:text-accent-foreground data-[variant=destructive]:text-danger-text data-[variant=destructive]:hover:bg-danger/10 data-[variant=destructive]:focus:bg-danger/10 data-[variant=destructive]:focus:text-danger-text dark:data-[variant=destructive]:focus:bg-danger/20 data-[variant=destructive]:*:[svg]:text-danger-text relative flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-start text-sm outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 data-inset:ps-9 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
      typeof className === "string" ? className : undefined,
    );

    const handleClick = (event: React.MouseEvent<HTMLElement>) => {
      if (disabled) {
        event.preventDefault();
        return;
      }
      onClick?.(event as never);
      if (!event.defaultPrevented && closeOnClick !== false) {
        ctx.closeMenu();
      }
    };

    const { nativeButton: _nativeButton, label: _label, ...domRest } = rest;

    if (React.isValidElement<Record<string, unknown>>(render)) {
      const elementOnClick = render.props.onClick as
        | ((event: React.MouseEvent<HTMLElement>) => void)
        | undefined;
      return React.cloneElement(render, {
        ...domRest,
        role: "menuitem",
        "data-slot": "dropdown-menu-item",
        "data-inset": inset,
        "data-variant": variant,
        "data-disabled": disabled ? "" : undefined,
        "aria-disabled": disabled || undefined,
        className: cn(itemClassName, render.props.className as string),
        onClick: (event: React.MouseEvent<HTMLElement>) => {
          elementOnClick?.(event);
          handleClick(event);
        },
        children: (children as React.ReactNode) ?? render.props.children,
      });
    }

    return (
      <button
        type="button"
        role="menuitem"
        data-slot="dropdown-menu-item"
        data-inset={inset}
        data-variant={variant}
        data-disabled={disabled ? "" : undefined}
        disabled={disabled}
        className={itemClassName}
        onClick={handleClick}
        {...(domRest as React.ComponentProps<"button">)}
      >
        {children as React.ReactNode}
      </button>
    );
  }

  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      closeOnClick={closeOnClick}
      disabled={disabled}
      onClick={onClick}
      render={render}
      className={cn(
        "group/dropdown-menu-item focus:bg-hover focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-[variant=destructive]:text-danger-text data-[variant=destructive]:focus:bg-danger/10 data-[variant=destructive]:focus:text-danger-text dark:data-[variant=destructive]:focus:bg-danger/20 data-[variant=destructive]:*:[svg]:text-danger-text relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-inset:ps-7 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...rest}
    >
      {children}
    </MenuPrimitive.Item>
  );
};

export type DropdownMenuSubProps = MenuPrimitive.SubmenuRoot.Props;

const DropdownMenuSub = (props: DropdownMenuSubProps) => {
  const parentCtx = React.useContext(DropdownMenuContext);
  const {
    open: controlledOpen,
    defaultOpen = false,
    onOpenChange,
    children,
    ...rest
  } = props;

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

  // Closing a leaf inside a submenu closes this nested drawer and bubbles up
  // to close the entire menu stack cleanly.
  const closeStack = React.useCallback(() => {
    handleOpenChange(false);
    parentCtx.closeMenu();
  }, [handleOpenChange, parentCtx]);

  const subCtx = React.useMemo<DropdownMenuContextValue>(
    () => ({ mobile: true, closeMenu: closeStack }),
    [closeStack],
  );

  if (parentCtx.mobile) {
    return (
      <DropdownMenuContext.Provider value={subCtx}>
        <Drawer
          open={open}
          onOpenChange={(next, details) => handleOpenChange(next, details)}
          showSwipeHandle
          swipeDirection="down"
        >
          {children}
        </Drawer>
      </DropdownMenuContext.Provider>
    );
  }

  return (
    <MenuPrimitive.SubmenuRoot
      data-slot="dropdown-menu-sub"
      open={controlledOpen}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      {...rest}
    >
      {children}
    </MenuPrimitive.SubmenuRoot>
  );
};

export type DropdownMenuSubTriggerProps = MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
};

const DropdownMenuSubTrigger = (props: DropdownMenuSubTriggerProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const { className, inset, children, ...rest } = props;

  if (ctx.mobile) {
    const {
      openOnHover: _openOnHover,
      delay: _delay,
      closeDelay: _closeDelay,
      label: _label,
      ...triggerRest
    } = rest;
    return (
      <DrawerTrigger
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        data-slot="dropdown-menu-sub-trigger"
        data-inset={inset}
        className={cn(
          "hover:bg-hover-weak focus:bg-hover active:bg-hover focus:text-accent-foreground flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-start text-sm outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 data-inset:ps-9 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          typeof className === "string" ? className : undefined,
        )}
        {...(triggerRest as DrawerTriggerProps)}
      >
        {children as React.ReactNode}
        <ChevronRightIcon className="text-muted-foreground ms-auto size-4 rtl:-scale-x-100" />
      </DrawerTrigger>
    );
  }

  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "focus:bg-hover focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-popup-open:bg-hover data-popup-open:text-accent-foreground data-open:bg-hover data-open:text-accent-foreground flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none data-inset:ps-7 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...rest}
    >
      {children}
      <ChevronRightIcon className="ms-auto rtl:-scale-x-100" />
    </MenuPrimitive.SubmenuTrigger>
  );
};

export type DropdownMenuSubContentProps = React.ComponentProps<
  typeof DropdownMenuContent
>;

const DropdownMenuSubContent = (props: DropdownMenuSubContentProps) => {
  const {
    align = "start",
    alignOffset = -3,
    side = "inline-end",
    sideOffset = 0,
    className,
    ...rest
  } = props;
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      arrow={false}
      className={cn(
        "bg-popover text-popover-foreground ring-foreground/10 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-start-2 data-[side=inline-start]:slide-in-from-end-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 w-auto min-w-[96px] rounded-lg shadow-lg ring-1 duration-100",
        className,
      )}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...rest}
    />
  );
};

export type DropdownMenuCheckboxItemProps = MenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
};

const DropdownMenuCheckboxItem = (props: DropdownMenuCheckboxItemProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const {
    className,
    children,
    checked,
    defaultChecked,
    onCheckedChange,
    closeOnClick,
    disabled,
    onClick,
    inset,
    ...rest
  } = props;
  const [uncontrolledChecked, setUncontrolledChecked] = React.useState(
    defaultChecked ?? false,
  );
  const resolvedChecked = checked !== undefined ? checked : uncontrolledChecked;

  if (ctx.mobile) {
    const { nativeButton: _nativeButton, label: _label, ...buttonRest } = rest;
    return (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={resolvedChecked}
        data-slot="dropdown-menu-checkbox-item"
        data-inset={inset}
        data-disabled={disabled ? "" : undefined}
        disabled={disabled}
        className={cn(
          "hover:bg-hover-weak focus:bg-hover active:bg-hover focus:text-accent-foreground relative flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg py-2.5 ps-3 pe-10 text-start text-sm outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 data-inset:ps-9 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          typeof className === "string" ? className : undefined,
        )}
        onClick={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          onClick?.(event as never);
          if (event.defaultPrevented) return;
          const next = !resolvedChecked;
          if (checked === undefined) {
            setUncontrolledChecked(next);
          }
          onCheckedChange?.(next, undefined as never);
          // Multi-toggle pickers pass `onCheckedChange` and stay open by
          // default; action-style checked entries (no `onCheckedChange`, e.g.
          // choosing a release) close unless `closeOnClick={false}`.
          const shouldClose =
            closeOnClick === true ||
            (closeOnClick !== false && !onCheckedChange);
          if (shouldClose) {
            ctx.closeMenu();
          }
        }}
        {...(buttonRest as React.ComponentProps<"button">)}
      >
        <span
          className="pointer-events-none absolute end-3 flex items-center justify-center"
          data-slot="dropdown-menu-checkbox-item-indicator"
        >
          {resolvedChecked && <CheckIcon className="size-4" />}
        </span>
        {children as React.ReactNode}
      </button>
    );
  }

  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "focus:bg-hover focus:text-accent-foreground focus:**:text-accent-foreground relative flex cursor-default items-center gap-1.5 rounded-md py-1 ps-1.5 pe-8 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-inset:ps-7 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={onCheckedChange}
      closeOnClick={closeOnClick}
      disabled={disabled}
      onClick={onClick}
      {...rest}
    >
      <span
        className="pointer-events-none absolute end-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
};

export type DropdownMenuRadioGroupProps = MenuPrimitive.RadioGroup.Props;

const DropdownMenuRadioGroup = (props: DropdownMenuRadioGroupProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const { value, defaultValue, onValueChange, className, children, ...rest } =
    props;
  const [uncontrolledValue, setUncontrolledValue] =
    React.useState(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;

  const handleValueChange = React.useCallback(
    (nextValue: any, eventDetails: any) => {
      if (value === undefined) {
        setUncontrolledValue(nextValue);
      }
      onValueChange?.(nextValue, eventDetails);
    },
    [value, onValueChange],
  );

  const radioCtx = React.useMemo<DropdownMenuRadioContextValue>(
    () => ({ value: currentValue, onValueChange: handleValueChange }),
    [currentValue, handleValueChange],
  );

  if (ctx.mobile) {
    return (
      <DropdownMenuRadioContext.Provider value={radioCtx}>
        <div
          role="group"
          data-slot="dropdown-menu-radio-group"
          className={cn(
            "flex flex-col gap-0.5",
            typeof className === "string" ? className : undefined,
          )}
          {...(rest as React.ComponentProps<"div">)}
        >
          {children as React.ReactNode}
        </div>
      </DropdownMenuRadioContext.Provider>
    );
  }

  return (
    <MenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      className={className}
      {...rest}
    >
      {children}
    </MenuPrimitive.RadioGroup>
  );
};

export type DropdownMenuRadioItemProps = MenuPrimitive.RadioItem.Props & {
  inset?: boolean;
};

const DropdownMenuRadioItem = (props: DropdownMenuRadioItemProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const radioCtx = React.useContext(DropdownMenuRadioContext);
  const {
    className,
    children,
    value,
    closeOnClick,
    disabled,
    onClick,
    inset,
    ...rest
  } = props;

  if (ctx.mobile) {
    const selected = radioCtx !== null && radioCtx.value === value;
    const { nativeButton: _nativeButton, label: _label, ...buttonRest } = rest;
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        data-slot="dropdown-menu-radio-item"
        data-inset={inset}
        data-disabled={disabled ? "" : undefined}
        disabled={disabled}
        className={cn(
          "hover:bg-hover-weak focus:bg-hover active:bg-hover focus:text-accent-foreground relative flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg py-2.5 ps-3 pe-10 text-start text-sm outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 data-inset:ps-9 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          selected && "bg-hover font-medium",
          typeof className === "string" ? className : undefined,
        )}
        onClick={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          onClick?.(event as never);
          if (event.defaultPrevented) return;
          radioCtx?.onValueChange?.(value, undefined);
          if (closeOnClick !== false) {
            ctx.closeMenu();
          }
        }}
        {...(buttonRest as React.ComponentProps<"button">)}
      >
        <span
          className="pointer-events-none absolute end-3 flex items-center justify-center"
          data-slot="dropdown-menu-radio-item-indicator"
        >
          {selected && <CheckIcon className="size-4" />}
        </span>
        {children as React.ReactNode}
      </button>
    );
  }

  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      value={value}
      closeOnClick={closeOnClick}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "focus:bg-hover focus:text-accent-foreground focus:**:text-accent-foreground relative flex cursor-default items-center gap-1.5 rounded-md py-1 ps-1.5 pe-8 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-inset:ps-7 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...rest}
    >
      <span
        className="pointer-events-none absolute end-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
};

export type DropdownMenuSeparatorProps = MenuPrimitive.Separator.Props;

const DropdownMenuSeparator = (props: DropdownMenuSeparatorProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  const { className, ...rest } = props;
  if (ctx.mobile) {
    return (
      <div
        role="separator"
        data-slot="dropdown-menu-separator"
        className={cn(
          "bg-border -mx-1.5 my-1 h-px",
          typeof className === "string" ? className : undefined,
        )}
        {...(rest as React.ComponentProps<"div">)}
      />
    );
  }
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("bg-border -mx-1 my-1 h-px", className)}
      {...rest}
    />
  );
};

export type DropdownMenuShortcutProps = React.ComponentProps<"span">;

const DropdownMenuShortcut = (props: DropdownMenuShortcutProps) => {
  const ctx = React.useContext(DropdownMenuContext);
  if (ctx.mobile) {
    return null;
  }
  const { className, ...rest } = props;
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground ms-auto text-xs tracking-widest",
        className,
      )}
      {...rest}
    />
  );
};

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
