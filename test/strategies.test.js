/* global describe, expect, jest, test */

import DruxtAuthModule from '../src'

jest.mock('axios', () => ({ post: jest.fn() }))
jest.mock('body-parser', () => ({ json: () => jest.fn() }))

const baseUrl = 'https://demo-api.druxtjs.org'

/** Runs the module with a site's `auth` and hands back its strategies. */
const strategies = (auth) => {
  const mock = {
    addModule: jest.fn(),
    addPlugin: jest.fn(),
    addTemplate: jest.fn(),
    extendRoutes: jest.fn((fn) => fn([], jest.fn())),
    nuxt: { hook: jest.fn() },
    options: {
      druxt: { baseUrl, proxy: { api: true } },
      serverMiddleware: [],
      ...(auth ? { auth } : {}),
    },
  }
  DruxtAuthModule.call(mock, { clientId: 'mock-client-id' })
  return mock.options.auth.strategies
}

describe("A site's strategy entry", () => {
  test('extends the built-in strategy rather than replacing it', () => {
    // Naming one endpoint used to drop everything else the module supplies,
    // so the strategy failed silently with no scheme and no client id.
    const s = strategies({
      strategies: {
        'drupal-authorization_code': {
          endpoints: { sessionLogout: '/site/end-session' },
        },
      },
    })['drupal-authorization_code']
    expect(s.endpoints.sessionLogout).toBe('/site/end-session')
    expect(s.scheme).toMatch(/drupal-scheme\.js$/)
    expect(s.clientId).toBe('mock-client-id')
    expect(s.codeChallengeMethod).toBe('S256')
    expect(s.endpoints.authorization).toBe(`${baseUrl}/oauth/authorize`)
    expect(s.endpoints.token).toBe('/oauth/token')
  })

  test('wins on any key it names, at the top level and one level down', () => {
    const s = strategies({
      strategies: {
        'drupal-password': {
          endpoints: { logout: { url: '/site/logout' } },
          token: { maxAge: 60 },
        },
      },
    })['drupal-password']
    expect(s.endpoints.logout).toStrictEqual({ url: '/site/logout' })
    expect(s.endpoints.login.url).toBe('/_auth/drupal-password/token')
    expect(s.token.maxAge).toBe(60)
    expect(s.token.property).toBe('access_token')
  })

  test('a partial endpoint descriptor keeps the fields it does not name', () => {
    // A site naming only endpoints.login.url must not lose baseURL: '', or
    // the request goes to Drupal's origin and misses the server route.
    const s = strategies({
      strategies: {
        'drupal-password': { endpoints: { login: { url: '/site/login' } } },
      },
    })['drupal-password']
    expect(s.endpoints.login).toStrictEqual({ baseURL: '', url: '/site/login' })
    expect(s.endpoints.logout).toBe(false)
  })

  test('passes a strategy the module does not define through untouched', () => {
    const own = { scheme: 'local', endpoints: { login: '/api/login' } }
    expect(strategies({ strategies: { own } }).own).toStrictEqual(own)
    expect(Object.keys(strategies({ strategies: { own } }))).toEqual([
      'drupal-authorization_code',
      'drupal-password',
      'own',
    ])
  })

  test('the readme snippet, pasted as written, yields a working strategy', () => {
    // The pair is the point: documentation that names this shape has to
    // produce a strategy that still signs anyone in.
    const s = strategies({
      strategies: {
        'drupal-authorization_code': {
          endpoints: {
            sessionLogout: '/your/route',
            sessionLogoutMethod: 'post',
            csrfToken: '/session/token',
          },
        },
      },
    })['drupal-authorization_code']
    expect(s.endpoints.sessionLogout).toBe('/your/route')
    expect(s.scheme).toBeDefined()
    expect(s.clientId).toBeDefined()
    expect(s.endpoints.authorization).toBeDefined()
  })

  test('is absent by default, leaving the built-ins exactly as built', () => {
    const s = strategies()
    expect(Object.keys(s)).toEqual([
      'drupal-authorization_code',
      'drupal-password',
    ])
    expect(s['drupal-authorization_code'].clientId).toBe('mock-client-id')
  })

  test('a disabled password strategy is left out, and setup carries on', () => {
    const s = strategies({ strategies: { 'drupal-password': false } })
    expect(s['drupal-password']).toBe(false)
    expect(s['drupal-authorization_code'].clientId).toBe('mock-client-id')
  })

  test('the authorization code strategy revokes beside the token endpoint a site names', () => {
    // A site that issues tokens elsewhere sends the revocation there too,
    // not to the module's Drupal, which never issued them.
    const s = strategies({
      strategies: {
        'drupal-authorization_code': {
          endpoints: { token: 'https://issuer.example/oauth/token' },
        },
      },
    })['drupal-authorization_code']
    expect(s.endpoints.revoke).toBe('https://issuer.example/oauth/revoke')
  })

  test('a token endpoint with no revoke route beside it turns revocation off', () => {
    const s = strategies({
      strategies: {
        'drupal-authorization_code': {
          endpoints: { token: 'https://issuer.example/token' },
        },
      },
    })['drupal-authorization_code']
    expect(s.endpoints.revoke).toBe(false)
  })

  test('a revoke endpoint the site names wins over the token endpoint', () => {
    const s = strategies({
      strategies: {
        'drupal-authorization_code': {
          endpoints: {
            token: 'https://issuer.example/token',
            revoke: 'https://issuer.example/revoke',
          },
        },
      },
    })['drupal-authorization_code']
    expect(s.endpoints.revoke).toBe('https://issuer.example/revoke')
  })
})
