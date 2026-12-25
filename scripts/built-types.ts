/**
 * The errors in a compiler's output that a host would blame on us: those in our own built
 * declarations or in the host module, and those that name no file (a missing type package), which
 * mean the host was not checked as intended. Errors inside a dependency's declarations are not.
 */
export const hostTypeErrors = (output: string, hostDirectory: string): ReadonlyArray<string> =>
  output
    .split('\n')
    .filter(
      line =>
        /^error TS\d+: /.test(line) ||
        (/: error TS\d+: /.test(line) &&
          (line.startsWith('packages/') || line.startsWith(`${hostDirectory}/`)))
    )
