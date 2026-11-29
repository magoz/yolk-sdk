/**
 * Property runs: `PROPERTY_RUNS` is a floor, never a ceiling. A suite runs the larger of its default
 * (50) and `PROPERTY_RUNS` when that is a positive integer; the publish workflow sets 500.
 */
const defaultPropertyRuns = 50

const parsedPropertyRuns = Number(process.env.PROPERTY_RUNS)

export const propertyRuns =
  Number.isInteger(parsedPropertyRuns) && parsedPropertyRuns > 0
    ? Math.max(defaultPropertyRuns, parsedPropertyRuns)
    : defaultPropertyRuns

/**
 * A property's Vitest timeout for `runs` runs: 40 ms a run, at least Vitest's default 5 s. Runs
 * grow with `PROPERTY_RUNS` (500 in the publish workflow), so the timeout grows with them, or a
 * slow runner times a suite out at the publish floor: the whole-chat property ran about 4 ms a run
 * locally and 15 ms on the publish runner, 7.5 s at 500 (#483). Pass it with the suite's own runs
 * when a suite resolves runs of its own (a model-based suite's floor).
 */
export const propertyTimeout = (runs: number) => Math.max(5_000, runs * 40)

export const propertyOptions = {
  arbitrary: { runs: propertyRuns },
  timeout: propertyTimeout(propertyRuns)
}
