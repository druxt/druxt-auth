// The built path, not the `exports` map. Nuxt 2 is on webpack 4, which
// predates `exports` and resolves the literal path, and only `dist` and
// `templates` are published.
import DruxtAuthLogin from 'druxt-auth/dist/components/DruxtAuthLogin.vue'

// Compiled by Nuxt with the options the module passes: noindex.
const page = <%= JSON.stringify(options.page) %>

export default {
  components: { DruxtAuthLogin },

  // No title: a site names its sign in page. Keyed on `hid: 'robots'`, so a
  // component rendered inside this page that sets its own entry wins.
  head() {
    return {
      meta: page.noindex
        ? [{ hid: 'robots', name: 'robots', content: 'noindex' }]
        : [],
    }
  },

  render(h) {
    return h(DruxtAuthLogin)
  },
}
