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

describe('The password grant revoke route', () => {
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
})
