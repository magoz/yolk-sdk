import {
  Deferred,
  Duration,
  Effect,
  Layer,
  Predicate,
  Queue,
  Stream,
  type Cause,
  type Scope
} from 'effect'
import {
  VoiceErrorEvent,
  VoiceSessionClosed,
  VoiceSessionError,
  VoiceSessionOpening,
  type VoiceEvent
} from '../protocol.ts'
import { VoiceTransport, type VoiceTransportApi } from '../transport.ts'

// Minimal structural WebRTC types. Real DOM objects satisfy these shapes, and
// tests can provide plain fakes without jsdom WebRTC support.

export type WebRtcTrackLike = {
  stop(): void
}

export type WebRtcMediaStreamLike = {
  getAudioTracks(): Array<WebRtcTrackLike>
  getTracks(): Array<WebRtcTrackLike>
}

export type WebRtcMessageEventLike = {
  readonly data: unknown
}

export type WebRtcTrackEventLike = {
  readonly streams: ReadonlyArray<WebRtcMediaStreamLike>
}

export type WebRtcDataChannelLike = {
  readonly readyState: string
  send(data: string): void
  close(): void
  addEventListener(type: string, listener: (event: WebRtcMessageEventLike) => void): void
  removeEventListener(type: string, listener: (event: WebRtcMessageEventLike) => void): void
}

export type WebRtcSessionDescriptionLike = {
  readonly sdp?: string
}

export type WebRtcPeerConnectionLike = {
  readonly connectionState: string
  createDataChannel(label: string): WebRtcDataChannelLike
  addTrack(track: WebRtcTrackLike, stream: WebRtcMediaStreamLike): void
  createOffer(): Promise<WebRtcSessionDescriptionLike>
  setLocalDescription(description: WebRtcSessionDescriptionLike): Promise<void>
  setRemoteDescription(description: {
    readonly type: 'answer'
    readonly sdp: string
  }): Promise<void>
  close(): void
  addEventListener(type: string, listener: (event: WebRtcTrackEventLike) => void): void
  removeEventListener(type: string, listener: (event: WebRtcTrackEventLike) => void): void
}

/** Seam for browser globals so unit tests can inject fakes. */
export type WebRtcVoiceRuntime = {
  readonly makePeerConnection: () => WebRtcPeerConnectionLike
  readonly getUserMedia: () => Promise<WebRtcMediaStreamLike>
}

export type WebRtcVoiceTransportOptions = {
  /** Host-owned SDP exchange, e.g. POST offer SDP to an app route. */
  readonly negotiate: (offerSdp: string) => Effect.Effect<string, VoiceSessionError>
  /** Provider codec: raw data-channel string to provider-neutral events. */
  readonly decodeMessage: (raw: string) => ReadonlyArray<VoiceEvent>
  /** Provider data channel label, e.g. `oai-events` for OpenAI Realtime. */
  readonly dataChannelLabel: string
  /** Host hook to attach the remote audio stream to an audio element. */
  readonly onRemoteAudioStream?: (stream: WebRtcMediaStreamLike) => void
  readonly readyTimeoutMs?: number | undefined
  readonly runtime?: WebRtcVoiceRuntime | undefined
}

const defaultReadyTimeoutMs = 10_000

const unknownToMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

const setupError = (message: string) => (error: unknown) =>
  new VoiceSessionError({
    code: 'session_setup_failed',
    message: `${message}: ${unknownToMessage(error)}`
  })

/**
 * Default browser runtime. Fails with a typed error outside browsers or when
 * WebRTC/microphone APIs are unavailable. No top-level DOM access; globals
 * are only touched when a transport is created.
 */
export const defaultWebRtcVoiceRuntime: Effect.Effect<WebRtcVoiceRuntime, VoiceSessionError> =
  Effect.suspend(() => {
    if (
      typeof RTCPeerConnection === 'undefined' ||
      typeof navigator === 'undefined' ||
      navigator.mediaDevices === undefined
    ) {
      return Effect.fail(
        new VoiceSessionError({
          code: 'transport_failed',
          message: 'WebRTC voice is not available in this environment'
        })
      )
    }

    return Effect.succeed({
      makePeerConnection: (): WebRtcPeerConnectionLike => new RTCPeerConnection(),
      getUserMedia: (): Promise<WebRtcMediaStreamLike> =>
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true
          }
        })
    })
  })

/**
 * Browser WebRTC voice transport. Connects during acquisition: microphone,
 * peer connection, provider data channel, SDP negotiation, and readiness.
 * Closing the surrounding `Scope` releases every resource and ends the event
 * stream. Reconnect is a new transport; provider sessions do not resume.
 */
