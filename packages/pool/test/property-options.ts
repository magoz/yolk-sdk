const requested = Number(process.env.PROPERTY_RUNS)

export const poolPropertyOptions = (minimum: number) => {
  const runs = Number.isInteger(requested) ? Math.max(minimum, requested) : minimum

  return { arbitrary: { runs }, timeout: Math.max(5_000, runs * 40) }
}
