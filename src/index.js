import { resolve } from 'path'
import axios from 'axios'
import bodyParser from 'body-parser'
import { createProxyMiddleware } from 'http-proxy-middleware'

import { proxyEntries } from './proxy'

// How long the server waits on Drupal's revocation, in milliseconds.
const REVOKE_TIMEOUT = 5000
const PASSWORD_REVOKE_ROUTE = '/_auth/drupal-password/revoke'
const PASSWORD_TOKEN_ROUTE = '/_auth/drupal-password/token'

const isPlainObject = (value) =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Site over base, recursing through plain objects; anything else the site names wins. */
const extend = (base, over) => {
  if (!isPlainObject(base) || !isPlainObject(over)) return over
  const out = { ...base }
  for (const [key, value] of Object.entries(over))
    out[key] = extend(base[key], value)
  return out
}

/**
 * A site's entry for a built-in strategy extends it rather than replacing it.
 *
 * Spread alone replaced it, so a site naming one endpoint dropped the scheme,
 * the client id and every other endpoint, and the strategy failed silently.
 * Object-valued keys merge at every depth, so `endpoints.login.url` keeps the
 * `baseURL` beside it. Anything else the site names wins, so `logout: false`
 * still replaces. A strategy the module does not define passes through.
 */
const extendStrategies = (builtIn, site) => {
  const strategies = { ...builtIn }
  for (const [name, options] of Object.entries(site || {})) {
    strategies[name] = extend(builtIn[name], options)
  }
  return strategies
}

/**
 * Simple OAuth's revoke route beside a token endpoint, or `false` for an
 * endpoint with no such sibling: a token is revoked where it was issued, and
 * not sent to a guess.
 */
const revokeBeside = (token) =>
  typeof token === 'string' && /\/oauth\/token$/.test(token)
    ? token.replace(/\/oauth\/token$/, '/oauth/revoke')
    : false

