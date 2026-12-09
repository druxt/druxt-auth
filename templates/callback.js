// Compiled by Nuxt with the options the module passes: title, text, noindex.
const page = <%= JSON.stringify(options.page) %>

export default {
  middleware: ['auth'],

  // `hid: 'robots'` is the key vue-meta merges on. A component inside this
  // page, or anything rendered deeper, that sets its own robots entry under
  // that key replaces this one rather than adding a second.
  head() {
    return {
      title: page.title,
      meta: page.noindex
        ? [{ hid: 'robots', name: 'robots', content: 'noindex' }]
        : [],
    }
  },

  render(h) {
    return h('div', [page.text])
  },
}
