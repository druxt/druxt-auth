/* global describe, expect, jest, test */

import DruxtAuthModule from '../src'
import { compileTemplate } from './lib/template'

jest.mock('axios', () => ({ post: jest.fn() }))
jest.mock('body-parser', () => ({ json: () => jest.fn() }))
jest.mock(
  'druxt-auth/dist/components/DruxtAuthLogin.vue',
  () => ({ name: 'DruxtAuthLogin' }),
  { virtual: true }
)

/**
 * Runs the module over `routes` and loads the page it adds from `template`,
 * compiled with the options the module handed to `addTemplate`.
 */
const page = (
  template,
  moduleOptions = {},
  { druxt = {}, routes = [] } = {}
) => {
  const callbacks = []
  const mock = {
    addModule: jest.fn(),
    addTemplate: jest.fn(),
    addPlugin: jest.fn(),
    extendRoutes: jest.fn((fn) => callbacks.push(fn)),
    nuxt: { hook: jest.fn() },
    options: {
      buildDir: '/build',
      druxt: { baseUrl: 'https://demo-api.druxtjs.org', ...druxt },
      serverMiddleware: [],
    },
  }
  DruxtAuthModule.call(mock, { clientId: 'mock-client-id', ...moduleOptions })
  callbacks.forEach((fn) => fn(routes, (...parts) => parts.join('/')))
  const call = mock.addTemplate.mock.calls.find(([{ src }]) =>
    src.endsWith(`templates/${template}`)
  )
  return call && compileTemplate(template, call[0].options)
}

const robots = (head) =>
  (head.meta || []).filter((meta) => meta.name === 'robots')

const text = (component) =>
  component.render((tag, children) => ({ tag, children })).children.join('')

describe('The callback page', () => {
  test('asks search engines not to index it', () => {
    expect(robots(page('callback.js').head())).toEqual([
      { hid: 'robots', name: 'robots', content: 'noindex' },
    ])
  })

  test('has a title of its own', () => {
    expect(page('callback.js').head().title).toBe('Signing in')
  })

  test('still says it is loading, behind the auth middleware', () => {
    const callback = page('callback.js')
    expect(text(callback)).toBe('Loading...')
    expect(callback.middleware).toEqual(['auth'])
  })

  test('takes its title from callbackTitle', () => {
    const callback = page('callback.js', { callbackTitle: 'Signing you in' })
    expect(callback.head().title).toBe('Signing you in')
  })

  test('takes its text from callbackText', () => {
    const callback = page('callback.js', { callbackText: 'One moment...' })
    expect(text(callback)).toBe('One moment...')
  })

  test('leaves the robots directive out when noindex is false', () => {
    const callback = page('callback.js', { noindex: false })
    expect(robots(callback.head())).toEqual([])
    expect(callback.head().title).toBe('Signing in')
  })

  test('reads the options from druxt.auth too', () => {
    const callback = page(
      'callback.js',
      {},
      {
        druxt: { auth: { callbackTitle: 'Connexion', noindex: false } },
      }
    )
    expect(callback.head().title).toBe('Connexion')
    expect(robots(callback.head())).toEqual([])
  })

  test('carries text that would break out of a string literal intact', () => {
    const title = `It's "quoted" </script> \\ done`
    expect(page('callback.js', { callbackTitle: title }).head().title).toBe(
      title
    )
  })

  test('is not added when the site has a callback page of its own', () => {
    const routes = [{ path: '/callback', name: 'callback' }]
    expect(page('callback.js', {}, { routes })).toBeUndefined()
    expect(routes.filter((o) => o.path === '/callback')).toEqual([
      { path: '/callback', name: 'callback' },
    ])
  })
})

describe('The sign in page', () => {
  test('asks search engines not to index it', () => {
    expect(robots(page('login.js').head())).toEqual([
      { hid: 'robots', name: 'robots', content: 'noindex' },
    ])
  })

  test('leaves the robots directive out when noindex is false', () => {
    expect(robots(page('login.js', { noindex: false }).head())).toEqual([])
  })

  test('still renders the sign in form', () => {
    const login = page('login.js')
    expect(login.render((component) => component).name).toBe('DruxtAuthLogin')
  })

  test('is not added when the site has a sign in page of its own', () => {
    const routes = [{ path: '/user/login', name: 'user-login' }]
    expect(page('login.js', {}, { routes })).toBeUndefined()
  })
})
