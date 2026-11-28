/**
 * Property runs: the larger of `defaultRuns` and `PROPERTY_RUNS` when that is a positive integer.
 * `PROPERTY_RUNS` is a floor (the publish workflow sets 500), so a suite with a higher default keeps
 * it; stress a property with a large `PROPERTY_RUNS`.
 */
export const propertyOptionsWith = (defaultRuns: number) => {
  const parsed = Number(process.env.PROPERTY_RUNS)

  return {
    arbitrary: {
      runs: Number.isInteger(parsed) && parsed > 0 ? Math.max(defaultRuns, parsed) : defaultRuns
    }
  }
}
