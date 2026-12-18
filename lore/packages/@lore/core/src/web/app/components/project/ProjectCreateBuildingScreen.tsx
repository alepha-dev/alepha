import { Hammer } from "lucide-react";

export interface ProjectCreateBuildingScreenProps {
  message: string;
}

const ProjectCreateBuildingScreen = (
  props: ProjectCreateBuildingScreenProps,
) => {
  return (
    <div className="flex flex-col items-center gap-6">
      <div
        className="text-primary"
        style={{
          animation: "1s ease-in-out infinite hammerSwing",
          transformOrigin: "50% 80%",
        }}
      >
        <Hammer className="size-16" />
      </div>
      <p className="text-muted-foreground text-base font-medium tracking-wide">
        {props.message}
      </p>
    </div>
  );
};

export default ProjectCreateBuildingScreen;
