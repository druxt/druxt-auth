/* global describe, expect, jest, test */

import DruxtAuthModule from '../src'

jest.mock('axios', () => ({ post: jest.fn() }))
jest.mock('body-parser', () => ({ json: () => jest.fn() }))

let mock

/**
 * Runs the module, then replays its extendRoutes callbacks over `routes`.
 */
const run = (routes, moduleOptions = {}) => {
  const callbacks = []
  mock = {
    addModule: jest.fn(),
    addTemplate: jest.fn(),
    addPlugin: jest.fn(),
    extendRoutes: jest.fn((fn) => callbacks.push(fn)),
    nuxt: { hook: jest.fn() },
    options: {
      buildDir: '/build',
      druxt: { baseUrl: 'https://demo-api.druxtjs.org' },
      router: {},
      serverMiddleware: [],
    },
  }
  DruxtAuthModule.call(mock, { clientId: 'mock-client-id', ...moduleOptions })
  callbacks.forEach((fn) => fn(routes, (...parts) => parts.join('/')))
  return routes
}

const paths = (routes) => routes.map((o) => o.path)
const logout = (routes) => routes.find((o) => o.name === 'druxt-auth-logout')

describe('The logout route', () => {
  test('is added when nothing else claims it', () => {
    const routes = run([])
    expect(logout(routes).path).toBe('/user/logout')
    expect(mock.addTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        src: expect.stringMatching(/templates\/logout\.js$/),
        fileName: 'components/druxt-auth-logout.js',
      })
    )
  })

  test('sits before a dynamic user route and the router wildcards', () => {
    // Drupal's "Log out" menu link is `/user/logout?token=...`. Behind
    // `/user/:id` or druxt-router's `*`, the link renders a Drupal page and
    // nobody is signed out.
    const routes = run([
      { path: '/user/:id', name: 'user-id' },
      { path: '*', name: 'druxt-router' },
    ])
    expect(paths(routes).indexOf('/user/logout')).toBeLessThan(
      paths(routes).indexOf('/user/:id')
    )
    expect(paths(routes).indexOf('/user/logout')).toBeLessThan(
      paths(routes).indexOf('*')
    )
  })

  test("leaves a site's own logout page alone", () => {
    for (const path of [
      '/user/logout',
      '/:langcode?/user/logout',
      '/User/Logout/',
    ]) {
      const routes = run([{ path, name: 'site' }])
      expect(logout(routes)).toBeUndefined()
      expect(paths(routes).filter((p) => /logout/i.test(p))).toEqual([path])
    }
  })

  test('an unrelated page ending in the same segments does not suppress it', () => {
    const routes = run([{ path: '/account/user/logout', name: 'other' }])
    expect(logout(routes)).toBeDefined()
  })

  test('can be moved', () => {
    const routes = run([], { logout: '/signout' })
    expect(logout(routes).path).toBe('/signout')
  })

  test('can be switched off', () => {
    const routes = run([], { logout: false })
    expect(logout(routes)).toBeUndefined()
  })

  test('is independent of the login route', () => {
    const routes = run([], { login: false })
    expect(logout(routes)).toBeDefined()
    expect(routes.find((o) => o.name === 'druxt-auth-login')).toBeUndefined()
  })

  test('leaves a site page alone when the configured path ends in a slash', () => {
    // vue-router matches `/signout` for `/signout/`, so the site's page
    // already owns the path the configuration names.
    const routes = run([{ path: '/signout', name: 'signout' }], {
      logout: '/signout/',
    })
    expect(logout(routes)).toBeUndefined()
  })

  test("leaves a site's nested logout page alone", () => {
    // `pages/user.vue` beside `pages/user/logout.vue` makes `logout` a child
    // of `/user`, which a check of the top level alone would miss.
    const routes = run([
      {
        path: '/user',
        name: 'user',
        children: [{ path: 'logout', name: 'user-logout' }],
      },
    ])
    expect(logout(routes)).toBeUndefined()
  })

  test('a nested page elsewhere does not suppress it', () => {
    const routes = run([
      {
        path: '/account',
        name: 'account',
        children: [{ path: 'logout', name: 'account-logout' }],
      },
    ])
    expect(logout(routes)).toBeDefined()
  })

  test('refuses the path the login page is on', () => {
    // One page cannot be both, and auth-next would send a visitor who needs
    // to sign in to the page that signs them out.
    expect(() => run([], { login: '/user/logout' })).toThrow(
      'The login and logout pages cannot share a path'
    )
    expect(() => run([], { login: '/User/Logout/' })).toThrow(
      'The login and logout pages cannot share a path'
    )
  })
})
