import { Button } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ListTree } from "lucide-react";

export interface CiEditorOutlineButtonProps {
  onClick: () => void;
}

/**
 * Back from an item to the outline, on a phone, where one hides the other.
 */
export const CiEditorOutlineButton = (props: CiEditorOutlineButtonProps) => {
  const { tr } = useI18n();
  return (
    <Button
      type="button"
      variant="minimal"
      size="icon-sm"
      className="md:hidden"
      aria-label={tr("code.ci.editor.outline")}
      title={tr("code.ci.editor.outline")}
      onClick={props.onClick}
    >
      <ListTree />
    </Button>
  );
};
