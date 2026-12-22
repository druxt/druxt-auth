/**
 * The logout page: Drupal's "Log out" menu link, signed out through auth-next.
 *
 * Drupal's account menu links to `/user/logout?token=...`, and a menu
 * rendered by Druxt follows it on the site. Without a page here the link
 * reaches druxt-router, which renders whatever Drupal answers for the path,
 * and the visitor stays signed in. The `token` is Drupal's CSRF token for its
 * own logout form and is not needed: the strategy ends the Drupal session it
 * opened with the logout token it kept at sign in.
 */
export default {
  // auth-next's middleware and its logged-in watcher both skip this page. The
  // watcher would otherwise redirect through the router, which carries the
  // query, `token` included, on to the next page.
  auth: false,

  // Browser only: mounted() never runs on the server, and the tokens and the
  // Drupal session cookie are the browser's to end.
  async mounted() {
    try {
      // The strategy ends the Drupal session, revokes the tokens where Drupal
      // can, and clears the storage auth-next leaves behind.
      await this.$auth.logout()
    } catch (error) {
      // Leave anyway. The next page shows whether the visitor is still signed
      // in, which says more than a page that never moves on.
    }

    // A full page load, like the one that ends a sign in, so nothing fetched
    // while signed in stays in the store.
    if ((this.$auth.options.redirect || {}).logout) {
      this.$auth.redirect('logout', true)
    } else {
      window.location.replace(this.$router.options.base || '/')
    }
  },

  render(h) {
    return h('div', { attrs: { 'aria-busy': 'true' } })
  },
}
