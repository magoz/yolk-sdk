import { describe, expect, it } from '@effect/vitest'
import { ProviderErrorInfo } from '@yolk-sdk/agent/protocol'
import {
  classifyProviderFailure,
  echoedParamValues,
  providerErrorInfo,
  providerFailureKind,
  providerFailureRetryable,
  retryAfterMsFromHeaders
} from '../../src/providers/provider-error.ts'

describe('providerErrorInfo omission', () => {
  it('omits absent status, providerCode, and retryAfterMs', () => {
    const info = providerErrorInfo({ provider: 'openai', kind: 'unknown' })

    expect(info).toBeInstanceOf(ProviderErrorInfo)
    expect(Object.keys(info)).toEqual(['provider', 'kind'])
    expect(JSON.stringify(info)).toBe('{"provider":"openai","kind":"unknown"}')
    expect(Object.hasOwn(info, 'retryAfterMs')).toBe(false)
  })

  it('keeps present and zero optional fields in constructor order', () => {
    const present = providerErrorInfo({
      provider: 'openai',
      kind: 'rate_limit',
      status: 429,
      providerCode: 'rate_limit_exceeded',
      retryAfterMs: 250
    })

    expect(Object.keys(present)).toEqual([
      'provider',
      'kind',
      'status',
      'providerCode',
      'retryAfterMs'
    ])
    expect(JSON.stringify(present)).toBe(
      '{"provider":"openai","kind":"rate_limit","status":429,"providerCode":"rate_limit_exceeded","retryAfterMs":250}'
    )

    const zero = providerErrorInfo({
      provider: 'openai',
      kind: 'rate_limit',
      status: 0,
      retryAfterMs: 0
    })

    expect(Object.keys(zero)).toEqual(['provider', 'kind', 'status', 'retryAfterMs'])
    expect(JSON.stringify(zero)).toBe(
      '{"provider":"openai","kind":"rate_limit","status":0,"retryAfterMs":0}'
    )
  })
})

describe('classifyProviderFailure omission', () => {
  it('omits retryAfterMs when headers are absent', () => {
    const info = classifyProviderFailure({ provider: 'openai', status: 500 })

    expect(Object.keys(info)).toEqual(['provider', 'kind', 'status'])
    expect(JSON.stringify(info)).toBe('{"provider":"openai","kind":"server_error","status":500}')
    expect(Object.hasOwn(info, 'retryAfterMs')).toBe(false)
  })

  it('reads defined headers even when delay is undefined and omits the outer retryAfterMs key', () => {
    const reads: Array<string> = []

    const headers = {
      get 'content-type'() {
        reads.push('content-type')

        return 'text/plain'
      }
    }

    const info = classifyProviderFailure({
      provider: 'openai',
      status: 429,
      headers
    })

    expect(reads).toEqual(['content-type', 'content-type'])
    expect(Object.keys(info)).toEqual(['provider', 'kind', 'status'])
    expect(JSON.stringify(info)).toBe('{"provider":"openai","kind":"rate_limit","status":429}')
    expect(Object.hasOwn(info, 'retryAfterMs')).toBe(false)
  })

  it('assigns retryAfterMs from defined headers when a delay is present', () => {
    const reads: Array<string> = []

    const headers = {
      get 'retry-after-ms'() {
        reads.push('retry-after-ms')

        return '1500'
      }
    }

    const info = classifyProviderFailure({
      provider: 'openai',
      status: 429,
      headers
    })

    expect(reads).toEqual(['retry-after-ms'])
    expect(Object.keys(info)).toEqual(['provider', 'kind', 'status', 'retryAfterMs'])
    expect(JSON.stringify(info)).toBe(
      '{"provider":"openai","kind":"rate_limit","status":429,"retryAfterMs":1500}'
    )
  })

  it('keeps the headers-present path when retry-after cannot be parsed', () => {
    const reads: Array<string> = []

    const headers = {
      get 'retry-after'() {
        reads.push('retry-after')

        return 'nope'
      }
    }

    const info = classifyProviderFailure({
      provider: 'openai',
      status: 500,
      headers
    })

    expect(reads).toEqual(['retry-after', 'retry-after'])
    expect(Object.keys(info)).toEqual(['provider', 'kind', 'status'])
    expect(JSON.stringify(info)).toBe('{"provider":"openai","kind":"server_error","status":500}')
    expect(Object.hasOwn(info, 'retryAfterMs')).toBe(false)
  })

  it('never copies echoed values into the failure info', () => {
    const info = classifyProviderFailure({
      provider: 'openai',
      status: 404,
      providerCode: 'model_not_found',
      echoedValues: ['acme/overloaded']
    })

    expect(JSON.stringify(info)).toBe(
      '{"provider":"openai","kind":"unknown","status":404,"providerCode":"model_not_found"}'
    )
  })
})

