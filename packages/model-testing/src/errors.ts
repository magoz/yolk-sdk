import { Schema } from 'effect'

/**
 * The code and its model disagreed, the model broke its own invariant or a property, or two of a
 * step's outcomes look the same to the code but leave different states (`ambiguity`).
 */
export class ModelDivergence extends Schema.TaggedError<ModelDivergence>()('ModelDivergence', {
  message: Schema.String,
  kind: Schema.Literals([
    'response',
    'observation',
    'invariant',
    'property',
    'ambiguity',
    'linearizability'
  ])
}) {}

/** A generated check failed: the shrunk divergence, its fixture and its replay token. */
export class ModelCheckFailure extends Schema.TaggedError<ModelCheckFailure>()(
  'ModelCheckFailure',
  { message: Schema.String }
) {}

/** Runs left a command, response or state label the test requires untried. */
export class ModelCoverageError extends Schema.TaggedError<ModelCoverageError>()(
  'ModelCoverageError',
  { message: Schema.String }
) {}
