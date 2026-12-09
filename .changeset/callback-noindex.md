---
'druxt-auth': minor
---

The `/callback` page and the sign in page the module adds now ask search engines not to index them, and the callback page has a title, "Signing in". Before, both answered with the site's bare title and nothing to stop a search engine listing a loading message. New options: `callbackTitle` and `callbackText` set the callback page's title and text, for sites in other languages, and `noindex: false` leaves the robots directive off both pages. A site's own `/callback` or sign in page still replaces the module's.
