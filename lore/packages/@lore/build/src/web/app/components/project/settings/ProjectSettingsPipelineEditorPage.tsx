import type { CiPipeline } from "../../../../../api/schemas/ciPipelineSchema.ts";
import { CiPipelineEditor } from "../code/ci/editor/CiPipelineEditor.tsx";

export interface ProjectSettingsPipelineEditorPageProps {
  projectId: number;
  /**
   * The pipeline to edit; none on the page that creates one.
   */
  pipeline?: CiPipeline;
}

/**
 * One editor per pipeline: creating one leads to the page that edits it, which
 * starts from what was saved.
 */
const ProjectSettingsPipelineEditorPage = (
  props: ProjectSettingsPipelineEditorPageProps,
) => <CiPipelineEditor key={props.pipeline?.id ?? "new"} {...props} />;

export default ProjectSettingsPipelineEditorPage;
