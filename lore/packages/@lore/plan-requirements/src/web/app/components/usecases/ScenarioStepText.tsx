import ScenarioRefChip from "./ScenarioRefChip.tsx";
import { parseScenarioStepTokens } from "./scenarioRefs.ts";

export interface ScenarioStepTextProps {
  text: string;
  /**
   * Unique branch path prefix (e.g. `"3"`, `"4>U4.1"`) used to key chips in
   * this step without collisions across sibling expansions.
   */
  slotPrefix?: string;
  depth?: number;
  ancestors?: ReadonlySet<number>;
  /**
   * True in Steps view so chips unfold in place; false in Lanes and
   * alternatives so chips render as plain links.
   */
  interactive?: boolean;
}

/**
 * Renders a scenario step or alternative sentence, turning `[[#U<n>]]` tokens
 * into inline `ScenarioRefChip`s bound to adjacent punctuation so a chip
 * stays inside its sentence instead of stranding brackets on their own line
 * (#Q5270).
 */
const ScenarioStepText = (props: ScenarioStepTextProps) => {
  const tokens = parseScenarioStepTokens(props.text);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === "text") {
          return <span key={index}>{token.text}</span>;
        }
        const slotKey = props.slotPrefix
          ? `${props.slotPrefix}:${token.number}`
          : undefined;
        if (token.leading || token.trailing) {
          return (
            <span key={index} className="whitespace-nowrap">
              {token.leading}
              <ScenarioRefChip
                number={token.number}
                slotKey={slotKey}
                depth={props.depth}
                ancestors={props.ancestors}
                interactive={props.interactive}
              />
              {token.trailing}
            </span>
          );
        }
        return (
          <ScenarioRefChip
            key={index}
            number={token.number}
            slotKey={slotKey}
            depth={props.depth}
            ancestors={props.ancestors}
            interactive={props.interactive}
          />
        );
      })}
    </>
  );
};

export default ScenarioStepText;
