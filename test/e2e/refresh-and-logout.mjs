/**
 * End-to-end check of session renewal and logout against a real backend.
 *
 * The jest suites pin the same behaviour against the scheme's own code; this
 * one proves it through a browser, a real Drupal login and a real Simple
 * OAuth consumer, because the interesting failures (a consent permission, a
 * refresh the backend rejects, a token that outlives the logout) only exist
 * on the far side of the network.
 *
 * Not part of `yarn test`: it needs a running stack.
 *
 *   npm install playwright && npx playwright install chromium
 *   node test/e2e/refresh-and-logout.mjs
 *
 * Environment:
 *   FRONTEND   Nuxt origin, default http://localhost:3000
 *   BACKEND    Drupal origin, default http://127.0.0.1:8888
 *   CLIENT_ID  the consumer's client_id (required for the logout checks)
 *   USERNAME   Drupal account to log in as, default druxttest
 *   PASSWORD   its password, default druxttest-pass
 *   STRATEGY   default drupal-authorization_code
 *
 * The account needs the `grant simple_oauth codes` permission. Without it the
 * consent form returns to itself with an error, and no login completes. User
 * 1 bypasses permissions, so test with a normal account.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const FRONTEND = process.env.FRONTEND || 'http://localhost:3000'
const BACKEND = process.env.BACKEND || 'http://127.0.0.1:8888'
const CLIENT_ID = process.env.CLIENT_ID
const USERNAME = process.env.USERNAME || 'druxttest'
const PASSWORD = process.env.PASSWORD || 'druxttest-pass'
const STRATEGY = process.env.STRATEGY || 'drupal-authorization_code'
// The password grant runs against its own confidential consumer, because the
// browser flow's has to be public. Unset, those checks are skipped.
const PASSWORD_CLIENT_ID = process.env.PASSWORD_CLIENT_ID
// Where drush lives, for the revoked-token case. The example provides it.
const DRUPAL_DIR = process.env.DRUPAL_DIR || 'example/drupal'

let chromium
try {
  ;({ chromium } = await import('playwright'))
} catch {
  console.error(
    'playwright is not installed. npm install playwright && npx playwright install chromium'
  )
  process.exit(2)
}

const results = []
// A bearer token or a JWT must never reach the job log: GitLab logs are
// Reporter-visible and this file is documented for running against other
// backends. Playwright's request errors carry the Authorization header.
const redact = (value) =>
  String(value)
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/eyJ[A-Za-z0-9._-]{20,}/g, '[redacted-jwt]')
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(
    `${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${redact(detail)})` : ''}`
  )
}

const browser = await chromium.launch()
const context = await browser.newContext()
const page = await context.newPage()

/** Every OAuth and JSON:API call the browser makes, with the grant type. */
const calls = []
const revocations = []
context.on('request', (request) => {
  if (/\/oauth\/revoke/.test(request.url())) revocations.push(request.url())
})
context.on('request', (request) => {
  const url = request.url()
  if (!/\/oauth\/(token|userinfo)|\/jsonapi/.test(url)) return
  let body = null
  try {
    body = request.postData()
  } catch {
    /* no body */
  }
  calls.push({
    method: request.method(),
    url: url.split('?')[0],
    grant: (/grant_type=([^&]+)/.exec(body || '') || [])[1] || null,
  })
})

const state = () =>
  page.evaluate(() => {
    const auth = window.$nuxt.$auth
    return {
      loggedIn: auth.loggedIn,
      user: auth.user && (auth.user.name || auth.user.preferred_username),
      token: auth.strategy.token.get() || null,
      refreshToken: auth.strategy.refreshToken.get() || null,
      tokenExpiry: auth.strategy.token._getExpiration(),
      refreshExpiry: auth.strategy.refreshToken._getExpiration(),
    }
  })

