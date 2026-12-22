import { ClientOnly, useInject } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { lazy, type ReactNode, Suspense } from "react";

import type { CardBlock } from "../../../../schemas/cards/cardBlockSchema.ts";
import {
  CardFormat,
  type UnknownCardBlock,
} from "../../../../schemas/cards/CardFormat.ts";
import { CardText } from "../../../../schemas/cards/CardText.ts";
import { CardBlockViewRegistry } from "../../registries/CardBlockViewRegistry.ts";
import CardDesignBlock from "./CardDesignBlock.tsx";
import CardProgressBlock from "./CardProgressBlock.tsx";
import CardStatBlock from "./CardStatBlock.tsx";
import CardTableBlock from "./CardTableBlock.tsx";

export interface CardBlockViewProps {
  block: CardBlock | UnknownCardBlock;
  renderMarkdown: (markdown: string) => ReactNode;
  projectSlug?: string;
  /**
   * Whether a `{ tool }` source was checked by Lore, true unless said
   * otherwise: see `CardSourceLine`.
   */
  verified?: boolean;
}

/**
 * One block of a card (#E249). A view the app registered for its type on
 * `CardBlockViewRegistry` wins (a diff drawn by the job diff card); else the plain
 * view here. A block this version cannot draw reads as its text.
 */
const CardBlockView = (props: CardBlockViewProps) => {
  const { tr } = useI18n();
  const registry = useInject(CardBlockViewRegistry);
  const block = props.block;
  if (block.type === "unknown") {
    return (
      <p
        className="text-muted-foreground text-xs italic"
        data-testid="card-unknown"
      >
        {tr("card.unknown")}
      </p>
    );
  }
  const Registered = registry.get(block.type);
  if (Registered) {
    return <Registered {...props} block={block} />;
  }
  switch (block.type) {
    case "text":
      return (
        <div data-testid="card-text">{props.renderMarkdown(block.text)}</div>
      );
    case "stat":
      return <CardStatBlock block={block} verified={props.verified} />;
    case "table":
      return <CardTableBlock block={block} verified={props.verified} />;
    case "progress":
      return <CardProgressBlock block={block} />;
    case "chart":
      // recharts is browser-only (`.client`) and loaded with the first
      // chart: its room is kept meanwhile.
      return (
        <ClientOnly fallback={CardBlockView.chartRoom}>
          <Suspense fallback={CardBlockView.chartRoom}>
            <CardBlockView.Chart block={block} verified={props.verified} />
          </Suspense>
        </ClientOnly>
      );
    case "ref":
      return (
        <div data-testid="card-ref" data-kind={block.kind}>
          {block.kind === "job" ? (
            props.projectSlug ? (
              <Link
                href={`/${props.projectSlug}/jobs/${block.id}`}
                className="font-mono text-xs hover:underline"
              >
                {CardText.block(block)}
              </Link>
            ) : (
              <span className="font-mono text-xs">{CardText.block(block)}</span>
            )
          ) : (
            // `[[#Q12]]` through the answer's renderer: the item's title,
            // read live, and its hover card.
            props.renderMarkdown(
              `[[#${CardFormat.refLetter(block.kind)}${block.id}]]`,
            )
          )}
        </div>
      );
    case "design":
      return <CardDesignBlock block={block} />;
    case "diff":
    case "code":
      return (
        <div data-testid={`card-${block.type}`} className="overflow-x-auto">
          {props.renderMarkdown(CardText.block(block))}
        </div>
      );
    default:
      // An input block docks in the composer's tray (`CardInputTray`):
      // drawn here, it reads as its text.
      return (
        <div data-testid={`card-${block.type}`}>
          {props.renderMarkdown(CardText.block(block))}
        </div>
      );
  }
};

/**
 * The chart view, loaded with the first chart a page shows.
 */
CardBlockView.Chart = lazy(() => import("./CardChartBlock.client.tsx"));

/**
 * The room a chart keeps while it loads.
 */
CardBlockView.chartRoom = <div className="h-[240px]" aria-hidden="true" />;

export default CardBlockView;
