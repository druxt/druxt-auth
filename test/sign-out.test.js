/* global beforeEach, describe, expect, jest, test */

/**
 * Signing out spends the tokens and removes what auth-next's reset leaves.
 *
 * Run on the real Oauth2Scheme and the real universal storage, so the keys
 * asserted are the ones auth-next writes.
 */

import DrupalScheme from '../templates/drupal-scheme'

// The real runtime, not the suite's stand-in: what is asserted is what
// auth-next's own reset and storage leave behind.
jest.mock('~auth/runtime', () =>
  jest.requireActual('@nuxtjs/auth-next/dist/runtime')
)
import { createScheme, strategyOptions, tokenResponse } from './lib/strategy'

const NAME = 'drupal-authorization_code'

let ctx, scheme

const signIn = () => {
  ctx.signIn()
  ctx.storage.setUniversal(`${NAME}.pkce_state`, 'abc123')
  ctx.storage.setUniversal(`${NAME}.pkce_code_verifier`, 'verifier')
}

const revocations = () =>
  ctx.$auth.request.mock.calls
    .map(([config]) => config)
    .filter((config) => config.url === scheme.options.endpoints.revoke)
    .map((config) => Object.fromEntries(new URLSearchParams(config.data)))

beforeEach(() => {
  ctx = createScheme()
  scheme = new DrupalScheme(ctx.$auth, strategyOptions(NAME))
  ctx.$auth.reset.mockImplementation(() => scheme.reset())
  ctx.$auth.request.mockResolvedValue({ data: {} })
})

