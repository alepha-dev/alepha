import type { SchemaControl } from "alepha/react/ui";

/**
 * What a number is stored in, as `$control.unit` names it.
 */
export type ControlUnit = NonNullable<SchemaControl["unit"]>;

/**
 * A unit's word and its key in the dictionary, written out whole: the
 * catalogue's spec reads the keys in the source.
 */
export interface ControlUnitWord {
  labelKey: string;
  text: string;
}

export interface ControlUnitStep {
  id: string;
  /**
   * How many of the stored unit it is worth.
   */
  factor: number;
  one: ControlUnitWord;
  many: ControlUnitWord;
}

/**
 * Durations, in milliseconds.
 */
const TIME: ControlUnitStep[] = [
  {
    id: "second",
    factor: 1000,
    one: { labelKey: "controlUnit.second", text: "second" },
    many: { labelKey: "controlUnit.second.many", text: "seconds" },
  },
  {
    id: "minute",
    factor: 60_000,
    one: { labelKey: "controlUnit.minute", text: "minute" },
    many: { labelKey: "controlUnit.minute.many", text: "minutes" },
  },
  {
    id: "hour",
    factor: 3_600_000,
    one: { labelKey: "controlUnit.hour", text: "hour" },
    many: { labelKey: "controlUnit.hour.many", text: "hours" },
  },
  {
    id: "day",
    factor: 86_400_000,
    one: { labelKey: "controlUnit.day", text: "day" },
    many: { labelKey: "controlUnit.day.many", text: "days" },
  },
];

const STEPS: Record<ControlUnit, ControlUnitStep[]> = {
  ms: [
    {
      id: "ms",
      factor: 1,
      one: { labelKey: "controlUnit.ms", text: "ms" },
      many: { labelKey: "controlUnit.ms.many", text: "ms" },
    },
    ...TIME,
  ],
  s: TIME.map((step) => ({ ...step, factor: step.factor / 1000 })),
  bytes: [
    {
      id: "byte",
      factor: 1,
      one: { labelKey: "controlUnit.byte", text: "byte" },
      many: { labelKey: "controlUnit.byte.many", text: "bytes" },
    },
    {
      id: "kb",
      factor: 1024,
      one: { labelKey: "controlUnit.kb", text: "KB" },
      many: { labelKey: "controlUnit.kb.many", text: "KB" },
    },
    {
      id: "mb",
      factor: 1024 ** 2,
      one: { labelKey: "controlUnit.mb", text: "MB" },
      many: { labelKey: "controlUnit.mb.many", text: "MB" },
    },
    {
      id: "gb",
      factor: 1024 ** 3,
      one: { labelKey: "controlUnit.gb", text: "GB" },
      many: { labelKey: "controlUnit.gb.many", text: "GB" },
    },
  ],
};

/**
 * What an empty or a zero field starts on: nothing says which unit is meant.
 */
const EMPTY_STEP: Record<ControlUnit, string> = {
  ms: "minute",
  s: "minute",
  bytes: "mb",
};

export const controlUnitSteps = (unit: ControlUnit): ControlUnitStep[] =>
  STEPS[unit];

/**
 * The largest unit the value is a whole number of: 90 minutes stays minutes,
 * 120 minutes reads as 2 hours.
 */
export const bestUnitStep = (
  unit: ControlUnit,
  value: unknown,
): ControlUnitStep => {
  const steps = STEPS[unit];
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) {
    return steps.find((step) => step.id === EMPTY_STEP[unit]) ?? steps[0];
  }
  return (
    steps.toReversed().find((step) => value % step.factor === 0) ?? steps[0]
  );
};

export type ControlUnitTranslate = (
  key: string,
  options?: { default?: string },
) => string;

/**
 * The unit's word for an amount: `1 day`, `30 days`.
 */
export const unitStepLabel = (
  step: ControlUnitStep,
  amount: unknown,
  tr: ControlUnitTranslate,
): string => {
  const word = amount === 1 ? step.one : step.many;
  return tr(word.labelKey, { default: word.text });
};

/**
 * A stored number, as a person says it: `67108864` bytes is `64 MB`.
 */
export const formatUnitValue = (
  unit: ControlUnit,
  value: number,
  tr: ControlUnitTranslate,
): string => {
  const step = bestUnitStep(unit, value);
  const amount = value / step.factor;
  return `${amount} ${unitStepLabel(step, amount, tr)}`;
};
