import { useI18n } from "alepha/react/i18n";

export interface ReportsBuildEmptyProps {
  projectSlug: string;
}

/**
 * The Build tab before the first report: like Quality's, its figures come from
 * outside, so the commands that send one are all it can say (#Q6818).
 */
const ReportsBuildEmpty = (props: ReportsBuildEmptyProps) => {
  const { tr } = useI18n();

  return (
    <div className="flex flex-col items-start gap-4 py-10">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">
          {tr("reports.quality.empty.title")}
        </h3>
        <p className="text-muted-foreground max-w-prose text-sm">
          {tr("reports.build.empty.description")}
        </p>
      </div>
      <pre className="bg-muted text-muted-foreground w-full overflow-x-auto rounded-md p-3 text-xs">
        <code>{`alepha verify --report\nlore build push --project ${props.projectSlug}`}</code>
      </pre>
      <p className="text-muted-foreground text-xs">
        {tr("reports.quality.empty.credential")}
      </p>
    </div>
  );
};

export default ReportsBuildEmpty;
