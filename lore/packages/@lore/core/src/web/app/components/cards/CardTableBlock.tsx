import type { CardTableBlock as CardTableBlockData } from "../../../../schemas/cards/cardTableBlockSchema.ts";
import CardSourceLine from "./CardSourceLine.tsx";

export interface CardTableBlockProps {
  block: CardTableBlockData;
  /**
   * See `CardSourceLine`.
   */
  verified?: boolean;
}

/**
 * A small table (#E249), scrolling sideways on a narrow panel rather than
 * overflowing it.
 */
const CardTableBlock = (props: CardTableBlockProps) => {
  const block = props.block;
  return (
    <div data-testid="card-table">
      <div className="border-border overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-xs">
          <thead className="chrome">
            <tr>
              {block.columns.map((column, index) => (
                <th
                  // Columns may repeat a heading; their place is their key.
                  key={index}
                  scope="col"
                  className="border-border border-b px-2 py-1 text-left font-medium whitespace-nowrap"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                className="border-border border-b last:border-b-0"
              >
                {block.columns.map((_, index) => (
                  <td
                    key={index}
                    className={
                      typeof row[index] === "number"
                        ? "px-2 py-1 text-right tabular-nums"
                        : "px-2 py-1"
                    }
                  >
                    {row[index] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CardSourceLine source={block.source} verified={props.verified} />
    </div>
  );
};

export default CardTableBlock;
