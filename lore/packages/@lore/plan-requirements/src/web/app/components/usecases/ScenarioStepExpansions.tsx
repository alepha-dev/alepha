import ScenarioRefExpansion from "./ScenarioRefExpansion.tsx";
import {
  citedUseCases,
  MAX_SCENARIO_REF_DEPTH,
  useScenarioRefs,
} from "./scenarioRefs.ts";

export interface ScenarioStepExpansionsProps {
  text: string;
  stepPrefix: string;
  /**
   * Unique branch path prefix (e.g. `"4"`, `"4>U4.1"`) used to key open
   * slots independently across sibling cited use cases.
   */
  slotPrefix: string;
  depth: number;
  ancestors: ReadonlySet<number>;
}

/**
 * Renders the currently open `ScenarioRefExpansion` panels beneath one step
 * (#Q5270), skipping cycles and stopping past `MAX_SCENARIO_REF_DEPTH`.
 */
const ScenarioStepExpansions = (props: ScenarioStepExpansionsProps) => {
  const refs = useScenarioRefs();
  if (!refs || props.depth > MAX_SCENARIO_REF_DEPTH) return null;

  const openNumbers = citedUseCases(props.text).filter(
    (num) =>
      !props.ancestors.has(num) &&
      refs.isOpen(`${props.slotPrefix}:${num}`, props.depth),
  );

  if (openNumbers.length === 0) return null;

  return (
    <>
      {openNumbers.map((num) => (
        <ScenarioRefExpansion
          key={num}
          number={num}
          stepPrefix={props.stepPrefix}
          slotPrefix={`${props.slotPrefix}>U${num}`}
          depth={props.depth}
          ancestors={props.ancestors}
        />
      ))}
    </>
  );
};

export default ScenarioStepExpansions;
