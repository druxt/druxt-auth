<template>
  <div>
    <p>
      Logging out.
      <NuxtLink to="#" @click.native="logout()">Click here</NuxtLink>
      if you are not redirected.
    </p>
  </div>
</template>

<script>
export default {
  mounted() {
    this.logout()
  },

  methods: {
    async logout() {
      // Ends the Drupal session, revokes the tokens and clears the storage
      // nuxt/auth leaves behind.
      await this.$auth.logout()

      // A full page load, not router.push: this is what drops content fetched
      // while logged in from the DruxtStore.
      window.location.href = window.location.origin + this.$router.options.base
    },
  },
}
</script>
