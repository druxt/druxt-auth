---
'druxt-auth': minor
---

feat(#103): signing in, signing out or changing account now clears the content Druxt has stored.

A visitor who signs out is no longer given stored content that was loaded while signed in, and a visitor who signs in gets what the new session can read. On Druxt 0.25, components already on the page show what they rendered until the next navigation. From Druxt 0.26.0, they fetch again when the store is cleared.

This needs Druxt 0.25.0 or later, which adds the `druxt/clearCache` action, and does nothing on an earlier Druxt. To turn it off, set `clearCache: false` in the DruxtAuth options.
