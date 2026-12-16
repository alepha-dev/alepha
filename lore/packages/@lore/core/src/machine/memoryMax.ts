/**
 * What Bay's `runners:memoryMax` takes, checked by Lore before it stores a
 * value Bay would refuse: `off`, a share of the host's memory from `1%` to
 * `100%`, or a size of 64 MB or more (`16G`, `512M`, a number of bytes).
 * Bay's own rule is `MEMORY_MAX_PATTERN` and `MEMORY_MAX_FLOOR` in its
 * config schema; the two must agree.
 */
const PATTERN =
  /^(?:off|(?:100(?:\.0+)?|[1-9]\d?(?:\.\d+)?)%|\d+(?:\.\d+)?\s*[KMGT]?)$/i;

const FLOOR = 64 * 1024 * 1024;

export const isMemoryMax = (value: string): boolean => {
  if (!PATTERN.test(value)) return false;
  const size = /^(\d+(?:\.\d+)?)\s*([KMGT]?)$/i.exec(value.trim());
  if (!size) return true;
  const power = size[2] ? "KMGT".indexOf(size[2].toUpperCase()) + 1 : 0;
  return Number(size[1]) * 1024 ** power >= FLOOR;
};
