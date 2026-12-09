import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const INTERPOLATE = /<%=([\s\S]+?)%>/g

/**
 * Compiles a module template the way Nuxt 2 does, then loads the result.
 *
 * Nuxt runs a template added with `addTemplate` through lodash's `template`,
 * with `<%= %>` as the only interpolation and the template's `options` in
 * scope. This does the same for that one delimiter, and refuses a template
 * that uses any other, so a test cannot pass on syntax Nuxt would read
 * differently.
 */
export const compileTemplate = (name, options) => {
  const source = readFileSync(
    resolve(__dirname, '../../templates', name),
    'utf8'
  )
  const compiled = source.replace(INTERPOLATE, (_, expression) =>
    // eslint-disable-next-line no-new-func
    String(new Function('options', `return (${expression})`)(options))
  )
  if (compiled.includes('<%')) {
    throw new Error(`${name} uses a template delimiter this helper skips`)
  }
  const file = join(mkdtempSync(join(tmpdir(), 'druxt-auth-')), name)
  writeFileSync(file, compiled)
  return require(file).default
}
