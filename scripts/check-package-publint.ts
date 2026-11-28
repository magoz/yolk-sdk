import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { publint } from 'publint'
import { formatMessage } from 'publint/utils'
import { Option, Schema } from 'effect'

const PackageManifest = Schema.fromJsonString(
  Schema.Struct({ private: Schema.optional(Schema.Boolean) })
)

const isPrivatePackage = (manifestPath: string): boolean =>
  Option.match(Schema.decodeUnknownOption(PackageManifest)(readFileSync(manifestPath, 'utf8')), {
    onNone: () => false,
    onSome: manifest => manifest.private === true
  })

const main = async () => {
  const workspaceRoot = process.cwd()
  const packagesRoot = join(workspaceRoot, 'packages')

  // Private workspace packages (`@yolk-sdk/model-testing`) are never packed or published.
  const packageDirs = readdirSync(packagesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(packagesRoot, entry.name))
    .filter(packageDir => existsSync(join(packageDir, 'package.json')))
    .filter(packageDir => !isPrivatePackage(join(packageDir, 'package.json')))

  const results = await Promise.all(
    packageDirs.map(async packageDir => ({
      packageDir,
      result: await publint({ pkgDir: packageDir, strict: true })
    }))
  )

  const failures = results.flatMap(({ packageDir, result }) =>
    result.messages.map(message => `${packageDir}: ${formatMessage(message, result.pkg)}`)
  )

  if (failures.length > 0) {
    console.error('Package publint failures:')

    for (const failure of failures) {
      console.error(`- ${failure}`)
    }

    process.exitCode = 1
  }
}

void main()