/**
 * Expire the access token the way the app stores it.
 *
 * Writing localStorage alone does nothing: getUniversal reads state, then the
 * cookie, then localStorage, so the cookie wins. _setExpiration writes all
 * three.
 */
const expireAccessToken = () =>
  page.evaluate(() =>
    window.$nuxt.$auth.strategy.token._setExpiration(Date.now() - 60000)
  )

const login = async () => {
  await page.goto(`${FRONTEND}/user/login`, { waitUntil: 'networkidle' })

  // The module serves this page itself, with a credential form on it. Sites
  // that disable it keep whatever their own page did, so both are driven.
  const form = await page.$('form input[name="pass"]')
  if (form) {
    await page.fill('input[name="name"]', USERNAME)
    await page.fill('input[name="pass"]', PASSWORD)
    await page.click('button[type="submit"]')
    await page.waitForTimeout(2500)
  }

  if (page.url().startsWith(BACKEND) && page.url().includes('/user/login')) {
    await page.fill('#edit-name', USERNAME)
    await page.fill('#edit-pass', PASSWORD)
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle' }),
      page.click('#edit-submit'),
    ])
  }
  if (page.url().includes('/oauth/authorize')) {
    // Simple OAuth labels it "Grant"; older builds said "Allow".
    const allow = await page.$(
      'input[value="Grant"], button[value="Grant"], input[value="Allow"], button[value="Allow"]'
    )
    if (!allow) throw new Error(`No consent button at ${page.url()}`)
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle' }).catch(() => {}),
      allow.click(),
    ])
  }
  await page.waitForTimeout(2500)
  if (page.url().includes('/oauth/authorize')) {
    const message = await page
      .$eval('body', (el) => el.innerText)
      .catch(() => '')
    const error = /The '[^']+' permission is required\./.exec(message)
    throw new Error(error ? error[0] : `Login did not complete: ${page.url()}`)
  }
}

