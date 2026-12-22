/* global beforeEach, describe, expect, jest, test */

import axios from 'axios'
import DruxtAuthModule from '../src'

jest.mock('axios', () => ({ post: jest.fn() }))

// The route reads a form body; the parser stands in with whatever the test
// put on the request.
jest.mock('body-parser', () => ({
  json: () => (req, res, next) => next(),
  urlencoded: () => (req, res, next) => next(req.parseError),
}))

const route = (moduleOptions = {}) => {
  const nuxt = {
    addModule: jest.fn(),
    addTemplate: jest.fn(),
    addPlugin: jest.fn(),
    extendRoutes: jest.fn(),
    nuxt: { hook: jest.fn() },
    options: {
      druxt: { baseUrl: 'http://drupal' },
      serverMiddleware: [],
    },
  }
  DruxtAuthModule.call(nuxt, { clientId: 'public', ...moduleOptions })
  return nuxt.options.serverMiddleware.find(
    (entry) => entry.path === '/_auth/drupal-password/revoke'
  ).handler
}

const call = async (handler, body, method = 'POST', parseError) => {
  const res = { statusCode: 200, end: jest.fn() }
  const next = jest.fn()
  await handler({ method, body, parseError }, res, next)
  return { res, next }
}

const sent = () =>
  Object.fromEntries(new URLSearchParams(axios.post.mock.calls[0][1]))

beforeEach(() => {
  axios.post.mockReset()
  axios.post.mockResolvedValue({ data: '' })
})

// The module's server routes and its password strategy, for a site's own
// password strategy options.
const mounted = (passwordStrategy) => {
  const nuxt = {
    addModule: jest.fn(),
    addTemplate: jest.fn(),
    addPlugin: jest.fn(),
    extendRoutes: jest.fn(),
    nuxt: { hook: jest.fn() },
    options: {
      druxt: { baseUrl: 'http://drupal' },
      auth: { strategies: { 'drupal-password': passwordStrategy } },
      serverMiddleware: [],
    },
  }
  DruxtAuthModule.call(nuxt, { clientId: 'public' })
  return {
    paths: nuxt.options.serverMiddleware.map((entry) => entry.path),
    strategy: nuxt.options.auth.strategies['drupal-password'],
    handler: (
      nuxt.options.serverMiddleware.find(
        (entry) => entry.path === '/_auth/drupal-password/revoke'
      ) || {}
    ).handler,
  }
}

