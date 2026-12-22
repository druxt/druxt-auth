/**
 * A Drupal session, for the strategies that open one.
 *
 * Both sign-ins that take credentials want a Drupal session cookie on the
 * site's own origin: the authorization code flow so the authorize step finds
 * it, and the password grant when a site proxies Drupal's own pages, which
 * read that cookie and nothing else. One implementation, so the hardening
 * lives in one place: the refusal of a session that belongs to someone else,
 * the recovery of one this module abandoned, the CSRF header a foreign
 * session route needs, and the check that the answer came from Drupal at
 * all. A second copy would start without any of it.
 *
 * Applied as a mixin, so `this` is the scheme and a subclass that overrides
 * one step is still the one `openSession()` calls.
 */

export const SESSION_ENDPOINTS = {
  drupalLogin: '/user/login?_format=json',
  drupalLogout: '/user/logout?_format=json',
  passwordReset: '/user/password?_format=json',
  // Unset: Drupal core cannot hand an open session its logout token.
  // drupal/logout_token can, at `/session/logout/token`. Set, the token is
  // fetched there and the session ended through `drupalLogout`.
  logoutToken: null,
  // Core's, answering 1 or 0. Asked when a logout is refused, because Drupal
  // refuses both a session that has ended and a token that is not its own.
  loginStatus: '/user/login_status?_format=json',
  // Unset: Drupal core has no route that ends a session it did not issue a
  // logout token for. A site that adds one points this at it. Tried only
  // when `logoutToken` is unset.
  sessionLogout: null,
  // The verb that route answers on. POST because more routes accept it.
  sessionLogoutMethod: 'post',
  // Core's own, on every Drupal. A route protected the way core protects
  // its writes needs this header, and without it answers 403 with nothing
  // naming CSRF, which invites a site to remove the protection instead.
  // A route that needs no header can set this to null.
  csrfToken: '/session/token',
}

/** How long a revocation may take, in milliseconds, before sign-out moves on. */
export const REVOKE_TIMEOUT = 5000

/**
 * How long a login status or fallback request may take, in milliseconds.
 * Sign-out waits on them, and a backend that stalls must not hold it open.
 */
export const SESSION_TIMEOUT = 5000