try {
  // Login
  await login()
  let session = await state()
  check(
    'a real login completes and the session holds both tokens',
    !!(session.loggedIn && session.token && session.refreshToken),
    `user ${session.user}`
  )
  check(
    'the access token expiry comes from the token itself',
    session.tokenExpiry > Date.now() &&
      session.tokenExpiry < Date.now() + 24 * 3600 * 1000,
    `${Math.round((session.tokenExpiry - Date.now()) / 1000)}s`
  )
  check(
    'the refresh token expiry is the scheme default, which the backend never sees',
    Math.round((session.refreshExpiry - Date.now()) / 86400000) === 30,
    `${((session.refreshExpiry - Date.now()) / 86400000).toFixed(1)} days stored`
  )

  // Case A: warm session
  const before = session.token
  calls.length = 0
  await expireAccessToken()
  await page.evaluate(() => window.$nuxt.$auth.fetchUser())
  await page.waitForTimeout(2500)
  session = await state()
  check(
    'A. a warm session refreshes on the next request',
    session.loggedIn &&
      session.token !== before &&
      calls.some((c) => c.grant === 'refresh_token'),
    calls
      .map(
        (c) =>
          `${c.method} ${c.url.replace(BACKEND, '')}${c.grant ? ` (${c.grant})` : ''}`
      )
      .join(', ')
  )

  // Case C: the Druxt data path
  const beforeData = session.token
  calls.length = 0
  await expireAccessToken()
  const data = await page.evaluate(async () => {
    try {
      const response = await window.$nuxt.$axios.get('/jsonapi/node/page')
      return `ok ${response.status}`
    } catch (error) {
      return `err ${error.message}`
    }
  })
  await page.waitForTimeout(2000)
  session = await state()
  check(
    'C. a DruxtClient request refreshes too',
    session.loggedIn && session.token !== beforeData && data.startsWith('ok'),
    data
  )

  // Case B: cold reload
  const beforeReload = session.token
  calls.length = 0
  await expireAccessToken()
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(3000)
  session = await state()
  check(
    'B. a cold reload restores the session',
    session.loggedIn && !!session.user && session.token !== beforeReload,
    calls.length
      ? 'refreshed in the browser'
      : 'refreshed during the server render'
  )

  // Case E: the recovery this stack exists for. Saving the user in Drupal
  // revokes that user's access tokens (simple_oauth_user_update), so the
  // browser now holds a token the backend has deleted. Nothing about it looks
  // expired, so only a 401 reveals it and only the interceptor recovers it.
  // The cases above expire tokens in the browser, which the library handles
  // by itself, and never reach the interceptor at all.
  // Absolute: execFileSync resolves a relative command against the process
  // cwd, not its `cwd` option, so a DRUPAL_DIR-relative path would double up.
  const drush = resolve(DRUPAL_DIR, 'vendor/bin/drush')
  if (existsSync(drush)) {
    const revokedBefore = session.token
    execFileSync(
      drush,
      ['php:eval', '\\Drupal\\user\\Entity\\User::load(2)->save();'],
      { cwd: DRUPAL_DIR }
    )
    calls.length = 0
    const recovered = await page.evaluate(async () => {
      try {
        const response = await window.$nuxt.$axios.get('/jsonapi/node/page')
        return `ok ${response.status}`
      } catch (error) {
        return `err ${error.message}`
      }
    })
    await page.waitForTimeout(1500)
    session = await state()
    check(
      'E. a token the backend revoked is refreshed and the request replayed',
      recovered.startsWith('ok') &&
        session.loggedIn &&
        session.token !== revokedBefore &&
        calls.some((c) => c.grant === 'refresh_token'),
      recovered
    )
  } else {
    console.log(`SKIP  E. revoked-token recovery (no drush at ${drush})`)
  }

  // Case D: refresh token expired in storage
  await page.evaluate(() => {
    window.$nuxt.$auth.strategy.token._setExpiration(Date.now() - 60000)
    window.$nuxt.$auth.strategy.refreshToken._setExpiration(Date.now() - 60000)
  })
  calls.length = 0
  const expired = await page.evaluate(async () => {
    try {
      const response = await window.$nuxt.$axios.get('/jsonapi/node/page')
      return `ok ${response.status}`
    } catch (error) {
      return `err ${error.message}`
    }
  })
  session = await state()
  check(
    'D. an expired refresh token ends the session without a request',
    !session.loggedIn && expired.startsWith('err') && calls.length === 0,
    expired
  )

  // Logout, and what the backend still accepts afterwards
  await login()
  session = await state()
  const carried = { token: session.token, refresh: session.refreshToken }
  calls.length = 0
  revocations.length = 0
  await page.evaluate(() => window.$nuxt.$auth.logout())
  await page.waitForTimeout(1500)
  const residue = await page.evaluate(() => {
    const out = { cookies: {}, local: {} }
    document.cookie
      .split(';')
      .map((c) => c.trim())
      .filter((c) => c.startsWith('auth.'))
      .forEach((c) => {
        out.cookies[c.split('=')[0]] = decodeURIComponent(c.split('=')[1] || '')
      })
    Object.keys(localStorage)
      .filter((key) => key.startsWith('auth.'))
      .forEach((key) => {
        out.local[key] = localStorage.getItem(key)
      })
    return out
  })
  check('logout neither refreshes nor reads the user', calls.length === 0)
  check(
    'logout asks the backend to revoke both tokens',
    revocations.length === 2,
    `${revocations.length} revocation request(s)`
  )
  const tokenKeys = [
    `auth._token.${STRATEGY}`,
    `auth._token_expiration.${STRATEGY}`,
    `auth._refresh_token.${STRATEGY}`,
    `auth._refresh_token_expiration.${STRATEGY}`,
    `auth.${STRATEGY}.pkce_state`,
  ]
  const left = tokenKeys.filter(
    (key) => key in residue.cookies || key in residue.local
  )
  check(
    'logout removes the token keys from cookies and localStorage',
    left.length === 0,
    left.join(', ') || 'none left'
  )

  // Playwright's own client, not `fetch`: the pipeline builds the module on
  // Node 16, which has no global fetch, and this file runs on that Node.
  const userinfo = await context.request.get(`${BACKEND}/oauth/userinfo`, {
    headers: { Authorization: carried.token },
  })
  // 401 alone: any other failure, a 500 or a proxy's 502, proves nothing
  // about the token.
  check(
    'logout revokes the access token, which /oauth/userinfo rejects',
    userinfo.status() === 401,
    `HTTP ${userinfo.status()} from /oauth/userinfo`
  )

  if (CLIENT_ID) {
    const renewed = await context.request.post(`${BACKEND}/oauth/token`, {
      form: {
        grant_type: 'refresh_token',
        refresh_token: carried.refresh,
        client_id: CLIENT_ID,
      },
    })
    const body = await renewed.json().catch(() => ({}))
    // The grant's own refusal of a revoked token, not any failure.
    check(
      'logout revokes the refresh token, which the token endpoint refuses',
      renewed.status() === 400 && body.error === 'invalid_grant',
      `HTTP ${renewed.status()}, ${body.error || 'no error code'}`
    )
  } else {
    console.log('SKIP  refresh token after logout (set CLIENT_ID to run it)')
  }
} catch (error) {
  console.error(`\nAborted: ${redact(error.message)}`)
  await browser.close()
  process.exit(1)
}

