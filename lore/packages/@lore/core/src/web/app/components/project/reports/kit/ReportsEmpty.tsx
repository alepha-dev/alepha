export interface ReportsEmptyProps {
  text: string;
}

/**
 * A tile with nothing to draw in this period.
 */
const ReportsEmpty = (props: ReportsEmptyProps) => {
  return (
    <div className="text-muted-foreground flex flex-1 items-center justify-center px-3.5 text-center text-sm">
      {props.text}
    </div>
  );
};

export default ReportsEmpty;
