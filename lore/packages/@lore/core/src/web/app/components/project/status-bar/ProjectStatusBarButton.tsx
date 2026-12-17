import { cn } from "@alepha/ui";
import type { ButtonHTMLAttributes, Ref } from "react";

export interface ProjectStatusBarButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  open?: boolean;
  tone?: "default" | "primary" | "success" | "warning" | "danger";
  ref?: Ref<HTMLButtonElement>;
}

/**
 * Shared 26px segment trigger for every item in the desktop project status bar
 * (#Q5518). Sets `data-status-bar-item` so the bar auto-hides via `:has(...)`
 * whenever zero segments render.
 */
const ProjectStatusBarButton = (props: ProjectStatusBarButtonProps) => {
  const { open, tone = "default", className, children, ref, ...rest } = props;

  return (
    <button
      ref={ref}
      type="button"
      data-status-bar-item=""
      data-open={open ? "true" : undefined}
      className={cn(
        "inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 px-2.5 text-[11px] leading-none font-medium whitespace-nowrap tabular-nums transition-colors outline-none select-none",
        "hover:bg-hover-weak focus-visible:bg-hover data-[open=true]:bg-hover",
        tone === "default" && "text-muted-foreground hover:text-foreground",
        tone === "primary" && "text-primary",
        tone === "success" && "text-success-text",
        tone === "warning" && "text-warning-text",
        tone === "danger" && "text-danger-text",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
};

export default ProjectStatusBarButton;
