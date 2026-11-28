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

export const propertyOptions = { arbitrary: { runs: propertyRuns } }