// The password grant, which Simple OAuth 6 keeps in a contrib module. It runs
// through the module's own server route rather than the browser, so this
// drives that route the way the example's form does.
if (PASSWORD_CLIENT_ID) {
  const granted = await context.request.post(
    `${FRONTEND}/_auth/drupal-password/token`,
    {
      data: {
        grant_type: 'password',
        username: USERNAME,
        password: PASSWORD,
      },
    }
  )
  const body = await granted.json().catch(() => ({}))
  check(
    'the password grant mints a token through the module route',
    granted.status() === 200 && !!body.access_token,
    `HTTP ${granted.status()}`
  )
  check(
    'and a refresh token with it, so that session renews too',
    !!body.refresh_token
  )

  // No Drupal session ends here, so only /oauth/revoke can spend these. The
  // sign-out above ends one, and Simple OAuth revokes every token of a user
  // whose session ends, so its checks pass with or without that route.
  if (body.access_token && body.refresh_token) {
    const answers = []
    for (const [hint, token] of [
      ['access_token', body.access_token],
      ['refresh_token', body.refresh_token],
    ]) {
      const revoked = await context.request.post(
        `${FRONTEND}/_auth/drupal-password/revoke`,
        { form: { token, token_type_hint: hint } }
      )
      answers.push(revoked.status())
    }
    const userinfo = await context.request.get(`${BACKEND}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${body.access_token}` },
    })
    check(
      'the module route revokes the access token without a Drupal session',
      answers[0] === 200 && userinfo.status() === 401,
      `revoke HTTP ${answers[0]}, then HTTP ${userinfo.status()} from /oauth/userinfo`
    )
    const renewed = await context.request.post(
      `${FRONTEND}/_auth/drupal-password/token`,
      {
        data: {
          grant_type: 'refresh_token',
          refresh_token: body.refresh_token,
        },
      }
    )
    const refusal = await renewed.json().catch(() => ({}))
    check(
      'and the refresh token, which the token route then refuses',
      answers[1] === 200 &&
        renewed.status() === 400 &&
        refusal.error === 'invalid_grant',
      `revoke HTTP ${answers[1]}, then HTTP ${renewed.status()}, ${
        refusal.error || 'no error code'
      }`
    )
  }
}

await browser.close()

const failed = results.filter((r) => !r.pass)
console.log(
  `\n${results.length - failed.length}/${results.length} checks passed`
)
process.exit(failed.length ? 1 : 0)