export const withDrupalSession = (Base) =>
  class extends Base {
    /** The storage key for the token Drupal's JSON logout wants. */
    get logoutTokenKey () {
      return this.name + '.logout_token'
    }

    /**
     * The storage key for the mark a sign-in leaves. A refresh changes the
     * tokens too, so they cannot tell a sign-in from a refresh; this can,
     * because only a sign-in writes it.
     */
    get signInKey () {
      return this.name + '.sign_in'
    }

    /**
     * The storage key a sign-out leaves when it stands aside for a sign-in
     * still waiting on its grant. It holds that sign-in's logout token.
     */
    get signOutKey () {
      return this.name + '.sign_out'
    }

    /**
     * Runs a sign-in, and marks it once it has stored tokens of its own. A
     * sign-in that stores none leaves the mark as it was.
     *
     * By default a new access token afterwards counts as the sign-in's. A
     * scheme that can see a refresh store tokens meanwhile passes `stored`,
     * which says whether the sign-in itself stored them.
     *
     * @param {Function} signIn - The sign-in, awaited.
     * @param {Function} [stored] - Whether the sign-in stored tokens.
     * @returns {*} What `signIn` returned.
     */
    async markingSignIn (signIn, stored) {
      const before = this.token.get()
      try {
        return await signIn()
      } finally {
        const after = this.token.get()
        if (after && (stored ? stored() : after !== before)) {
          this.$auth.$storage.setUniversal(
            this.signInKey,
            Date.now().toString(36) + '.' + Math.random().toString(36).slice(2)
          )
        }
      }
    }

    /**
     * Ends a sign-in that opened a Drupal session and then failed. If a
     * sign-out stood aside for it, this sign-in was the only reason it did,
     * so the sign-out is finished here.
     *
     * @param {string} opened - The logout token this sign-in stored.
     * @param {Function} logout - The scheme's own sign-out, awaited.
     */
    async finishSignOutFor (opened, logout) {
      if (this.$auth.$storage.getUniversal(this.signOutKey) !== opened) return
      this.$auth.$storage.removeUniversal(this.signOutKey)
      await logout()
      this.clearStorage()
    }

    /**
     * Forgets a sign-out that stood aside for a sign-in that succeeded.
     *
     * @param {string} opened - The logout token this sign-in stored.
     */
    keepSignInFor (opened) {
      if (this.$auth.$storage.getUniversal(this.signOutKey) === opened) {
        this.$auth.$storage.removeUniversal(this.signOutKey)
      }
    }

    /**
     * Whether a sign-in has left a mark other than the one given, so the
     * keys are that sign-in's and not the caller's.
     *
     * @param {string} [mark] - The mark the caller started with, if any.
     * @returns {boolean} True when a different mark is stored now.
     */
    signedInSince (mark) {
      const now = this.$auth.$storage.getUniversal(this.signInKey)
      return !!now && now !== mark
    }

    /**
     * The endpoint named, or a failure that names it. Unset, the request
     * would go to the site's root and fail as the site being unreachable,
     * which points away from the configuration that is actually missing.
     */
    endpointOf (name) {
      const url = this.options.endpoints[name]
      if (!url) {
        throw new Error(
          `The ${name} endpoint is not set on the ${this.name} strategy.`
        )
      }
      return url
    }

    /**
     * Ends the Drupal session when auth-next resets this strategy.
     *
     * A reset runs when the refresh token expires, when the app switches
     * strategies, and at the start of a sign-in. None of those call
     * `logout()`, and a Drupal session left behind signs the next person at
     * this browser into Drupal's pages as this one. Best effort: reset is
     * synchronous, so the request is sent and not awaited. Browser only: the
     * session cookie is the browser's, and an SSR reset cannot end it.
     */
    reset (...args) {
      // Browser only. A Drupal session cookie is the browser's, and ending it
      // is meaningless from the server. Worse, an SSR reset can send the
      // logout with no cookie, Drupal answers 403 for the anonymous request, and
      // drupalLogout reads that 403 as the session already gone and drops the
      // token while the browser session lives on.
      if (process.client) this.endSession().catch(() => {})
      return super.reset(...args)
    }

    /**
     * Opens a Drupal session with credentials, refusing one that is not ours.
     *
     * Drupal refuses a second sign-in while a session is open, and that
     * session may not be ours. One this scheme opened is a sign-in the
     * visitor abandoned, so end it and sign in properly. Any other belongs to
     * whoever left it there, and carrying on would sign the visitor in as
     * them: on a shared browser, one person as another.
     *
     * @param {object} credentials - `{ name, pass }`.
     * @throws With `sessionInUse` set when the open session is not ours.
     */
    async openSession (credentials) {
      if (!(await this.drupalLogin(credentials))) return

      const refuse = () => {
        const error = new Error(
          'A Drupal session is already open in this browser. Sign out of it before signing in with credentials.'
        )
        // Flagged rather than matched on: a sign-in form has to tell this
        // apart from a network failure, and the message is not a contract.
        error.sessionInUse = true
        throw error
      }
      if (!(await this.drupalLogout())) {
        // A site whose backend can end a session it did not open points
        // `endpoints.sessionLogout` at that route. Drupal core cannot: its
        // JSON logout wants the token issued at login, which this never
        // had. Unset, the session stands and the credentials are refused.
        if (!(await this.endForeignSession())) refuse()
      }
      if (await this.drupalLogin(credentials)) refuse()
    }

    /**
     * Starts a Drupal session through its JSON login.
     *
     * Drupal answers 403 when a session already exists, and that session
     * belongs to whoever left it there rather than to whoever just submitted
     * these credentials. Reusing it would sign the second person in as the
     * first, so this reports the reuse and lets the caller refuse it.
     *
     * @param {object} credentials - `{ name, pass }`.
     * @returns {boolean} Whether an existing session answered instead.
     * @throws When the answer is not Drupal's, so no session was created.
     */
    async drupalLogin ({ name, pass }) {
      let data
      try {
        ;({ data } = await this.$auth.request({
          method: 'post',
          baseURL: '',
          url: this.endpointOf('drupalLogin'),
          data: { name, pass },
          withCredentials: true,
        }))
      } catch (error) {
        const { status, data: body } = error.response || {}
        if (status === 403 && /anonymous users/i.test((body || {}).message || '')) {
          return true
        }
        throw error
      }

      // Drupal's JSON login answers with the account and a logout token.
      // Anything else did not come from Drupal, and a 200 from the site's own
      // routes would otherwise read as a sign-in these credentials never made.
      // Checked outside the catch so the refusal cannot be swallowed as one.
      if (!data || !data.current_user || !data.logout_token) {
        throw new Error(
          'The Drupal login endpoint did not answer with a session. Check that this request reaches Drupal rather than the site itself.'
        )
      }

      this.$auth.$storage.setUniversal(this.logoutTokenKey, data.logout_token)
      return false
    }

    /**
     * Ends the Drupal session this scheme opened.
     *
     * Drupal issues the logout token at login, so holding one is what makes a
     * session ours to end. The token is kept when the request fails without
     * an answer: the session may be alive, and the token is the only way back
     * to it. A 403 means the token is stale, so it goes, and the login status
     * says whether the session ended anyway.
     *
     * @returns {boolean} Whether the session is now ended.
     */
    async drupalLogout () {
      const token = this.$auth.$storage.getUniversal(this.logoutTokenKey)
      if (!token) return false

      // Resolved before the try: an unset endpoint is a configuration error
      // and should say so, not read as a session that could not be ended.
      const url = this.endpointOf('drupalLogout')
      try {
        await this.$auth.request({
          method: 'post',
          baseURL: '',
          url,
          params: { token },
          withCredentials: true,
          timeout: SESSION_TIMEOUT,
        })
      } catch (error) {
        // Anything but a 403 leaves the session possibly alive, and the token
        // is the only way back to it.
        if (((error || {}).response || {}).status !== 403) return false

        // Drupal answers 403 both when the session has already ended and when
        // the token is not this session's: one left by an earlier sign-in, or
        // by an older release. The token is no use either way; the login
        // status says whether the session is still open.
        this.discardLogoutToken(token)
        return !(await this.drupalSignedIn())
      }

      this.discardLogoutToken(token)
      return true
    }

    /**
     * Ends the Drupal session this scheme opened, even when its stored token
     * no longer matches: a session still open after the logout is refused is
     * ended the way a session the scheme did not open is.
     *
     * @param {object} [options] - How the call came about.
     * @param {boolean} [options.explicit] - A sign-out the visitor asked for,
     *   which tries the fallback, even with no token stored. A reset doesn't.
     * @returns {boolean} Whether the session is now ended.
     */
    async endSession ({ explicit = false } = {}) {
      const token = this.$auth.$storage.getUniversal(this.logoutTokenKey)
      if (token && (await this.drupalLogout())) return true
      // A reset, which runs at every sign-in and when a refresh fails, stops
      // at Drupal's own logout. Its token, stale or absent, says nothing about
      // the session the browser holds now, which the visitor may have opened
      // another way. A sign-out they asked for goes on to the fallback.
      if (!explicit) return false

      // A sign-in that finished meanwhile stored its own token, and the
      // session in the browser is now that one: not this call's to end. The
      // fallback checks again after each request it waits on.
      const ours = () => !this.supersedes(token)
      if (!ours()) return false

      if (!(await this.endForeignSession(ours))) return false
      // Kept after a failure that may have left the session alive, the token
      // would outlive the session it named and authorise ending the next one.
      if (token) this.discardLogoutToken(token)
      return true
    }

    /**
     * Whether a sign-in has stored a logout token other than the one given,
     * so the session in the browser is that sign-in's and not the caller's.
     *
     * @param {string} [token] - The token the caller started with, if any.
     * @returns {boolean} True when a different token is stored now.
     */
    supersedes (token) {
      const now = this.$auth.$storage.getUniversal(this.logoutTokenKey)
      return !!now && now !== token
    }

    /**
     * Removes the logout token, if it is still the one given. reset() ends a
     * session without awaiting, so a concurrent sign-in may have stored a
     * newer one, and clearing that would strand the new session.
     */
    discardLogoutToken (token) {
      if (this.$auth.$storage.getUniversal(this.logoutTokenKey) === token) {
        this.$auth.$storage.removeUniversal(this.logoutTokenKey)
      }
    }

    /**
     * Whether Drupal still has this browser signed in. A failed check counts
     * as signed in: carrying on as though a session ended when it may not
     * have is the mistake this guards against.
     *
     * @returns {boolean} True unless Drupal answers that nobody is signed in.
     */
    async drupalSignedIn () {
      try {
        const { data } = await this.$auth.request({
          method: 'get',
          baseURL: '',
          url: this.endpointOf('loginStatus'),
          withCredentials: true,
          timeout: SESSION_TIMEOUT,
        })
        // Only Drupal's answer of 0 says so. Number() would read an empty
        // body as 0 too.
        return String(data).trim() !== '0'
      } catch (error) {
        return true
      }
    }

    /**
     * Ends a Drupal session this scheme did not open.
     *
     * Core cannot, so both ways are unset by default: `logoutToken`, for
     * drupal/logout_token, or `sessionLogout`, for a route of the site's own.
     *
     * @param {Function} [ours] - Whether the session in the browser is still
     *   the one to end, asked again before the request that ends it. A
     *   sign-in that finished meanwhile opened a newer one.
     * @returns {boolean} Whether the session is now ended.
     */
    async endForeignSession (ours = () => true) {
      const { logoutToken, sessionLogout, sessionLogoutMethod, csrfToken } =
        this.options.endpoints

      if (logoutToken) {
        try {
          const { data } = await this.$auth.request({
            method: 'get',
            baseURL: '',
            url: logoutToken,
            withCredentials: true,
            timeout: SESSION_TIMEOUT,
          })
          const token = String(data || '').trim()
          if (!token || !ours()) return false
          // The request a session this scheme opened is ended with.
          await this.$auth.request({
            method: 'post',
            baseURL: '',
            url: this.endpointOf('drupalLogout'),
            params: { token },
            withCredentials: true,
            timeout: SESSION_TIMEOUT,
          })
          return true
        } catch (error) {
          // A 403 here means what it means to drupalLogout: the session may
          // have ended already. The login status says which.
          if (((error || {}).response || {}).status !== 403) return false
          return !(await this.drupalSignedIn())
        }
      }

      if (!sessionLogout) return false

      try {
        const headers = {}

        if (csrfToken) {
          const { data } = await this.$auth.request({
            method: 'get',
            baseURL: '',
            url: csrfToken,
            withCredentials: true,
            timeout: SESSION_TIMEOUT,
          })
          headers['X-CSRF-Token'] = String(data).trim()
        }
        if (!ours()) return false

        await this.$auth.request({
          method: sessionLogoutMethod || 'post',
          baseURL: '',
          url: sessionLogout,
          headers,
          withCredentials: true,
          timeout: SESSION_TIMEOUT,
        })
        return true
      } catch (error) {
        return false
      }
    }

    /**
     * Ends the Drupal session, signs out the way `logout` does, then spends
     * the tokens and removes the storage auth-next leaves behind.
     *
     * The tokens are read first, because the reset inside `logout` discards
     * them. Signing out locally happens whether or not the session ended: a
     * Drupal session this could not reach is not a reason to strand the
     * visitor signed in here. Revoking is best effort too: a backend that is
     * down, or has no revocation route, still signs the visitor out.
     *
     * A sign-in that finished while the session was being ended owns the
     * keys now. The reset would clear its tokens, and end its session with
     * its own logout token, so only this sign-out's tokens are spent. A
     * sign-in with a session stores a new logout token; one without stores
     * only its mark, which a refresh never writes.
     *
     * @param {Function} logout - The scheme's own sign-out, awaited.
     * @returns {*} What `logout` returned, or nothing when a sign-in overtook
     *   this sign-out.
     */
    async signOutWith (logout) {
      const tokens = this.tokensToRevoke()
      const started = this.$auth.$storage.getUniversal(this.logoutTokenKey)
      const mark = this.$auth.$storage.getUniversal(this.signInKey)
      await this.endSession({ explicit: true })
      const overtaken = () =>
        this.supersedes(started) || this.signedInSince(mark)
      if (overtaken()) {
        // A sign-in with a session stores its logout token before its grant.
        // Until it leaves a mark, the grant may still fail, and that sign-in
        // finishes this sign-out if it does.
        if (!this.signedInSince(mark)) {
          this.$auth.$storage.setUniversal(
            this.signOutKey,
            this.$auth.$storage.getUniversal(this.logoutTokenKey)
          )
        }
        await this.revokeTokens(tokens)
        return
      }
      // A refresh while the session was ending stored a new pair. It is this
      // sign-in's too, and dropped unrevoked it would stay valid.
      const refreshed = this.tokensToRevoke()
      const result = await logout()
      // Cleared before the revocations, not after. The visitor is signed out
      // locally already, so a sign-in can start while they run, and clearing
      // late would delete its keys. A logout endpoint that navigates away
      // could also unload the page before a late clear ran. A sign-in in
      // another tab while `logout` ran owns the shared keys by now, so they
      // are left alone; the reset inside `logout` is auth-next's.
      if (!overtaken()) {
        this.clearStorage()
        if (mark && this.$auth.$storage.getUniversal(this.signInKey) === mark) {
          this.$auth.$storage.removeUniversal(this.signInKey)
        }
      }
      const seen = new Set()
      await this.revokeTokens(
        [...tokens, ...refreshed].filter(
          ([, token]) => !seen.has(token) && seen.add(token)
        )
      )
      return result
    }

    /**
     * The access and refresh tokens, as Drupal issued them.
     *
     * @returns {Array<[string, string]>} `[token_type_hint, token]` pairs.
     */
    tokensToRevoke () {
      const type = (this.options.token || {}).type
      const bare = (value) =>
        type && typeof value === 'string' && value.startsWith(type + ' ')
          ? value.slice(type.length + 1)
          : value
      return [
        ['access_token', bare(this.token && this.token.get())],
        ['refresh_token', this.refreshToken && this.refreshToken.get()],
      ].filter(([, token]) => typeof token === 'string' && token !== '')
    }

    /**
     * Revokes each token through RFC 7009, at `endpoints.revoke`. Unset or
     * `false`, nothing is sent.
     *
     * @param {Array<[string, string]>} tokens - From `tokensToRevoke()`.
     */
    async revokeTokens (tokens) {
      const url = this.options.endpoints.revoke
      if (!url) return
      for (const [hint, token] of tokens) {
        try {
          await this.$auth.request({
            method: 'post',
            baseURL: '',
            url,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            // Sign-out waits on this, and a backend that stalls must not
            // hold it open.
            timeout: REVOKE_TIMEOUT,
            data: new URLSearchParams({
              token,
              token_type_hint: hint,
              client_id: String(this.options.clientId || ''),
            }).toString(),
          })
        } catch (error) {
          // Left valid until it expires, which is where it was before.
        }
      }
    }

    /**
     * Removes the keys auth-next's reset leaves holding `false`, from
     * cookies and localStorage. The in-memory state keeps the reset values,
     * which the running app reads. The logout token is left alone: it is
     * kept on purpose while a Drupal session may still be open.
     */
    clearStorage () {
      const { token = {}, refreshToken = {} } = this.options
      const keys = [
        token.prefix && token.prefix + this.name,
        token.expirationPrefix && token.expirationPrefix + this.name,
        refreshToken.prefix && refreshToken.prefix + this.name,
        refreshToken.expirationPrefix &&
          refreshToken.expirationPrefix + this.name,
        this.name + '.state',
        this.name + '.pkce_state',
        this.name + '.pkce_code_verifier',
      ].filter(Boolean)
      const storage = this.$auth.$storage
      for (const key of keys) {
        storage.removeCookie(key)
        storage.removeLocalStorage(key)
      }
    }

    /**
     * Asks Drupal to email a password reset link. Drupal answers the same
     * whether or not the address has an account.
     *
     * A Drupal username may contain `@`, so the guess is wrong for those
     * accounts; name the field to look up when the caller knows it.
     *
     * @param {string} value - The address, or the account name.
     * @param {string} [identifier] - The field to look up, `mail` or `name`.
     */
    async resetPassword (value, identifier = /@/.test(value) ? 'mail' : 'name') {
      await this.$auth.request({
        method: 'post',
        baseURL: '',
        url: this.endpointOf('passwordReset'),
        data: { [identifier]: value },
        withCredentials: true,
      })
    }
  }
