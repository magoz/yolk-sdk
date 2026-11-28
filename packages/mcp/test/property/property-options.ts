/**
 * A property's Vitest timeout for `runs` runs: 40 ms a run, at least Vitest's default 5 s. Runs
 * grow with `PROPERTY_RUNS` (500 in the publish workflow), so the timeout grows with them, or a
 * slow runner times a suite out at the publish floor: the whole-chat property ran about 4 ms a run
 * locally and 15 ms on the publish runner, 7.5 s at 500 (#483).
 */
const propertyTimeout = (runs: number) => Math.max(5_000, runs * 40)

/**
 * Property runs: the larger of `defaultRuns` and `PROPERTY_RUNS` when that is a positive integer.
 * `PROPERTY_RUNS` is a floor (the publish workflow sets 500), so a suite with a higher default
 * keeps it; stress a property with a large `PROPERTY_RUNS`. The options carry the timeout of the
 * runs they resolve (`propertyTimeout`).
 */
export const propertyOptionsWith = (defaultRuns: number) => {
  const parsed = Number(process.env.PROPERTY_RUNS)
  const runs = Number.isInteger(parsed) && parsed > 0 ? Math.max(defaultRuns, parsed) : defaultRuns

  return { arbitrary: { runs }, timeout: propertyTimeout(runs) }
}
