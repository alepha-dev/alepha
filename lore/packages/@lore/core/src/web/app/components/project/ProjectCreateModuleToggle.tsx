import type { ComponentType } from "react";

export interface ProjectCreateModuleToggleProps {
  icon: ComponentType<{ className?: string }>;
  label: string;
  helper: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  /**
   * A chip beside the label, for an option that exists but is not shipped.
   */
  badge?: string;
}

const ProjectCreateModuleToggle = (props: ProjectCreateModuleToggleProps) => {
  const Icon = props.icon;
  return (
    <button
      type="button"
      onClick={props.onChange}
      aria-pressed={props.checked}
      disabled={props.disabled}
      className={`flex items-start gap-3 rounded-lg border p-4 text-left transition-all ${
        props.disabled
          ? "border-border opacity-60"
          : props.checked
            ? "border-primary bg-primary/5 ring-primary/30 ring-1"
            : "border-border hover:border-border-hover hover:bg-hover"
      }`}
    >
      <div
        className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md ${
          props.checked
            ? "bg-primary/10 text-primary"
            : "bg-muted text-muted-foreground"
        }`}
      >
        <Icon className="size-4" />
      </div>
      <div className="flex flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-semibold">
          {props.label}
          {props.badge ? (
            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[10px] font-medium uppercase">
              {props.badge}
            </span>
          ) : null}
        </span>
        <span className="text-muted-foreground text-xs">{props.helper}</span>
      </div>
      <div
        aria-hidden="true"
        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors ${
          props.checked ? "bg-primary" : "bg-muted"
        }`}
      >
        <span
          className={`bg-background block size-4 rounded-full transition-transform ${
            props.checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </div>
    </button>
  );
};

export default ProjectCreateModuleToggle;
