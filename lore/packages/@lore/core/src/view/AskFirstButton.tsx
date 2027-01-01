import { Button } from "@alepha/ui/view";
import { type ReactNode, useState } from "react";

export interface AskFirstButtonProps {
  label: string;
  icon?: ReactNode;
  question: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => Promise<void>;
}

/**
 * A button that asks before it acts, in its own place: a sandboxed frame has
 * no `confirm()`.
 */
export const AskFirstButton = (props: AskFirstButtonProps) => {
  const [asking, setAsking] = useState(false);
  const [acting, setActing] = useState(false);

  const confirm = async () => {
    setActing(true);
    try {
      await props.onConfirm();
    } finally {
      setActing(false);
      setAsking(false);
    }
  };

  if (!asking) {
    return (
      <Button size="sm" variant="outlined" onClick={() => setAsking(true)}>
        {props.icon}
        {props.label}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm">{props.question}</span>
      <Button size="sm" intent="danger" loading={acting} onClick={confirm}>
        {props.confirmLabel}
      </Button>
      <Button
        size="sm"
        variant="minimal"
        disabled={acting}
        onClick={() => setAsking(false)}
      >
        {props.cancelLabel}
      </Button>
    </span>
  );
};
