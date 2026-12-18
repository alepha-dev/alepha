export interface BackupPanelFactProps {
  label: string;
  value?: string;
}

const BackupPanelFact = (props: BackupPanelFactProps) => (
  <div className="flex flex-col gap-0.5">
    <dt className="text-muted-foreground text-xs">{props.label}</dt>
    <dd
      className={
        props.value ? "font-medium tabular-nums" : "text-muted-foreground"
      }
    >
      {props.value ?? "-"}
    </dd>
  </div>
);

export default BackupPanelFact;