describe('Signing out', () => {
  test('revokes the access token, then the refresh token, as Drupal issued them', async () => {
    signIn()
    const access = scheme.token.get().replace(/^Bearer /, '')
    const refresh = scheme.refreshToken.get()

    await scheme.logout()

    expect(scheme.options.endpoints.revoke).toBe(
      'https://demo-api.druxtjs.org/oauth/revoke'
    )
    expect(revocations()).toEqual([
      {
        token: access,
        token_type_hint: 'access_token',
        client_id: 'mock-client-id',
      },
      {
        token: refresh,
        token_type_hint: 'refresh_token',
        client_id: 'mock-client-id',
      },
    ])
  })

  test('removes the keys the reset leaves holding false, from both stores', async () => {
    signIn()

    await scheme.logout()

    const { cookies, local } = ctx.residue()
    for (const key of [
      `auth._token.${NAME}`,
      `auth._token_expiration.${NAME}`,
      `auth._refresh_token.${NAME}`,
      `auth._refresh_token_expiration.${NAME}`,
      `auth.${NAME}.pkce_state`,
      `auth.${NAME}.pkce_code_verifier`,
    ]) {
      expect(cookies[key]).toBeUndefined()
      expect(local[key]).toBeUndefined()
    }
    // The running app still reads the reset state.
    expect(scheme.token.get()).toBe(false)
  })

  test('keeps the logout token while the Drupal session may still be open', async () => {
    signIn()
    ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-123')
    ctx.$auth.request.mockImplementation(async ({ url }) => {
      if (url === scheme.options.endpoints.drupalLogout) {
        throw Object.assign(new Error('down'), { response: { status: 503 } })
      }
      return { data: {} }
    })

    await scheme.logout()

    expect(ctx.storage.getUniversal(`${NAME}.logout_token`)).toBe('logout-123')
    expect(ctx.residue().cookies[`auth.${NAME}.logout_token`]).toBe(
      'logout-123'
    )
  })

  test('still signs out and clears storage when revoking fails', async () => {
    signIn()
    ctx.$auth.request.mockRejectedValue(
      Object.assign(new Error('gone'), { response: { status: 404 } })
    )

    await expect(scheme.logout()).resolves.not.toThrow()

    expect(scheme.token.get()).toBe(false)
    expect(ctx.residue().cookies[`auth._token.${NAME}`]).toBeUndefined()
  })

  test('clears storage before waiting on the revocations', async () => {
    // A slow revocation must not hold the old keys in place, or delete the
    // keys a sign-in made while it waited.
    signIn()
    let settle
    ctx.$auth.request.mockImplementation(({ url }) =>
      url === scheme.options.endpoints.revoke
        ? new Promise((resolve) => (settle = resolve))
        : Promise.resolve({ data: {} })
    )

    const out = scheme.logout()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ctx.residue().cookies[`auth._token.${NAME}`]).toBeUndefined()

    ctx.storage.setUniversal(`_token.${NAME}`, 'Bearer newer')
    while (settle) {
      const s = settle
      settle = undefined
      s({ data: {} })
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await out
    expect(ctx.storage.getUniversal(`_token.${NAME}`)).toBe('Bearer newer')
  })

  test('gives up on a revocation that never answers', async () => {
    signIn()

    await scheme.logout()

    const revoke = ctx.$auth.request.mock.calls
      .map(([config]) => config)
      .filter((config) => config.url === scheme.options.endpoints.revoke)
    expect(revoke).toHaveLength(2)
    for (const config of revoke) expect(config.timeout).toBeGreaterThan(0)
  })

  test('sends nothing to revoke when the endpoint is turned off', async () => {
    scheme = new DrupalScheme(ctx.$auth, {
      ...strategyOptions(NAME),
      endpoints: { ...strategyOptions(NAME).endpoints, revoke: false },
    })
    ctx.$auth.reset.mockImplementation(() => scheme.reset())
    signIn()

    await scheme.logout()

    expect(
      ctx.$auth.request.mock.calls.filter(([c]) => /revoke/.test(c.url))
    ).toEqual([])
  })

  test('revokes on the site origin when the API proxy is on', () => {
    const options = strategyOptions(NAME, {})
    expect(options.endpoints.revoke).toMatch(/^https:/)
    const proxied = (() => {
      const mock = {
        addModule: jest.fn(),
        addTemplate: jest.fn(),
        addPlugin: jest.fn(),
        extendRoutes: jest.fn(),
        nuxt: { hook: jest.fn() },
        options: {
          druxt: {
            baseUrl: 'https://demo-api.druxtjs.org',
            proxy: { api: true },
          },
          serverMiddleware: [],
        },
      }
      require('../src').default.call(mock, { clientId: 'mock-client-id' })
      return mock.options.auth.strategies
    })()
    expect(proxied[NAME].endpoints.revoke).toBe('/oauth/revoke')
    expect(proxied['drupal-password'].endpoints.revoke).toBe(
      '/_auth/drupal-password/revoke'
    )
  })

  test('leaves alone a sign-in that finished while it waited', async () => {
    // A sign-in, in this tab or another, completed during the fallback. The
    // keys and the Drupal session are that sign-in's now, and a reset would
    // clear its tokens and end its session with its own logout token.
    const options = strategyOptions(NAME)
    scheme = new DrupalScheme(ctx.$auth, {
      ...options,
      endpoints: { ...options.endpoints, logoutToken: '/session/logout/token' },
    })
    ctx.$auth.reset.mockImplementation(() => scheme.reset())
    signIn()
    const access = scheme.token.get().replace(/^Bearer /, '')
    ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-old')
    ctx.$auth.request.mockImplementation(async ({ url, params }) => {
      if (
        url === '/user/logout?_format=json' &&
        params.token === 'logout-old'
      ) {
        throw Object.assign(new Error('refused'), { response: { status: 403 } })
      }
      if (url === '/user/login_status?_format=json') return { data: 1 }
      if (url === '/session/logout/token') {
        ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-new')
        ctx.storage.setUniversal(`_token.${NAME}`, 'Bearer newer')
        return { data: 'logout-session' }
      }
      return { data: {} }
    })

    await scheme.logout()

    expect(ctx.$auth.reset).not.toHaveBeenCalled()
    expect(ctx.storage.getUniversal(`_token.${NAME}`)).toBe('Bearer newer')
    expect(ctx.storage.getUniversal(`${NAME}.logout_token`)).toBe('logout-new')
    expect(
      ctx.$auth.request.mock.calls
        .filter(([c]) => c.url === '/user/logout?_format=json')
        .map(([c]) => c.params.token)
    ).toEqual(['logout-old'])
    // Its own tokens are still spent.
    expect(revocations().map(({ token }) => token)).toContain(access)
  })

  test('revokes the tokens a refresh rotated while it waited, and each token once', async () => {
    // A request in this tab refreshed while Drupal ended the session. The
    // pair it stored is this sign-in's too, and dropped unrevoked it would
    // stay valid with nothing left to sign out of.
    signIn()
    const access = scheme.token.get().replace(/^Bearer /, '')
    const refresh = scheme.refreshToken.get()
    ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-123')
    ctx.$auth.request.mockImplementation(async ({ url }) => {
      if (url === '/user/logout?_format=json') {
        scheme.token.set('Bearer rotated-access')
        scheme.refreshToken.set('rotated-refresh')
      }
      return { data: {} }
    })

    await scheme.logout()

    expect(
      revocations().map(({ token, token_type_hint: hint }) => [hint, token])
    ).toEqual([
      ['access_token', access],
      ['refresh_token', refresh],
      ['access_token', 'rotated-access'],
      ['refresh_token', 'rotated-refresh'],
    ])
  })

  test('the callback marks a sign-in, and a refresh does not', async () => {
    ctx.$auth.redirect = jest.fn()
    ctx.$auth.request.mockResolvedValue(tokenResponse())
    ctx.$auth.ctx.route = {
      path: '/callback',
      query: { code: 'abc' },
      hash: '',
    }

    await scheme._handleCallback()
    const marked = ctx.storage.getUniversal(`${NAME}.sign_in`)
    expect(typeof marked).toBe('string')
    expect(marked).not.toBe('')

    ctx.$auth.request.mockResolvedValue(
      tokenResponse({ access_token: 'refreshed' })
    )
    await scheme.refreshTokens()
    expect(scheme.token.get()).toBe('Bearer refreshed')
    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).toBe(marked)

    ctx.$auth.request.mockResolvedValue(tokenResponse())
    await scheme._handleCallback()
    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).not.toBe(marked)
  })

  test('a callback that sets no token marks nothing', async () => {
    ctx.$auth.redirect = jest.fn()
    ctx.$auth.request.mockResolvedValue({ data: {} })
    ctx.$auth.ctx.route = {
      path: '/callback',
      query: { code: 'abc' },
      hash: '',
    }

    await scheme._handleCallback()

    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).toBeFalsy()
  })

  test('leaves alone a sign-in that stored no logout token while it waited', async () => {
    // A token-only sign-in writes no logout token, so only its marker shows
    // it took the keys over. The marker is written at sign-in and never by
    // a refresh, which changes the tokens just the same.
    signIn()
    ctx.storage.setUniversal(`${NAME}.sign_in`, 'sign-in-old')
    ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-123')
    const access = scheme.token.get().replace(/^Bearer /, '')
    ctx.$auth.request.mockImplementation(async ({ url }) => {
      if (url === '/user/logout?_format=json') {
        ctx.storage.setUniversal(`${NAME}.sign_in`, 'sign-in-new')
        scheme.token.set('Bearer newer')
        scheme.refreshToken.set('newer-refresh')
      }
      return { data: {} }
    })

    await scheme.logout()

    expect(ctx.$auth.reset).not.toHaveBeenCalled()
    expect(scheme.token.get()).toBe('Bearer newer')
    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).toBe('sign-in-new')
    const spent = revocations().map(({ token }) => token)
    expect(spent).toContain(access)
    expect(spent).not.toContain('newer')
    expect(spent).not.toContain('newer-refresh')
  })

  test('leaves alone a sign-in that lands while auth-next signs out', async () => {
    // Another tab shares the keys. A sign-in there after the last check, but
    // before the keys are cleared, owns them by then.
    signIn()
    ctx.storage.setUniversal(`${NAME}.sign_in`, 'sign-in-old')
    const access = scheme.token.get().replace(/^Bearer /, '')
    ctx.$auth.reset.mockImplementation(() => {
      scheme.reset()
      ctx.storage.setUniversal(`${NAME}.sign_in`, 'sign-in-new')
      scheme.token.set('Bearer newer')
      scheme.refreshToken.set('newer-refresh')
    })

    await scheme.logout()

    expect(scheme.token.get()).toBe('Bearer newer')
    expect(scheme.refreshToken.get()).toBe('newer-refresh')
    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).toBe('sign-in-new')
    // What the other tab reads: the stores, not this tab's state.
    const { cookies, local } = ctx.residue()
    expect(cookies[`auth._token.${NAME}`]).toBe('Bearer newer')
    expect(local[`auth._refresh_token.${NAME}`]).toBe('newer-refresh')
    const spent = revocations().map(({ token }) => token)
    expect(spent).toContain(access)
    expect(spent).not.toContain('newer')
  })

  test('removes its own sign-in marker when it signs out', async () => {
    signIn()
    ctx.storage.setUniversal(`${NAME}.sign_in`, 'sign-in-old')

    await scheme.logout()

    expect(ctx.storage.getUniversal(`${NAME}.sign_in`)).toBeFalsy()
    expect(ctx.residue().cookies[`auth.${NAME}.sign_in`]).toBeUndefined()
  })

  test('gives up on a Drupal logout, login status or fallback request that never answers', async () => {
    const options = strategyOptions(NAME)
    scheme = new DrupalScheme(ctx.$auth, {
      ...options,
      endpoints: { ...options.endpoints, logoutToken: '/session/logout/token' },
    })
    ctx.$auth.reset.mockImplementation(() => scheme.reset())
    signIn()
    ctx.storage.setUniversal(`${NAME}.logout_token`, 'logout-old')
    ctx.$auth.request.mockImplementation(async ({ url, params }) => {
      if (
        url === '/user/logout?_format=json' &&
        params.token === 'logout-old'
      ) {
        throw Object.assign(new Error('refused'), { response: { status: 403 } })
      }
      if (url === '/user/login_status?_format=json') return { data: 1 }
      if (url === '/session/logout/token') return { data: 'logout-session' }
      return { data: {} }
    })

    await scheme.logout()

    const waited = ctx.$auth.request.mock.calls
      .map(([config]) => config)
      .filter(
        (config) =>
          config.url === '/user/login_status?_format=json' ||
          config.url === '/session/logout/token' ||
          config.url === '/user/logout?_format=json'
      )
    expect(waited.map(({ url }) => url)).toEqual([
      '/user/logout?_format=json',
      '/user/login_status?_format=json',
      '/session/logout/token',
      '/user/logout?_format=json',
    ])
    for (const config of waited) expect(config.timeout).toBeGreaterThan(0)
  })
})
