import { Control } from "@alepha/ui/form";
import { Check, LoaderCircle, Tag, X } from "lucide-react";

export interface ProjectCreateStepNameProps {
  title: string;
  nameLabel: string;
  nameHelper: string;
  /**
   * Why the typed name is refused, drawn as the field's error.
   */
  nameError?: string;
  /**
   * Whether the typed name is free, drawn at the right end of the field.
   * Absent while the title is too short or malformed to be asked about.
   */
  nameStatus?: "checking" | "available" | "unavailable";
  input: any;
}

const ProjectCreateStepName = (props: ProjectCreateStepNameProps) => {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold tracking-tight">{props.title}</h1>
      <Control
        input={props.input}
        icon={Tag}
        label={props.nameLabel}
        description={props.nameHelper}
        error={props.nameError}
        trailing={
          props.nameStatus === "checking" ? (
            <LoaderCircle className="text-muted-foreground size-4 animate-spin" />
          ) : props.nameStatus === "available" ? (
            <Check className="text-success-text size-4" />
          ) : props.nameStatus === "unavailable" ? (
            <X className="text-danger-text size-4" />
          ) : undefined
        }
      />
    </div>
  );
};

export default ProjectCreateStepName;
