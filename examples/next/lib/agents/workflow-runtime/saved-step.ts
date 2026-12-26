import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { AgentWorkflowStepError } from './workflow-error'

const StepNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * The model step's number in the loop state a step was handed. The platform saves that input as it
 * is and can deliver it to newer code, so its type is a claim: one without a number fails the step,
 * never counts as step 0.
 */
export const decodeSavedStep = (step: unknown) =>
  Schema.decodeUnknownEffect(StepNumber)(step).pipe(
    Effect.mapError(
      () =>
        new AgentWorkflowStepError({
          message:
            'The saved workflow state has no valid `step`. An older version may have saved it. Start the run again.'
        })
    )
  )
