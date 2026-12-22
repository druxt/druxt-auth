---
'druxt-auth': minor
---

Add a `/user/logout` page, so the "Log out" link in Drupal's account menu signs the visitor out. Before, a DruxtMenu followed the link to a Drupal page and the visitor stayed signed in.

The page signs out with `$auth.logout()` and loads the `redirect.logout` path as a full page. A site with its own `pages/user/logout.vue` keeps it. Set the new `logout` option to move the page, or to `false` to leave it out.