// eslint-disable-next-line no-unused-vars
const NuxtModule = function (moduleOptions = {}) {
  const options = {
    ...(this.options.druxt || {}),
    auth: {
      // Declared first, so they name the shape without overwriting what a
      // site configured. Spread after the configured values, every one of
      // these would reset it to undefined.
      clientId: undefined,
      clientSecret: undefined,
      // The password grant may want its own Consumer. The browser flow needs
      // a public one, and a Consumer cannot be public and confidential at
      // once, so a site that uses both points this at the second.
      passwordClientId: undefined,
      // The password grant issues a token and no Drupal session. A site that
      // proxies Drupal's own pages needs the session too, and sets this.
      passwordSession: undefined,
      scope: undefined,
      ...((this.options.druxt || {}).auth || {}),
      ...moduleOptions,
    },
  }

  // The login and logout routes: false to skip one, a string to move it. A
  // site that already has its own page keeps it either way, see addPage.
  const pagePath = (option, fallback) =>
    option === false ? false : typeof option === 'string' ? option : fallback
  const loginPath = pagePath((options.auth || {}).login, '/user/login')
  const logoutPath = pagePath((options.auth || {}).logout, '/user/logout')
  // One page cannot be both, and auth-next would send a visitor who needs to
  // sign in to the page that signs them out. Compared the way vue-router
  // matches: ignoring case and a terminal slash.
  const samePath = (a, b) =>
    a.replace(/(.)\/$/, '$1').toLowerCase() ===
    b.replace(/(.)\/$/, '$1').toLowerCase()
  if (loginPath && logoutPath && samePath(loginPath, logoutPath)) {
    throw new Error(
      `The login and logout pages cannot share a path: both are ${logoutPath}.`
    )
  }

  // Check if client ID is provided.
  if (!options.auth.clientId) {
    throw new Error('DruxtAuth requires a clientId to be provided.')
  }

  let { baseUrl } = options

  // Nuxt proxy integration.
  const proxy = (options.proxy || {}).api
  if (proxy) {
    // Registered as server middleware here, not appended to the `proxy`
    // option. @nuxtjs/proxy reads that option once, when it is installed,
    // and druxt installs it at the end of its own run, so a module that runs
    // after druxt appends entries nothing ever reads, and the sign-in fails
    // after Drupal has issued the token. This owes nothing to module order.
    for (const [context, entry] of proxyEntries(baseUrl)) {
      this.options.serverMiddleware.push({
        prefix: false,
        // The defaults @nuxtjs/proxy applied, so requests go as they did.
        handler: createProxyMiddleware(context, {
          changeOrigin: true,
          ws: true,
          ...entry,
        }),
      })
    }
  }

  // Captured first: the assignment below rebuilds `strategies`.
  const siteStrategies = (this.options.auth || {}).strategies

  // @nuxtjs/auth-next module settings.
  this.options.auth = {
    ...this.options.auth,

    redirect: {
      callback: '/callback',
      logout: '/',
      // Without this auth-next has nowhere to send an unauthenticated
      // visitor, so the page below would exist and nothing would reach it.
      ...(loginPath ? { login: loginPath } : {}),
      ...(this.options.auth || {}).redirect,
    },

    strategies: {
      // OAuth 2 Authorization code grant with PKCE. The scheme is oauth2's,
      // plus sign-in with credentials through Drupal's JSON login.
      'drupal-authorization_code': {
        scheme: resolve(__dirname, '../templates/drupal-scheme.js'),
        // The Drupal login endpoints are same-origin paths, which only
        // resolve where this module registered the proxy. A site that
        // fronts both on one origin can set this back to true.
        credentials: !!proxy,
        endpoints: {
          // The browser-facing URL, and the default. Without credentials the
          // visitor signs in on Drupal's own page, which lives on Drupal's
          // origin, so the authorize request has to go there.
          authorization: baseUrl + '/oauth/authorize',
          authorizationBackend: baseUrl + '/oauth/authorize',
          // The same-origin path, when the proxy gives us one. Signing in
          // with credentials sets the Drupal session cookie on this origin,
          // and a cookie does not travel to the backend's, so that flow uses
          // this instead. The scheme picks between them per login.
          ...(proxy ? { authorizationSameOrigin: '/oauth/authorize' } : {}),
          // Relative through the proxy, like userInfo: the browser makes
          // this request, and cannot reach Drupal's origin when it is private.
          token: (!proxy ? baseUrl : '') + '/oauth/token',
          userInfo: (!proxy ? baseUrl : '') + '/oauth/userinfo',
          // Signing out revokes the tokens here, and a site that moves the
          // token endpoint moves this with it. Simple OAuth has no such
          // route; drupal/simple_oauth_revoke adds it. `false` turns it off.
          revoke: (!proxy ? baseUrl : '') + '/oauth/revoke',
        },
        clientId:
          (options.auth || {}).clientId || process.env.DRUXT_AUTH_CLIENT_ID,
        responseType: 'code',
        scope: (options.auth || {}).scope,
        grantType: 'authorization_code',
        codeChallengeMethod: 'S256',
      },

      // Password grant. Simple OAuth 6 moved it out of core, so the backend
      // needs the simple_oauth_password_grant module for this to answer.
      // A refresh scheme, plus the Drupal session a site can opt into.
      'drupal-password': {
        scheme: resolve(__dirname, '../templates/drupal-password-scheme.js'),
        session: !!(options.auth || {}).passwordSession,
        token: {
          property: 'access_token',
          type: 'Bearer',
          name: 'Authorization',
          maxAge: 60 * 60 * 24 * 365,
        },
        refreshToken: {
          property: 'refresh_token',
          data: 'refresh_token',
          maxAge: 60 * 60 * 24 * 30,
        },
        endpoints: {
          // Absolute: the server middleware below posts to this, not the
          // browser, so it has to name Drupal directly.
          token: baseUrl + '/oauth/token',
          login: {
            baseURL: '',
            url: PASSWORD_TOKEN_ROUTE,
          },
          logout: false,
          // Through this module's server route, which adds the consumer's
          // secret the way the token route does.
          revoke: PASSWORD_REVOKE_ROUTE,
          refresh: {
            baseURL: '',
            url: PASSWORD_TOKEN_ROUTE,
          },
          user: {
            url: (!proxy ? baseUrl : '') + '/oauth/userinfo',
            method: 'post',
          },
        },
        user: {
          property: false,
        },
        grantType: 'password',
      },
    },
  }
  this.options.auth.strategies = extendStrategies(
    this.options.auth.strategies,
    siteStrategies
  )

  // Tokens are revoked where they were issued, beside the token endpoint a
  // site can point at another issuer, unless the site names a revoke route.
  // A strategy the site turned off has no endpoints to read.
  const endpointsOf = (name) =>
    (this.options.auth.strategies[name] || {}).endpoints || {}
  const named = (name) =>
    'revoke' in (((siteStrategies || {})[name] || {}).endpoints || {})

  const browserEndpoints = endpointsOf('drupal-authorization_code')
  if (browserEndpoints.token && !named('drupal-authorization_code')) {
    browserEndpoints.revoke = revokeBeside(browserEndpoints.token)
  }

  // The password grant's goes through the route below, which adds the
  // consumer's secret, so the secret is never sent to a guess either. That
  // route revokes beside the token endpoint, where the module's own routes
  // get their tokens. A site that signs in or refreshes through another
  // route may get them from another issuer, so it names a revoke route,
  // this one included, to say where they are revoked.
  const passwordEndpoints = endpointsOf('drupal-password')
  const revokeUrl = revokeBeside(passwordEndpoints.token)
  const throughModule = (endpoint) =>
    endpoint === PASSWORD_TOKEN_ROUTE ||
    (isPlainObject(endpoint) &&
      endpoint.url === PASSWORD_TOKEN_ROUTE &&
      !endpoint.baseURL)
  if (
    passwordEndpoints.revoke === PASSWORD_REVOKE_ROUTE &&
    !(
      revokeUrl &&
      (named('drupal-password') ||
        (throughModule(passwordEndpoints.login) &&
          throughModule(passwordEndpoints.refresh)))
    )
  ) {
    passwordEndpoints.revoke = false
  }

  // Registered before the token route, whose own unshift then keeps it first.
  // The request carries the consumer's secret, so only the token and its type
  // come from the caller. Not mounted when nothing uses it.
  if (passwordEndpoints.revoke === PASSWORD_REVOKE_ROUTE) {
    this.options.serverMiddleware.unshift({
      path: PASSWORD_REVOKE_ROUTE,
      handler: async (req, res, next) => {
        if (req.method !== 'POST') {
          return next()
        }

        await bodyParser.urlencoded({ extended: false })(
          req,
          res,
          async (err) => {
            // The parser's own status, such as 413 for a body over its limit.
            if (err) {
              res.statusCode = err.status || err.statusCode || 400
              return res.end()
            }
            const { token, token_type_hint: hint } = req.body || {}
            if (!token) {
              res.statusCode = 400
              return res.end()
            }

            const secret =
              (options.auth || {}).clientSecret ||
              process.env.DRUXT_AUTH_CLIENT_SECRET
            const postData = new URLSearchParams({
              token: String(token),
              ...(hint ? { token_type_hint: String(hint) } : {}),
              client_id:
                (options.auth || {}).passwordClientId ||
                (options.auth || {}).clientId ||
                process.env.DRUXT_AUTH_CLIENT_ID,
              ...(secret ? { client_secret: secret } : {}),
            }).toString()

            try {
              await axios.post(revokeUrl, postData, {
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
                // A 307 or 308 would resend the body, secret and token included,
                // wherever it pointed. RFC 7009's endpoint has no reason to
                // redirect, so none is followed.
                maxRedirects: 0,
                // Sign-out waits on this route. A stalled Drupal must not hold it.
                timeout: REVOKE_TIMEOUT,
              })
              res.statusCode = 200
            } catch (err) {
              // The status alone: an error object carries the request, secret
              // included, and must not reach a log.
              res.statusCode = (err.response || {}).status || 502
            }
            res.end()
          }
        )
      },
    })
  }

  // Add password grant server middleware.
  this.options.serverMiddleware.unshift({
    path: PASSWORD_TOKEN_ROUTE,
    handler: async (req, res, next) => {
      if (req.method !== 'POST') {
        return next()
      }

      const formMiddleware = bodyParser.json()
      await formMiddleware(req, res, async () => {
        const data = req.body

        // The grants this route exists to make, and the fields each one
        // takes. The request carries a confidential consumer's secret, so a
        // grant this does not name would have that secret attached to
        // whatever the caller asked for instead.
        // A Map, not an object: a plain object resolves inherited names like
        // `toString` or `constructor` to a truthy value, and a caller names
        // the grant.
        const grantFields = new Map([
          ['password', ['username', 'password', 'scope']],
          ['refresh_token', ['refresh_token', 'scope']],
        ])
        const fields = grantFields.get(data.grant_type)
        if (!fields) {
          return next(new Error('Unsupported grant type'))
        }

        if (
          data.grant_type === 'password' &&
          (!data.username || !data.password)
        ) {
          return next(new Error('Invalid username or password'))
        }

        try {
          // Build POST data string.
          const secret =
            (options.auth || {}).clientSecret ||
            process.env.DRUXT_AUTH_CLIENT_SECRET
          const postData = new URLSearchParams({
            ...Object.fromEntries(
              fields
                .filter((field) => data[field] !== undefined)
                .map((field) => [field, data[field]])
            ),
            grant_type: data.grant_type,
            // Written last, so a caller cannot rename the consumer this
            // secret belongs to by sending a client_id of their own.
            client_id:
              (options.auth || {}).passwordClientId ||
              (options.auth || {}).clientId ||
              process.env.DRUXT_AUTH_CLIENT_ID,
            // Only a confidential consumer has one, and OAuth asks for it
            // from those alone. URLSearchParams would otherwise send the
            // string "undefined", which never validates.
            ...(secret ? { client_secret: secret } : {}),
          }).toString()

          // Request token,
          const response = await axios.post(
            this.options.auth.strategies['drupal-password'].endpoints.token,
            postData,
            {
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
              },
            }
          )

          // Return response data.
          res.end(JSON.stringify(response.data))
        } catch (err) {
          // Handle error.
          console.error(err)
          res.statusCode = (err.response || {}).status || 500
          res.end(JSON.stringify({ ...((err.response || {}).data || {}) }))
        }
      })
    },
  })

  // Enable Vuex Store.
  this.options.store = true

  // Add required modules.
  this.addModule('@nuxtjs/auth-next')

  // Recover a session whose access tokens Drupal revoked. Saving a user
  // revokes that user's tokens, and nothing on the client notices, because
  // a token deleted on the server still looks unexpired.
  this.addPlugin({
    src: resolve(__dirname, '../templates/auth-refresh.js'),
    fileName: 'druxt-auth-refresh.js',
    // Universal, not client-only: a token the backend revoked is answered
    // with a 401 on the server render too, and only the interceptor recovers
    // it. Registered client-only, a page load after a revocation signs out.
    mode: 'all',
    options,
  })

  // Register the components directory, so a site overrides a component by
  // dropping its own of the same name into `components/`.
  this.nuxt.hook('components:dirs', (dirs) => {
    dirs.push({ path: resolve(__dirname, 'components') })
  })

  // Add callback route.
  this.extendRoutes((routes, resolve) => {
    // Only add the callback if there isn't an existing callback.
    if (!routes.find((o) => o.path === '/callback')) {
      this.addTemplate({
        src: resolve(__dirname, '../templates/callback.js'),
        fileName: 'components/druxt-auth-callback.js',
        options,
      })

      routes.push({
        name: 'druxt-auth-callback',
        path: '/callback',
        component: resolve(
          this.options.buildDir,
          'components/druxt-auth-callback.js'
        ),
        chunkName: 'druxt-auth-callback',
      })
    }
  })

  // Add a page the module provides, unless the site has its own.
  const addPage = (path, name) =>
    this.extendRoutes((routes, resolve) => {
      // A site's own page wins, and it may be language prefixed:
      // `pages/_langcode/user/login.vue` compiles to
      // `/:langcode?/user/login`, which an exact compare would miss.
      // Match the whole path, or the same path behind a language prefix.
      // Anything else would let an unrelated page ending in the same
      // segments suppress the route. The path comes from configuration, so
      // escape it rather than let a dot or a bracket into the pattern.
      const tail = path
        .replace(/^\//, '')
        // Configured with a terminal slash, the path still matches a site
        // route written without one, which the pattern below allows for.
        .replace(/\/$/, '')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // vue-router ignores case and accepts a terminal slash, so a site
      // route written either way already owns the path.
      const claimed = new RegExp(
        `^(/:[A-Za-z0-9_]+\\??)?/${tail}/?$`,
        (this.options.router || {}).caseSensitive ? '' : 'i'
      )
      // A page beside a directory of the same name nests its children:
      // `pages/user.vue` and `pages/user/logout.vue` give `/user` a child
      // `logout`. Each child is checked by the full path it answers on.
      const fullPaths = (list, parent = '') =>
        list.flatMap((o) => {
          const full =
            !parent || o.path.startsWith('/')
              ? o.path
              : `${parent.replace(/\/$/, '')}/${o.path}`
          return [full, ...fullPaths(o.children || [], full)]
        })
      if (fullPaths(routes).some((full) => claimed.test(full))) {
        return
      }

      this.addTemplate({
        src: resolve(__dirname, `../templates/${name}.js`),
        fileName: `components/druxt-auth-${name}.js`,
        options,
      })

      // Unshift, never push. druxt-router appends `*` and a `/{langcode}*`
      // per language, and a page directory can hold `user/_id.vue`, which is
      // `/user/:id`. Any of those, sitting earlier in the array, matches
      // this path first, because vue-router takes the first match rather
      // than the most specific one.
      routes.unshift({
        name: `druxt-auth-${name}`,
        path,
        component: resolve(
          this.options.buildDir,
          `components/druxt-auth-${name}.js`
        ),
        chunkName: `druxt-auth-${name}`,
      })
    })

  // Drupal's account menu links "Log out" to `/user/logout`. Without this
  // page the link reaches druxt-router and nobody is signed out.
  if (logoutPath) addPage(logoutPath, 'logout')
  // Added last, so it sits first, as it did before the logout page.
  if (loginPath) addPage(loginPath, 'login')
}

export default NuxtModule
