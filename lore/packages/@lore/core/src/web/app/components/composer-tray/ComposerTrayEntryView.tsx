import type {
  ComposerTrayContext,
  ComposerTrayEntry,
} from "../../registries/ComposerTrayRegistry.ts";

export interface ComposerTrayEntryViewProps {
  entry: ComposerTrayEntry;
  context: ComposerTrayContext;
}

/**
 * One registered kind of pending input in the tray (#Q5880): a component of
 * its own, so each entry's hook runs in its own component.
 */
const ComposerTrayEntryView = (props: ComposerTrayEntryViewProps) => {
  return <>{props.entry.useTray(props.context)}</>;
};

export default ComposerTrayEntryView;
