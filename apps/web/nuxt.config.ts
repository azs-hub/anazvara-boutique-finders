import Aura from "@primeuix/themes/aura";

// Nuxt 3 CRM front. Server routes (server/api) run on Nitro and read the repo's SQLite database
// through @anazvara/database. No separate API (Notion decision, 2026-12-12).
export default defineNuxtConfig({
  compatibilityDate: "2026-12-13",
  devtools: { enabled: false },
  modules: ["@primevue/nuxt-module"],
  primevue: {
    options: { theme: { preset: Aura } },
  },
  nitro: {
    // @anazvara/database exports TypeScript source, so Nitro must compile it into the server bundle
    // instead of leaving it as an external package that Node cannot load.
    externals: { inline: ["@anazvara/database"] },
  },
});
