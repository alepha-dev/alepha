import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";
import { useFileSource } from "alepha/react";
import * as React from "react";

import { cn } from "./utils.ts";

export type AvatarProps = AvatarPrimitive.Root.Props & {
  size?: "default" | "sm" | "lg";
};

const Avatar = (props: AvatarProps) => {
  const { className, size = "default", ...rest } = props;
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      // The outline is the foreground at 10%, never a `mix-blend-mode`: a
      // blended outline darkened in light and lightened in dark just the
      // same, but a table of avatars (one per row, in a scrolling body under
      // a sticky header) broke Chrome's painting, the page going blank
      // around the avatars on hover.
      className={cn(
        "group/avatar after:border-foreground/10 relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border data-[size=lg]:size-10 data-[size=sm]:size-6",
        className,
      )}
      {...rest}
    />
  );
};

export type AvatarImageProps = AvatarPrimitive.Image.Props;

const AvatarImage = (props: AvatarImageProps) => {
  const { className, src, ...rest } = props;
  const source = useFileSource(src);
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      src={source}
      className={cn(
        "aspect-square size-full rounded-full object-cover",
        className,
      )}
      {...rest}
    />
  );
};

export type AvatarFallbackProps = AvatarPrimitive.Fallback.Props;

const AvatarFallback = (props: AvatarFallbackProps) => {
  const { className, ...rest } = props;
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "bg-muted text-muted-foreground flex size-full items-center justify-center rounded-full text-sm group-data-[size=sm]/avatar:text-xs",
        className,
      )}
      {...rest}
    />
  );
};

export type AvatarBadgeProps = React.ComponentProps<"span">;

const AvatarBadge = (props: AvatarBadgeProps) => {
  const { className, ...rest } = props;
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "bg-primary text-primary-foreground ring-background absolute end-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-blend-color ring-2 select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className,
      )}
      {...rest}
    />
  );
};

export type AvatarGroupProps = React.ComponentProps<"div">;

const AvatarGroup = (props: AvatarGroupProps) => {
  const { className, ...rest } = props;
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group *:data-[slot=avatar]:ring-background flex -space-x-2 *:data-[slot=avatar]:ring-2",
        className,
      )}
      {...rest}
    />
  );
};

export type AvatarGroupCountProps = React.ComponentProps<"div">;

const AvatarGroupCount = (props: AvatarGroupCountProps) => {
  const { className, ...rest } = props;
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "bg-muted text-muted-foreground ring-background relative flex size-8 shrink-0 items-center justify-center rounded-full text-sm ring-2 group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3",
        className,
      )}
      {...rest}
    />
  );
};

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
};
