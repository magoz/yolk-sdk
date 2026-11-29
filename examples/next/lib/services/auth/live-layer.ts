import { Context, Effect, Layer, Config } from 'effect'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { nextCookies } from 'better-auth/next-js'
import * as schema from '../db/schema'
import { emailOTP } from 'better-auth/plugins'
import { Email } from '../email/live-layer'
import { AuthApiError, AuthConfigError } from './errors'
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http'
import type { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres'
import { isLocalDatabaseUrl } from '../db/database-url'
import { getAuthOriginConfig } from './auth-origin-config'

// Auth database service (internal): Neon's HTTP driver for serverless, or `pg` over TCP for a
// server on this machine (`pnpm test:pg`'s container under e2e), which that driver cannot reach.
class AuthDb extends Context.Service<
  AuthDb,
  ReturnType<typeof drizzleNeonHttp> | ReturnType<typeof drizzleNodePg>
>()('@app/AuthDb') {}

// One `pg` pool per local URL for the process: routes build this layer per request (`app/api/auth`)
// and keep using the Better Auth instance after its scope closes, so a pool must outlive the layer.
// Its idle connections close on their own (`pg`'s idle timeout). `drizzle-orm/node-postgres` (and
// `pg`) load only here, so the Neon path never imports them. A failed load is evicted, so the next
// request tries again instead of getting the cached rejection.
const localAuthDbs = new Map<string, Promise<ReturnType<typeof drizzleNodePg>>>()

const localAuthDb = (url: string) => {
  const existing = localAuthDbs.get(url)

  if (existing !== undefined) return existing

  const db = import('drizzle-orm/node-postgres')
    .then(({ drizzle }) => drizzle({ connection: url, relations: schema.relations }))
    .catch((error: unknown) => {
      localAuthDbs.delete(url)

      throw error
    })

  localAuthDbs.set(url, db)

  return db
}

const AuthDbLive = Layer.effect(
  AuthDb,
  Effect.gen(function* () {
    const url = yield* Config.String('DATABASE_URL')

    if (!isLocalDatabaseUrl(url)) {
      return drizzleNeonHttp({ connection: url, relations: schema.relations })
    }

    return yield* Effect.promise(() => localAuthDb(url))
  })
)

// Auth configuration service (internal)
class AuthConfig extends Context.Service<
  AuthConfig,
  {
    readonly baseURL: string
    readonly trustedOrigins: string[]
    readonly appName: string
    readonly emailSender: string
  }
>()('@app/AuthConfig') {}

const AuthConfigLive = Layer.effect(
  AuthConfig,
  Effect.gen(function* () {
    const origins = yield* getAuthOriginConfig()
    const appName = yield* Config.String('APP_NAME')
    const emailSender = yield* Config.String('EMAIL_SENDER')

    return { ...origins, appName, emailSender }
  }).pipe(Effect.mapError(() => new AuthConfigError({ message: 'Auth config missing' })))
)

// Service definition
export class Auth extends Context.Service<Auth>()('@app/Auth', {
  make: Effect.gen(function* () {
    const authDb = yield* AuthDb
    const emailService = yield* Email
    const config = yield* AuthConfig

    const auth = betterAuth({
      baseURL: config.baseURL,
      trustedOrigins: config.trustedOrigins,
      database: drizzleAdapter(authDb, {
        provider: 'pg',
        schema
      }),
      user: {
        additionalFields: {
          role: {
            type: 'string',
            required: true,
            defaultValue: 'USER',
            input: false
          }
        }
      },
      session: {
        expiresIn: 60 * 60 * 24 * 90, // 90 days
        cookieCache: {
          enabled: true,
          maxAge: 5 * 60
        }
      },
      plugins: [
        emailOTP({
          async sendVerificationOTP({ email, otp, type }) {
            if (type !== 'sign-in') return

            await emailService
              .sendEmail({
                from: `${config.appName} <${config.emailSender}>`,
                to: email,
                subject: `${config.appName} - Login code`,
                html: `Your login code is: <strong>${otp}</strong>`
              })
              .pipe(
                Effect.tap(result => Effect.log(`OTP email sent: ${result.id}`)),
                Effect.tapError(error =>
                  Effect.logError('Error while sending OTP code', { error })
                ),
                Effect.runPromise
              )
          }
        }),
        nextCookies()
      ]
    })

    const call = <A>(f: (client: typeof auth, signal: AbortSignal) => Promise<A>) =>
      Effect.tryPromise({
        try: signal => f(auth, signal),
        catch: error => new AuthApiError({ error })
      })

    const signUp = (email: string, password: string, name: string) =>
      call(auth => auth.api.signUpEmail({ body: { email, password, name } })).pipe(
        Effect.withSpan('Auth.signUp')
      )

    const signIn = (email: string, password: string) =>
      call(auth => auth.api.signInEmail({ body: { email, password } })).pipe(
        Effect.withSpan('Auth.signIn')
      )

    const signOut = (headers: Headers = new Headers()) =>
      call(auth => auth.api.signOut({ headers })).pipe(Effect.withSpan('Auth.signOut'))

    const getSession = (headers: Headers = new Headers()) =>
      call(auth => auth.api.getSession({ headers })).pipe(Effect.withSpan('Auth.getSession'))

    const updateUser = (data: { name?: string; email?: string }) =>
      call(auth => auth.api.updateUser({ body: data })).pipe(Effect.withSpan('Auth.updateUser'))

    const changePassword = (currentPassword: string, newPassword: string) =>
      call(auth =>
        auth.api.changePassword({
          body: { currentPassword, newPassword }
        })
      ).pipe(Effect.withSpan('Auth.changePassword'))

    const getSessionFromCookies = () =>
      Effect.gen(function* () {
        const { cookies } = yield* Effect.tryPromise(() => import('next/headers'))
        const cookieStore = yield* Effect.tryPromise(() => cookies())

        const headers = new Headers()
        cookieStore.getAll().forEach((cookie: { name: string; value: string }) => {
          headers.append('cookie', `${cookie.name}=${cookie.value}`)
        })

        return yield* getSession(headers)
      }).pipe(Effect.withSpan('Auth.getSessionFromCookies'))

    return {
      auth,
      signUp,
      signIn,
      signOut,
      getSession,
      getSessionFromCookies,
      updateUser,
      changePassword
    } as const
  })
}) {
  static layer = Layer.effect(this, this.make).pipe(
    Layer.provide(Layer.mergeAll(AuthConfigLive, AuthDbLive, Email.layer))
  )
}