export const makeWebRtcVoiceTransport = (
  options: WebRtcVoiceTransportOptions
): Effect.Effect<VoiceTransportApi, VoiceSessionError, Scope.Scope> =>
  Effect.gen(function* () {
    const runtime = options.runtime ?? (yield* defaultWebRtcVoiceRuntime)
    const queue = yield* Queue.unbounded<VoiceEvent, VoiceSessionError | Cause.Done>()

    yield* Queue.offer(queue, VoiceSessionOpening.make({}))

    const mediaStream = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => runtime.getUserMedia(),
        catch: error =>
          new VoiceSessionError({
            code: 'permission_denied',
            message: `Microphone access failed: ${unknownToMessage(error)}`
          })
      }),
      stream =>
        Effect.sync(() => {
          for (const track of stream.getTracks()) {
            track.stop()
          }
        })
    )

    const audioTrack = mediaStream.getAudioTracks()[0]

    if (audioTrack === undefined) {
      return yield* Effect.fail(
        new VoiceSessionError({
          code: 'session_setup_failed',
          message: 'No microphone track available'
        })
      )
    }

    const peerConnection = yield* Effect.acquireRelease(
      Effect.sync(() => runtime.makePeerConnection()),
      connection => Effect.sync(() => connection.close())
    )

    const dataChannel = peerConnection.createDataChannel(options.dataChannelLabel)
    yield* Effect.addFinalizer(() => Effect.sync(() => dataChannel.close()))
    peerConnection.addTrack(audioTrack, mediaStream)

    const ready = yield* Deferred.make<void, VoiceSessionError>()

    const runBackground = <A, E>(effect: Effect.Effect<A, E>) => {
      Effect.runFork(effect.pipe(Effect.asVoid))
    }

    const failReady = (message: string) => {
      runBackground(
        Deferred.fail(ready, new VoiceSessionError({ code: 'transport_failed', message }))
      )
    }

    const checkReady = () => {
      if (peerConnection.connectionState === 'connected' && dataChannel.readyState === 'open') {
        runBackground(Deferred.succeed(ready, undefined))
      }
    }

    const emitAndEnd = (event: VoiceEvent) => {
      runBackground(Queue.offer(queue, event).pipe(Effect.andThen(Queue.end(queue))))
    }

    const failWithEvent = (readyMessage: string, eventMessage: string) => {
      failReady(readyMessage)
      emitAndEnd(VoiceErrorEvent.make({ code: 'transport_failed', message: eventMessage }))
    }

    const closeWithEvent = (message: string) => {
      failReady(message)
      emitAndEnd(VoiceSessionClosed.make({ reason: 'data_channel_closed' }))
    }

    const handleTrack = (event: WebRtcTrackEventLike) => {
      const stream = event.streams[0]

      if (stream !== undefined) {
        options.onRemoteAudioStream?.(stream)
      }
    }

    const handleConnectionStateChange = () => {
      if (
        peerConnection.connectionState === 'failed' ||
        peerConnection.connectionState === 'closed'
      ) {
        failWithEvent('WebRTC connection failed', 'Voice connection failed')

        return
      }

      checkReady()
    }

    const handleChannelOpen = () => {
      checkReady()
    }

    const handleChannelClose = () => {
      closeWithEvent('Voice data channel closed before ready')
    }

    const handleChannelError = () => {
      failWithEvent('Voice data channel failed', 'Voice data channel failed')
    }

    const handleChannelMessage = (event: WebRtcMessageEventLike) => {
      if (!Predicate.isString(event.data)) {
        return
      }

      runBackground(
        Effect.forEach(
          options.decodeMessage(event.data),
          voiceEvent => Queue.offer(queue, voiceEvent),
          {
            discard: true
          }
        )
      )
    }

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        peerConnection.addEventListener('track', handleTrack)
        peerConnection.addEventListener('connectionstatechange', handleConnectionStateChange)
        dataChannel.addEventListener('open', handleChannelOpen)
        dataChannel.addEventListener('close', handleChannelClose)
        dataChannel.addEventListener('error', handleChannelError)
        dataChannel.addEventListener('message', handleChannelMessage)
      }),
      () =>
        Effect.sync(() => {
          peerConnection.removeEventListener('track', handleTrack)
          peerConnection.removeEventListener('connectionstatechange', handleConnectionStateChange)
          dataChannel.removeEventListener('open', handleChannelOpen)
          dataChannel.removeEventListener('close', handleChannelClose)
          dataChannel.removeEventListener('error', handleChannelError)
          dataChannel.removeEventListener('message', handleChannelMessage)
        }).pipe(Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)))
    )

    const offer = yield* Effect.tryPromise({
      try: () => peerConnection.createOffer(),
      catch: setupError('Could not create WebRTC offer')
    })

    yield* Effect.tryPromise({
      try: () => peerConnection.setLocalDescription(offer),
      catch: setupError('Could not set local WebRTC description')
    })

    if (offer.sdp === undefined) {
      return yield* Effect.fail(
        new VoiceSessionError({
          code: 'session_setup_failed',
          message: 'WebRTC offer SDP missing'
        })
      )
    }

    const answerSdp = yield* options.negotiate(offer.sdp)
    yield* Effect.tryPromise({
      try: () => peerConnection.setRemoteDescription({ type: 'answer', sdp: answerSdp }),
      catch: setupError('Could not set remote WebRTC description')
    })
    yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(options.readyTimeoutMs ?? defaultReadyTimeoutMs),
        orElse: () =>
          Effect.fail(
            new VoiceSessionError({
              code: 'session_setup_failed',
              message: 'Voice session timed out before ready'
            })
          )
      })
    )

    const send = (data: string) =>
      Effect.suspend(() =>
        dataChannel.readyState === 'open'
          ? Effect.sync(() => dataChannel.send(data))
          : Effect.fail(
              new VoiceSessionError({
                code: 'transport_failed',
                message: 'Voice data channel is not open'
              })
            )
      )

    return {
      send,
      events: Stream.fromQueue(queue)
    }
  })

export const webRtcVoiceTransportLayer = (
  options: WebRtcVoiceTransportOptions
): Layer.Layer<VoiceTransport, VoiceSessionError> =>
  Layer.effect(VoiceTransport, makeWebRtcVoiceTransport(options))
