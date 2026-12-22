// Stands in for @nuxtjs/auth-next's runtime, which only exists in a Nuxt build.
const merge = (options, defaults) =>
  [options, ...defaults].reduce(
    (all, o) => ({
      ...o,
      ...all,
      endpoints: { ...(o || {}).endpoints, ...(all || {}).endpoints },
    }),
    {}
  )

export class Oauth2Scheme {
  constructor($auth, options, ...defaults) {
    this.$auth = $auth
    this.options = merge(options, defaults)
    this.name = this.options.name
  }

  login(options) {
    return { oauth2: 'login', options }
  }

  reset(options) {
    this.resets = (this.resets || 0) + 1
    this.lastReset = options
  }

  logout() {
    return { oauth2: 'logout' }
  }
}

export class RefreshScheme {
  // The real one takes ($auth, options) and drops anything more, unlike
  // Oauth2Scheme. A mock that accepted more hid a scheme that relied on it.
  constructor($auth, options) {
    this.$auth = $auth
    this.options = merge(options, [])
    this.name = this.options.name
    // Read from storage under the keys the real ones use, so a test that
    // stores a token is seen the way the real scheme would see it.
    const read = (key) => () =>
      ($auth.$storage || { getUniversal: () => undefined }).getUniversal(
        key + this.name
      )
    this.token = { get: read('_token.') }
    this.refreshToken = { get: read('_refresh_token.') }
  }

  login(endpoint, options) {
    return { refresh: 'login', endpoint, options }
  }

  // As the real one: a sign-in stores both tokens, a refresh the access
  // token and, by default, the refresh token.
  updateTokens(response, { isRefreshing = false } = {}) {
    const { access_token: token, refresh_token: refresh } = response.data
    this.$auth.$storage.setUniversal('_token.' + this.name, 'Bearer ' + token)
    if (refresh) {
      this.$auth.$storage.setUniversal('_refresh_token.' + this.name, refresh)
    }
    return isRefreshing
  }

  reset(options) {
    this.resets = (this.resets || 0) + 1
    this.lastReset = options
  }

  logout() {
    return { refresh: 'logout' }
  }
}
