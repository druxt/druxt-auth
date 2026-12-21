/* global describe, expect, jest, test */

import DruxtAuthLogoutPage from '../templates/logout.js'

/** A view model with a `$auth` that records what the page asks of it. */
const vm = ({ logout, redirect = { logout: '/' } } = {}) => {
  const calls = []
  const $auth = {
    options: { redirect },
    logout: jest.fn(async () => {
      calls.push('logout')
      if (logout) await logout()
    }),
    redirect: jest.fn((...args) => calls.push(['redirect', ...args])),
  }
  return { $auth, $router: { options: { base: '/base/' } }, calls }
}

describe('The logout page', () => {
  test('is reachable signed in or not, and is not redirected away from', () => {
    // auth-next's `auth` middleware and its logged-in watcher both skip a
    // page with `auth: false`. Without it the watcher would send the visitor
    // to the logout redirect through the router, which keeps the query, so
    // Drupal's `?token=` would follow them to the next page.
    expect(DruxtAuthLogoutPage.auth).toBe(false)
  })

  test('signs out, then loads the logout redirect as a full page', async () => {
    const page = vm()
    await DruxtAuthLogoutPage.mounted.call(page)
    expect(page.calls[0]).toBe('logout')
    // A full page load, like the one that ends a sign in, so nothing fetched
    // while signed in survives in the store.
    expect(page.calls[page.calls.length - 1]).toEqual([
      'redirect',
      'logout',
      true,
    ])
  })

  test('still leaves the page when the logout fails', async () => {
    const page = vm({
      logout: () => Promise.reject(new Error('offline')),
    })
    await DruxtAuthLogoutPage.mounted.call(page)
    expect(page.$auth.redirect).toHaveBeenCalledWith('logout', true)
  })

  test('goes to the site root when no logout redirect is configured', async () => {
    const page = vm({ redirect: { logout: false } })
    const replace = jest.fn()
    const location = window.location
    delete window.location
    window.location = { replace }
    try {
      await DruxtAuthLogoutPage.mounted.call(page)
    } finally {
      window.location = location
    }
    expect(page.$auth.redirect).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith('/base/')
  })
})
