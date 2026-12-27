import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { environment } from "../../packages/shared/index";
// @ts-expect-error plain JS dev tooling
import { devWorker } from "../../scripts/dev-worker.mjs";
// VITE_PHONE=1 builds the pages that go inside the Android app
// (scripts/android.mjs): no service worker, and SQLite is allowed to run.
const phone = process.env.VITE_PHONE === "1";
const policy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'";
export default defineConfig(({ mode }) => {
  const env = environment.parse({
    ...loadEnv(mode, process.cwd(), ""),
    ...process.env,
  });
  // One port for everything: in development the API runs inside this server.
  const server = {
    port: env.WEB_PORT,
    strictPort: true,
    host: "127.0.0.1",
  };
  return {
    server,
    preview: server,
    plugins: [
      devWorker(),
      react(),
      tailwind(),
      // The website never uses the phone's database, so it is not shipped there.
      !phone && {
        name: "no-phone-database",
        enforce: "pre" as const,
        resolveId: (id: string) =>
          id.startsWith("sql.js") ? "\0no-phone-database" : undefined,
        load: (id: string) =>
          id === "\0no-phone-database" ? "export default null" : undefined,
      },
      phone && {
        name: "phone-policy",
        transformIndexHtml: () => [
          {
            tag: "meta",
            attrs: { "http-equiv": "Content-Security-Policy", content: policy },
            injectTo: "head-prepend" as const,
          },
        ],
      },
      VitePWA({
        registerType: "prompt",
        // Removes the service worker an earlier app version left on the phone.
        selfDestroying: phone,
        manifest: {
          name: "Kulfi Franchise Management",
          short_name: "Kulfi",
          start_url: "/",
          display: "standalone",
          theme_color: "#08695e",
          background_color: "#f6f9f8",
          icons: [192, 512].map((n) => ({
            src: "/icon" + n + ".png",
            sizes: n + "x" + n,
            type: "image/png",
          })),
        },
        workbox: {
          importScripts: ["/sync-wakeup.js"],
          globPatterns: ["**/*.{js,css,html,woff2,gif,png,svg}"],
          navigateFallbackDenylist: [/^\/health/, /^\/api/],
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
        },
      }),
    ],
  };
});
