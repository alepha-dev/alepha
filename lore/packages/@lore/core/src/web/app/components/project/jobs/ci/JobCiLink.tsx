import { cn } from "@alepha/ui";
import { ArrowUpRight } from "lucide-react";

export interface JobCiLinkProps {
  href: string;
  label: string;
  className?: string;
}

/**
 * Leads to a run, or a job's log, on a CI that is not Lore's.
 */
const JobCiLink = (props: JobCiLinkProps) => (
  <a
    data-testid="job-ci-link"
    href={props.href}
    target="_blank"
    rel="noreferrer"
    className={cn(
      "text-link inline-flex shrink-0 items-center gap-0.5 rounded text-[11px] underline-offset-2 hover:underline",
      props.className,
    )}
  >
    {props.label}
    <ArrowUpRight aria-hidden="true" className="size-3" />
  </a>
);

export default JobCiLink;