type KindInput = Omit<Parameters<typeof providerFailureKind>[0], 'provider'>

const kindOf = (input: KindInput) => providerFailureKind({ provider: 'openai', ...input })

describe('providerFailureKind precedence', () => {
  it('takes a code that names a kind before the status and the text', () => {
    expect(kindOf({ status: 400, providerCode: 'context_length_exceeded' })).toBe(
      'context_overflow'
    )
    expect(kindOf({ status: 529, providerCode: 'overloaded_error', body: 'rate limit' })).toBe(
      'overloaded'
    )
    expect(kindOf({ providerCode: 'rate_limit_exceeded' })).toBe('rate_limit')
  })

  it('never lets text make a status that is not retryable retryable', () => {
    for (const status of [400, 401, 404, 413, 422]) {
      for (const body of ['overloaded', 'rate_limit', 'Too many requests', 'service unavailable']) {
        expect(providerFailureRetryable(kindOf({ status, body })), `${status} ${body}`).toBe(false)
      }
    }

    expect(kindOf({ status: 404, providerCode: 'model_not_found', body: 'overloaded' })).toBe(
      'unknown'
    )
    expect(kindOf({ status: 401, body: 'rate limit' })).toBe('auth')
    expect(kindOf({ status: 413, body: 'overloaded' })).toBe('context_overflow')
    expect(classifyProviderFailure({ provider: 'openai', status: 413 }).limit).toBe(
      'payload_too_large'
    )
    expect(
      classifyProviderFailure({ provider: 'openai', status: 400, body: 'too many images' }).limit
    ).toBe('media_limit')
  })

  it('separates media limits from text and payload limits', () => {
    const limitOf = (status: number, body: string) =>
      classifyProviderFailure({ provider: 'test', status, body }).limit

    for (const body of [
      'image too large',
      'too many audio files',
      'At least one of the image dimensions exceed max allowed size: 8000 pixels',
      'messages.0.content.1.image.source.base64: image exceeds 5 MB maximum',
      'image size 5.2 MB exceeds maximum',
      'Image size must be less than 5 MB',
      'Image size must be <= 5 MB',
      'image file size must be < 5 MB',
      'Image size must be ≤ 5 MB',
      'image dimensions must be at most 8000 pixels',
      'A maximum of 100 PDF pages may be provided.',
      '{"error":{"details":"900 tokens","message":"Image size must be less than 5 MB"}}',
      '{"error":{"message":"Image size must be less than 5 MB","details":"900 tokens"}}',
      'The "image" is too large',
      '{"max_tokens":4096,"error":"image exceeds 5 MB maximum"',
      `{"error":"image exceeds 5 MB maximum","max_tokens":4096,"pad":"${'x'.repeat(70_000)}"}`,
      'The image\nis too large',
      'Input is 900 tokens. The image is too large.'
    ])
      expect([limitOf(400, body), limitOf(413, body)], body).toEqual(['media_limit', 'media_limit'])

    expect(
      classifyProviderFailure({
        provider: 'test',
        status: 413,
        providerCode: 'image_too_large',
        body: 'rejected'
      }).limit
    ).toBe('media_limit')
    expect(
      classifyProviderFailure({
        provider: 'test',
        status: 413,
        message: '900 tokens',
        body: 'image too large'
      }).limit
    ).toBe('media_limit')
    expect(limitOf(413, 'request too large')).toBe('payload_too_large')
    expect(limitOf(400, 'invalid image dimensions')).toBeUndefined()

    for (const body of [
      'image url must be a string',
      'image url must be under an approved domain',
      'image url must be shorter than 2048 characters',
      'for image input, temperature must be at most 1'
    ])
      expect([limitOf(400, body), kindOf({ status: 400, body })], body).toEqual([
        undefined,
        'unknown'
      ])
    expect(kindOf({ status: 400, body: 'invalid image dimensions' })).toBe('unknown')

    // Counts image tokens, but shrinking the text helps.
    const tokens = 'input is too long: image and text tokens exceed the context window'
    expect(kindOf({ status: 400, body: tokens })).toBe('context_overflow')
    expect(limitOf(400, tokens)).toBeUndefined()

    for (const body of [
      'context length for image and text must be at most 8192 tokens',
      'prompt is too long: images and text must be less than 200000 tokens',
      'images and text exceed 200000 tokens',
      'image length must be less than 1000 tokens',
      'Image length must be under the token limit (8192)',
      '210000 tokens of text and images exceed the context window',
      'too many media tokens',
      'too many images: 12000 tokens',
      'Images and text exceed the "token" limit',
      'prompt is too long: images and text exceed max_input_tokens (8192)',
      'images and text exceed maxInputTokens (8192)',
      'This request has 210000 tokens. The text and images exceed the context window.'
    ])
      expect([kindOf({ status: 400, body }), limitOf(400, body), limitOf(413, body)], body).toEqual(
        ['context_overflow', undefined, 'payload_too_large']
      )
  })

  it('ignores empty retry headers', () => {
    const headers = { 'retry-after-ms': ' ', 'retry-after': '' }
    expect(retryAfterMsFromHeaders(headers)).toBeUndefined()
    expect(retryAfterMsFromHeaders({ ...headers, 'retry-after': '2' })).toBe(2_000)
  })

  it('lets text name a non-retryable kind, or a retryable one for a retryable status', () => {
    expect(
      kindOf({
        status: 400,
        providerCode: 'invalid_request_error',
        message: 'prompt is too long'
      })
    ).toBe('context_overflow')
    expect(kindOf({ status: 503, body: 'Service Unavailable' })).toBe('overloaded')
    expect(kindOf({ status: 500, message: 'rate limit reached' })).toBe('rate_limit')
    expect(kindOf({ status: 500, message: 'context length exceeded' })).toBe('context_overflow')
    expect(kindOf({ status: 429, message: 'too many tokens' })).toBe('rate_limit')
    expect(kindOf({ status: 400, message: 'Input tokens exceed the model context limit' })).toBe(
      'context_overflow'
    )
  })

  it('falls back to the text when there is no status (stream error events)', () => {
    expect(kindOf({ message: 'backend overloaded' })).toBe('overloaded')
    expect(kindOf({ providerCode: 'server_error', message: 'The server is overloaded' })).toBe(
      'overloaded'
    )
    expect(kindOf({ providerCode: 'server_error', message: 'An error occurred' })).toBe('unknown')
    expect(kindOf({ providerCode: 'max_output_tokens', fallbackKind: 'invalid_response' })).toBe(
      'invalid_response'
    )
  })

  it('removes echoed request values from the text before scanning it', () => {
    const model = 'acme/Overloaded-rate_limit-context_length'
    const message = `model ${model} failed`

    expect(kindOf({ message })).toBe('rate_limit')
    expect(kindOf({ message, echoedValues: [model] })).toBe('unknown')
    expect(
      kindOf({
        status: 503,
        body: JSON.stringify({ error: { message: `Model '${model}'`, param: { modelId: model } } }),
        echoedValues: [model]
      })
    ).toBe('server_error')
    expect(kindOf({ message: 'overloaded', echoedValues: ['', '  '] })).toBe('overloaded')
  })

  it('removes echoed values from the decoded JSON body, whatever its escapes', () => {
    const model = 'acme/context_length-preview'

    for (const body of [
      '{"error":{"message":"Model acme\\/context_length-preview unavailable"}}',
      '{"error":{"message":"Model acme\\u002fcontext_length-preview unavailable"}}'
    ]) {
      expect(kindOf({ status: 503, body, echoedValues: [model] }), body).toBe('server_error')
    }
  })

  it('reads the decoded strings of a JSON body and the text of any other body', () => {
    expect(kindOf({ status: 503, body: '{"error":{"message":"Service\\u0020Unavailable"}}' })).toBe(
      'overloaded'
    )
    expect(kindOf({ status: 503, body: 'Service Unavailable' })).toBe('overloaded')
    expect(kindOf({ status: 503, body: '{"error":{"param":{"modelId":"overloaded"}}}' })).toBe(
      'server_error'
    )
  })

  it('keeps a string param and ignores echoed values shorter than three characters', () => {
    const body = JSON.stringify({
      error: { message: 'input is too long', type: 'invalid_request_error', param: 'input' }
    })

    expect(
      kindOf({
        status: 400,
        body,
        providerCode: 'invalid_request_error',
        echoedValues: echoedParamValues('input')
      })
    ).toBe('context_overflow')
    expect(kindOf({ status: 400, message: 'input is too long', echoedValues: ['n', 'in'] })).toBe(
      'context_overflow'
    )
  })

  it('classifies a further structured code when the provider code names no kind', () => {
    expect(
      kindOf({ status: 400, providerCode: 'specific_error_code', kindCodes: ['overloaded_error'] })
    ).toBe('overloaded')
    expect(kindOf({ providerCode: 'specific_error_code', kindCodes: ['rate_limit_error'] })).toBe(
      'rate_limit'
    )
    expect(
      kindOf({ status: 529, providerCode: 'rate_limit_error', kindCodes: ['overloaded_error'] })
    ).toBe('rate_limit')
  })

  it('classifies a body nested 10,000 levels deep by its status without throwing', () => {
    const arrays = `${'['.repeat(10_000)}${']'.repeat(10_000)}`
    const objects = `${'{"a":'.repeat(10_000)}null${'}'.repeat(10_000)}`

    for (const body of [arrays, objects]) {
      expect(kindOf({ status: 503, body })).toBe('server_error')
      expect(kindOf({ status: 404, body })).toBe('unknown')
    }
  })

  it('scans the raw head of a deep body, so its text still refines a retryable status', () => {
    const body = `${'['.repeat(100)}"Service Unavailable"${']'.repeat(100)}`

    expect(kindOf({ status: 503, body })).toBe('overloaded')
    expect(kindOf({ status: 404, body })).toBe('unknown')
  })

  it('scans only the first 64 KiB of a 1 MB body', () => {
    const tail = `${'x'.repeat(1024 * 1024)} prompt is too long`
    const head = `prompt is too long ${'x'.repeat(1024 * 1024)}`

    expect(kindOf({ status: 503, body: tail })).toBe('server_error')
    expect(kindOf({ status: 503, body: head })).toBe('context_overflow')
    expect(
      kindOf({ status: 503, body: JSON.stringify({ error: { message: 'x'.repeat(1024 * 1024) } }) })
    ).toBe('server_error')
  })

  it('treats a 408 request timeout as a retryable network failure', () => {
    expect(kindOf({ status: 408 })).toBe('network')
    expect(providerFailureRetryable(kindOf({ status: 408 }))).toBe(true)
    expect(kindOf({ status: 409 })).toBe('unknown')
    expect(kindOf({ status: 425 })).toBe('unknown')
  })
})

describe('echoedParamValues', () => {
  it('reads the string fields of a param object, never a parameter name', () => {
    expect(echoedParamValues('model')).toEqual([])
    expect(echoedParamValues('input')).toEqual([])
    expect(echoedParamValues({ modelId: 'acme/model', retries: 2, nested: { id: 'x' } })).toEqual([
      'acme/model'
    ])
    expect(echoedParamValues(['model'])).toEqual([])
    expect(echoedParamValues(null)).toEqual([])
    expect(echoedParamValues(undefined)).toEqual([])
  })
})
