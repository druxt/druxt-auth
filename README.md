<img src="https://github.com/druxt/druxt-auth/raw/0.x/.github/banner.svg" alt="druxt-auth, the authentication module for DruxtJS">

# DruxtAuth

[![npm](https://badgen.net/npm/v/druxt-auth)](https://www.npmjs.com/package/druxt-auth)
[![dev](https://badgen.net/npm/v/druxt-auth/dev)](https://www.npmjs.com/package/druxt-auth/v/dev)
[![CI](https://github.com/druxt/druxt-auth/actions/workflows/ci.yml/badge.svg)](https://github.com/druxt/druxt-auth/actions/workflows/ci.yml)
[![Known Vulnerabilities](https://snyk.io/test/github/druxt/druxt-auth/badge.svg?targetFile=package.json)](https://snyk.io/test/github/druxt/druxt-auth?targetFile=package.json)
[![codecov](https://codecov.io/gh/druxt/druxt-auth/branch/0.x/graph/badge.svg)](https://codecov.io/gh/druxt/druxt-auth)

> Druxt Authentication with Drupal Simple OAuth2 and nuxt/auth.

## Links

- DruxtJS: https://druxtjs.org
- Community Discord server: https://discord.druxtjs.org

## Install

`$ npm install druxt-auth`

### Nuxt.js

Add module to `nuxt.config.js`

```js
module.exports = {
  modules: [
    'druxt',
    [
      'druxt-auth',
      {
        clientId: '[DRUPAL_CONSUMER_CLIENT_ID]',
        // Only for the password grant, and only a confidential Consumer.
        clientSecret: '[DRUPAL_CONSUMER_SECRET]',
      },
    ],
  ],
  druxt: {
    baseUrl: 'https://demo-api.druxtjs.org',
  },
}
```

_Note:_ Use `modules`, not `buildModules`: this module registers the
authentication endpoints and proxy at runtime, and `buildModules` are not
loaded by `nuxt start`, so authentication would silently stop working in
production while the dev server looks fine.

_Note:_ replace `[DRUPAL_CONSUMER_CLIENT_ID]` and `[DRUPAL_CONSUMER_SECRET]` with the details from the consumer created in the following step. With Simple OAuth 6 this is the consumer's **Client ID** field, not its UUID.

### Drupal

1. Download, install and setup the [Simple OAuth module](https://www.drupal.org/project/simple_oauth).

2. **Simple OAuth 6.x only:** create an OAuth2 scope
   (`/admin/config/people/simple_oauth/oauth2_scope/dynamic`). Simple OAuth 6
   has no scopes configured, and it rejects every authorization request -
   with or without a `scope` parameter - until one exists that the request
   can resolve:

   - Grant types: enable **Authorization code**, and **Refresh token**
     too if you want sessions to renew. The refresh grant revalidates the
     scope it carries, so a scope without it fails renewal
   - Granularity: e.g. **Role** with the `authenticated` role

3. Create a Consumer depending on your desired authorization strategy:

   - **Authorization Code** grant:

     - Client ID: _a unique ID of your choosing - this is the `clientId`
       the frontend sends (Simple OAuth 6 looks consumers up by this
       field, not by UUID)_
     - New Secret: _leave this empty_
     - Is Confidential: _unchecked_
     - Use PKCE?: _checked_
     - Grant types: _enable **Authorization code** (and **Refresh token**
       for session renewal)_
     - Authorization code scopes: _the scope from the previous step. This
       is the default when the frontend does not send a scope of its own, which
       is what DruxtAuth does unless the `scope` option is set_
     - Redirect URI: `[FRONTEND_URL]/callback` (e.g., `http://localhost:3000/callback`)

   - **Password** grant:
     - New Secret: _provide a secure secret_
     - Is Confidential: _checked_
     - Redirect URI: `[FRONTEND_URL]/callback` (e.g., `http://localhost:3000/callback`)

4. **Authorization Code grant only:** give the role your users hold the
   **Grant OAuth2 codes** permission (`grant simple_oauth codes`). Without it
   the consent screen returns to itself with
   `The 'grant simple_oauth codes' permission is required.` and no login
   completes. User 1 bypasses permission checks, so test with a normal
   account.

## Usage

The DruxtAuth module installs and configures the **nuxt/auth** module for your Druxt site.

It adds two auth strategies that can be used via the `$auth` plugin:

- `drupal-authorization_code`

  ```js
  this.$nuxt.$auth.loginWith('drupal-authorization_code')
  ```

  With credentials, it signs in through Drupal's JSON login first, so the
  authorize step finds a session and returns without showing a Drupal page.
  `logout()` ends that Drupal session too, and `resetPassword()` asks Drupal
  to email a reset link:

  ```js
  await this.$auth.loginWith('drupal-authorization_code', {
    credentials: { name: '', pass: '' },
  })
  await this.$auth.strategy.resetPassword('editor@example.com')
  ```

  `resetPassword()` treats a value with an `@` as an address. A Drupal
  username may contain `@`, so name the field for those accounts:

  ```js
  await this.$auth.strategy.resetPassword('editor@example.com', 'name')
  ```

  _Note:_ The session cookie must reach the authorize request, which needs
  the browser to see the login and the authorize step on one site:

  | Setup                                       | Credentials                                                                                                                                                                                                                                |
  | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | Nuxt server proxying Drupal, on any servers | Works, and `druxt: { proxy: { api: true } }` sets it up. The module proxies `/user/login`, `/user/logout`, `/user/password`, `/oauth/authorize`, `/oauth/token` and `/session/token`, and points the `authorization` endpoint at the site. |
  | Subdomains of one domain, no proxy          | Point the endpoints at Drupal's absolute URLs, and allow credentials for the frontend's origin in Drupal's CORS.                                                                                                                           |
  | Different domains, no proxy                 | Not supported: the session cookie would be a third-party cookie. Call `loginWith` without credentials, which redirects to Drupal's login page as before.                                                                                   |

  `/user/login` is proxied for POST alone, which is the verb Drupal's JSON
  login answers on. A GET reaches the frontend, so a login page at that path
  still renders.

  The Consumer must approve automatically, or the authorize step shows
  Drupal's consent page.

  A Drupal session already open in the browser refuses these credentials,
  rather than signing the visitor in as whoever left it there. A session this
  module opened is ended and the sign in retried, so an abandoned
  authorisation does not lock anyone out. That holds when the stored logout
  token has gone stale too. Drupal refuses it, so the module asks
  `/user/login_status` whether the session is still open, and if it is, ends
  it the way it ends a session it did not open. Any other session is refused, and
  the error has `sessionInUse` set so a form can say why.

  Drupal core cannot end a session it did not issue a logout token for.
  [Logout Token](https://www.drupal.org/project/logout_token) gives an open
  session its token, and the module then ends it with core's own logout, so
  the session is ended instead of refused. Install it on the backend and point
  `logoutToken` at its route:

  ```js
  auth: {
    strategies: {
      'drupal-authorization_code': {
        endpoints: {
          logoutToken: '/session/logout/token',
        },
      },
    },
  },
  ```

  A site with a route of its own that ends the session points
  `sessionLogout` at it instead. It is tried only when `logoutToken` is unset:

  ```js
  auth: {
    strategies: {
      'drupal-authorization_code': {
        endpoints: {
          // The route, and the verb it answers on.
          sessionLogout: '/your/route',
          sessionLogoutMethod: 'post',
          // Where the CSRF token comes from. Core's own route, on every
          // Drupal. Set this to null for a route that takes no token.
          csrfToken: '/session/token',
        },
      },
    },
  }
  ```

  The module reads a token from `csrfToken` and sends it as `X-CSRF-Token`. A
  route protected the way core protects its writes requires that header, and
  answers 403 without it.

- `drupal-password`

  Simple OAuth 6 moved the password grant out of core. Install
  [simple_oauth_password_grant](https://www.drupal.org/project/simple_oauth_password_grant)
  on the backend and enable **Password** on the Consumer's grant types.

  ```js
  this.$nuxt.$auth.loginWith('drupal-password', {
    data: { username: '', password: '' },
  })
  ```

  The username and password reach Drupal through this module's own server
  route, so the site must run in SSR mode. Set `clientSecret` for a
  confidential Consumer. A public one needs none, and the request leaves it
  out rather than sending an empty value.

  A Consumer cannot be public and confidential at once, so a site running both
  this and the browser flow needs two: set `passwordClientId` to the second.

  The grant issues a token and no Drupal session, so Drupal's own pages stay
  anonymous under it, however signed in the frontend looks. A site that proxies
  those pages, for the admin UI or an editor's forms, sets `passwordSession`:

  ```js
  druxt: {
    auth: { clientId: '...', passwordClientId: '...', passwordSession: true },
    proxy: { api: true },
  }
  ```

  The sign-in then opens a Drupal session through the proxied `/user/login`
  with the same credentials, before the grant, and `logout()` ends both. It
  needs `/user/login` reaching Drupal on the site's origin, which the proxy
  provides. Off by default: a frontend that talks to the API alone has no use
  for the session or the request.

- See the **nuxt/auth** documentation for more details: https://auth.nuxtjs.org/api/auth

## Sessions

Sessions renew on their own, with no application code. Both strategies store
a refresh token when the backend issues one, and **nuxt/auth** puts an
interceptor on the shared `$axios` instance: a request made with an expired
access token triggers a `refresh_token` grant first, then goes out with the
new token. That covers DruxtClient requests too, because Druxt shares the
same instance.

| Situation                                   | What happens                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Access token expires while the page is open | The next request refreshes it, silently                                                   |
| Page reloaded with an expired access token  | The tokens are in cookies, so the server render refreshes and the page hydrates logged in |
| Refresh token expired or rejected           | The session resets and the request is aborted with `ExpiredAuthSessionError`              |
| No refresh token stored                     | The request goes out with the expired token, and the backend refuses it                   |

Both of the following apply:

- The backend must issue refresh tokens: enable the **Refresh token** grant
  on both the consumer and the scope.
- **nuxt/auth** assumes a refresh token lives 30 days, because Simple OAuth's
  refresh tokens are opaque and carry no expiry to read. A consumer with a
  shorter lifetime (14 days is the usual default) rejects the refresh
  in between, which ends the session mid-request. Match the two, or expect
  a login prompt at the consumer's lifetime rather than at 30 days.
- Setting `druxt.axios` gives the DruxtClient its own axios instance, which
  the interceptor never sees. Attach the token yourself in that case.

## Logging out

The module adds a `/user/logout` page, the path Drupal's account menu links
"Log out" to, so a menu rendered with DruxtMenu signs the visitor out. The
page runs in the browser alone. It calls `$auth.logout()`, then loads the
`redirect.logout` path, `/` by default, as a full page, so nothing fetched
while signed in stays in the DruxtStore. Drupal's `?token=` on the link is not
needed: the strategy ends the Drupal session with the token it kept at sign
in.

Add your own `pages/user/logout.vue` and the module leaves the route alone,
including when `pages/user.vue` nests it as a child route. The `logout` option
moves the page, or turns it off with `false`. It can't share the `login`
path, and the module stops with an error if it does.

`$auth.logout()` ends the Drupal session when the scheme opened one, signs
out of **nuxt/auth**, then revokes the access and refresh tokens and removes
the storage keys **nuxt/auth** leaves holding `"false"`, from cookies and
localStorage both.

Revoking needs a revocation endpoint on Drupal. Simple OAuth has none;
[Simple OAuth Revoke](https://www.drupal.org/project/simple_oauth_revoke)
adds `POST /oauth/revoke`. Without it the request fails quietly and the
tokens stay valid until they expire, which is how a sign-out behaved before.
Set `endpoints.revoke: false` on a strategy to send nothing. On
`drupal-password` that also leaves its server route out.

| Strategy                    | Revokes through                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `drupal-password`           | `/_auth/drupal-password/revoke`, a server route that adds the consumer's secret as the token route does |
| `drupal-authorization_code` | The `/oauth/revoke` beside its `endpoints.token`                                                        |

Both revoke at the `/oauth/revoke` beside the strategy's `endpoints.token`, so
tokens go back to the server that issued them. A token endpoint that doesn't
end in `/oauth/token` has no such route, and revoking is then off unless the
strategy names `endpoints.revoke` itself. On `drupal-password` it is off too
when `endpoints.login` or `endpoints.refresh` points away from the module's
token route, because those tokens may come from another issuer. Naming
`endpoints.revoke`, even as `/_auth/drupal-password/revoke`, turns it back on.

Tokens a refresh stores while the sign-out waits on Drupal are revoked too.
A failed revocation never stops the sign-out, and a revocation that gets no
answer within five seconds is given up. So are Drupal's logout, the login
status check and the requests that end a session through `logoutToken` or
`sessionLogout`.

When Drupal's logout fails without an answer, such as on a network error, the
logout token stays stored, so a later sign-out can still end that session.
If `logoutToken` or `sessionLogout`, below, ends it instead, the token is
discarded.
When Drupal refuses it with a 403, the token is stale and is discarded. The
module then asks `/user/login_status` whether the session is still open, and
ends one that is through `logoutToken` or `sessionLogout`, if either is set.
Only a sign-out the visitor asks for uses those, even with no token stored,
so it can end a session the module didn't open. A reset, which runs at the
start of a sign-in and when a refresh fails, stops at Drupal's logout.
A sign-in that finishes while a sign-out is ending the session, in the same
tab or another, keeps its session and its tokens: the sign-out spends only
its own tokens and leaves the rest alone. That holds for a sign-in without a
Drupal session too, which every sign-in marks in storage and a refresh never
does. If the sign-in's grant then fails, it finishes the sign-out instead.

Called from your own code, `logout()` leaves emptying the DruxtStore to the
site: reload the page once it resolves, as the logout page does.

## Signing in

The module adds a `/user/login` page with a sign in form:

```vue
<DruxtAuthLogin />
```

Put it wherever you like instead:

```vue
<DruxtAuthLogin redirect="/account" />
```

The form matches what the strategy can do. On the `drupal-authorization_code`
strategy it asks for a username and password and signs in without sending the
visitor to Drupal. On a strategy that cannot take credentials it renders a
button that starts the redirect instead.

The credentials form needs two conditions. Drupal must be
same origin with the frontend, because the session cookie has to reach
`/oauth/authorize`, so use the API proxy above. The Consumer must also have
**Automatically authorize this client** set, or Drupal shows its own consent
page and the visitor leaves the site.

The proxy and this page share the `/user/login` path and do not collide. The
module proxies that path for POST alone, which is what Drupal's JSON login
answers on, so a GET reaches this page.

A component that replaces the form receives the username and password, since
it renders the fields. Treat an override the way you would treat any code
handling a password.

### Replacing it

Add your own `pages/user/login.vue` and the module leaves the route alone,
so upgrading changes nothing for a site that already has a login page.

To theme the form rather than replace the page, add a component named after
the strategy, or `DruxtAuthLoginDefault` for all of them:

```vue
<!-- components/DruxtAuthLoginDrupalAuthorizationCode.vue -->
<template>
  <form @submit.prevent="submit">
    <p v-if="error">{{ error }}</p>
    <input v-model="credentials.name" />
    <input v-model="credentials.pass" type="password" />
    <button :disabled="busy">Sign in</button>
  </form>
</template>

<script>
export default {
  props: ['busy', 'capabilities', 'credentials', 'error', 'reset', 'submit', 'resetPassword'],
}
</script>
```

## Saving a user revokes their tokens

Drupal revokes a user's access tokens whenever that user is saved, so an
editor who saves their own profile would otherwise come back to a site that
thinks it is signed in and is refused every request.

The module handles this on its own, with no configuration: the refresh token
is untouched, so the next request refreshes and replays. Only a rapid burst of
saves outpaces the recovery, and the request after the burst recovers.

Upstream this is [drupal.org issue 2946882](https://www.drupal.org/i/2946882).

## Options

| Option             | Type               | Required | Default        | Description                                                                                                                                                                                                              |
| ------------------ | ------------------ | -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `clientId`         | `string`           | Yes      | `undefined`    | The Drupal Consumer's **Client ID** field, not its UUID                                                                                                                                                                  |
| `passwordClientId` | `string`           | No       | `clientId`     | The Consumer the password grant authenticates as, when it differs from the browser flow's.                                                                                                                               |
| `clientSecret`     | `string`           | No       | `undefined`    | The Drupal Consumer API secret. The password grant sends it, and a public Consumer needs none.                                                                                                                           |
| `login`            | `string`/`boolean` | No       | `/user/login`  | Where the sign in page goes. `false` leaves it out. A page the site already has always wins.                                                                                                                             |
| `logout`           | `string`/`boolean` | No       | `/user/logout` | Where the logout page goes. `false` leaves it out. A page the site already has always wins.                                                                                                                              |
| `scope`            | `array`            | No       | `undefined`    | The OAuth scopes to request. When unset, no `scope` parameter is sent and Simple OAuth 6 falls back to the consumer's own **Authorization code scopes** - so either set this option or configure scopes on the consumer. |
