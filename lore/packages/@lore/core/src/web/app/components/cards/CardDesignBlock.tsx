import { Badge, Button, Spinner } from "@alepha/ui";
import { AlephaError } from "alepha";
import { FileSources, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Maximize2 } from "lucide-react";
import { useState } from "react";

import type { CardDesignBlock as DesignBlock } from "../../../../schemas/cards/cardDesignBlockSchema.ts";
import CardDesignDialog from "./CardDesignDialog.tsx";
import CardDesignFrame from "./CardDesignFrame.tsx";

export interface CardDesignBlockProps {
  block: DesignBlock;
}

/**
 * A mockup a bot drew (#Q5989): its page in a frame that runs nothing, under
 * a line of Lore's own saying what it is, so nothing in the page passes for
 * Lore's interface.
 */
const CardDesignBlock = (props: CardDesignBlockProps) => {
  const { tr } = useI18n();
  const files = useInject(FileSources);
  const [open, setOpen] = useState(false);
  const { title, height, file } = props.block;
  const page = useQuery(
    {
      key: ["card-design", file],
      handler: async ({ signal }) => {
        const response = await files.fetch(`/api/files/${file}`, { signal });
        if (!response.ok) {
          throw new AlephaError(`Failed to read a mockup (${response.status})`);
        }
        return await response.text();
      },
      onError: () => {},
    },
    [files, file],
  );

  return (
    <figure
      className="border-border flex min-w-0 flex-col overflow-hidden rounded-md border"
      data-testid="card-design"
    >
      <figcaption className="chrome flex items-center gap-2 border-b py-1 pr-1 pl-2">
        <Badge variant="outline">{tr("card.design.label")}</Badge>
        <span className="text-foreground min-w-0 flex-1 truncate text-xs">
          {title}
        </span>
        <Button
          size="icon-xs"
          variant="minimal"
          className="text-muted-foreground"
          aria-label={tr("card.design.open")}
          title={tr("card.design.open")}
          data-testid="card-design-open"
          disabled={page.data === undefined}
          onClick={() => setOpen(true)}
        >
          <Maximize2 />
        </Button>
      </figcaption>
      {page.data !== undefined ? (
        <CardDesignFrame title={title} html={page.data} style={{ height }} />
      ) : (
        <div
          className="text-muted-foreground flex items-center justify-center text-xs"
          style={{ height }}
        >
          {page.error ? tr("card.design.failed") : <Spinner />}
        </div>
      )}
      {page.data !== undefined && (
        <CardDesignDialog
          open={open}
          onOpenChange={setOpen}
          title={title}
          html={page.data}
        />
      )}
    </figure>
  );
};

export default CardDesignBlock;