describe('The password grant revoke route', () => {
  test('is not mounted when the site turns revocation off', () => {
    const { paths } = mounted({ endpoints: { revoke: false } })
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
  })

  test('revokes at the issuer the token endpoint names', async () => {
    const { handler } = mounted({
      endpoints: { token: 'http://issuer/auth/oauth/token' },
    })
    await call(handler, { token: 'abc' })
    expect(axios.post.mock.calls[0][0]).toBe('http://issuer/auth/oauth/revoke')
  })

  test('is not mounted when the token endpoint names no revoke route', () => {
    const { paths, strategy } = mounted({
      endpoints: { token: 'http://issuer/token' },
    })
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe(false)
  })

  test('is not mounted when the site signs in through another route', () => {
    const { paths, strategy } = mounted({
      endpoints: { login: { url: 'https://issuer.example/oauth/token' } },
    })
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe(false)
  })

  test('is not mounted when the site refreshes through another route', () => {
    const { paths, strategy } = mounted({
      endpoints: { refresh: '/api/refresh' },
    })
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe(false)
  })

  test('stays mounted when the site names it beside another login route', () => {
    const { paths, strategy } = mounted({
      endpoints: {
        login: { url: 'https://issuer.example/oauth/token' },
        revoke: '/_auth/drupal-password/revoke',
      },
    })
    expect(paths).toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe('/_auth/drupal-password/revoke')
  })

  test('is not mounted when the site names it but the token endpoint has no revoke route', () => {
    const { paths, strategy } = mounted({
      endpoints: {
        token: 'https://issuer.example/token',
        refresh: '/api/refresh',
        revoke: '/_auth/drupal-password/revoke',
      },
    })
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe(false)
  })

  test('stays mounted when the site keeps the module routes', () => {
    const { paths, strategy } = mounted({
      endpoints: { login: { url: '/_auth/drupal-password/token' } },
    })
    expect(paths).toContain('/_auth/drupal-password/revoke')
    expect(strategy.endpoints.revoke).toBe('/_auth/drupal-password/revoke')
  })

  test('sits after the token route, which stays first', () => {
    const nuxt = {
      addModule: jest.fn(),
      addTemplate: jest.fn(),
      addPlugin: jest.fn(),
      extendRoutes: jest.fn(),
      nuxt: { hook: jest.fn() },
      options: { druxt: { baseUrl: 'http://drupal' }, serverMiddleware: [] },
    }
    DruxtAuthModule.call(nuxt, { clientId: 'public' })
    expect(nuxt.options.serverMiddleware.map((entry) => entry.path)).toEqual([
      '/_auth/drupal-password/token',
      '/_auth/drupal-password/revoke',
    ])
  })

  test('posts the token and its type to Drupal, with the consumer the route knows', async () => {
    const { res } = await call(
      route({ passwordClientId: 'confidential', clientSecret: 'the-secret' }),
      { token: 'abc', token_type_hint: 'refresh_token' }
    )

    expect(axios.post.mock.calls[0][0]).toBe('http://drupal/oauth/revoke')
    expect(sent()).toEqual({
      token: 'abc',
      token_type_hint: 'refresh_token',
      client_id: 'confidential',
      client_secret: 'the-secret',
    })
    expect(res.statusCode).toBe(200)
  })

  test('a caller cannot name the consumer or supply a secret', async () => {
    await call(route(), {
      token: 'abc',
      client_id: 'someone-else',
      client_secret: 'guess',
    })

    expect(sent()).toEqual({ token: 'abc', client_id: 'public' })
  })

  test('refuses a request without a token, and asks Drupal nothing', async () => {
    const { res } = await call(route(), {})

    expect(res.statusCode).toBe(400)
    expect(axios.post).not.toHaveBeenCalled()
  })

  test('passes on anything but a POST', async () => {
    const { next } = await call(route(), { token: 'abc' }, 'GET')

    expect(next).toHaveBeenCalled()
    expect(axios.post).not.toHaveBeenCalled()
  })

  test("answers with Drupal's status alone when Drupal refuses", async () => {
    axios.post.mockRejectedValue(
      Object.assign(new Error('nope'), {
        response: { status: 401, data: { secret: 'leak' } },
      })
    )
    const { res } = await call(route(), { token: 'abc' })

    expect(res.statusCode).toBe(401)
    expect(res.end).toHaveBeenCalledWith()
  })

  test('answers 502 when Drupal cannot be reached', async () => {
    axios.post.mockRejectedValue(new Error('ECONNREFUSED'))
    const { res } = await call(route(), { token: 'abc' })

    expect(res.statusCode).toBe(502)
  })

  test("answers with the parser's status when the body cannot be read", async () => {
    const tooLarge = Object.assign(new Error('too large'), { status: 413 })
    const { res } = await call(route(), {}, 'POST', tooLarge)

    expect(res.statusCode).toBe(413)
    expect(axios.post).not.toHaveBeenCalled()
  })

  test('keeps the secret with Drupal: no redirect is followed', async () => {
    await call(route({ clientSecret: 'shh' }), { token: 'abc' })

    expect(axios.post.mock.calls[0][2]).toMatchObject({ maxRedirects: 0 })
  })

  test('gives up on a Drupal that never answers', async () => {
    await call(route(), { token: 'abc' })

    expect(axios.post.mock.calls[0][2].timeout).toBeGreaterThan(0)
  })

  test('is not mounted when the site turns the password strategy off', () => {
    const { paths, strategy } = mounted(false)
    expect(strategy).toBe(false)
    expect(paths).not.toContain('/_auth/drupal-password/revoke')
  })
})
