import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Kbd,
} from "@alepha/ui";

const SHORTCUTS = [
  ["j / k", "Scroll down / up"],
  ["g g", "Go to top"],
  ["G", "Go to bottom"],
  ["/", "Open search"],
  ["f", "Toggle focus mode"],
  ["Esc", "Close dialogs"],
  ["?", "Show this help"],
] as const;

interface KeyboardShortcutsHelpProps {
  open: boolean;
  onClose: () => void;
}

/** The documentation's keyboard shortcuts, opened with `?`. */
const KeyboardShortcutsHelp = (props: KeyboardShortcutsHelpProps) => (
  <Dialog
    open={props.open}
    onOpenChange={(open) => {
      if (!open) props.onClose();
    }}
  >
    <DialogContent className="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogDescription className="sr-only">
          The keys the documentation answers to
        </DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        {SHORTCUTS.map(([key, description]) => (
          <div key={key} className="contents">
            <dt>
              <Kbd>{key}</Kbd>
            </dt>
            <dd className="text-muted-foreground m-0">{description}</dd>
          </div>
        ))}
      </dl>
    </DialogContent>
  </Dialog>
);

export default KeyboardShortcutsHelp;
