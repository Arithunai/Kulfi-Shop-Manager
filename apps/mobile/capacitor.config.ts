import type { CapacitorConfig } from "@capacitor/cli";
// Every page is inside the APK (www), served under the site's own address so
// sign-in, saved data and the API work exactly as on the website. MainActivity
// sends only /api and /health to the real server.
const config: CapacitorConfig = {
  appId: "com.rajesh.kulfi",
  appName: "Kulfi",
  webDir: "www",
  server: {
    // KULFI_APP_HOST points a debug build at a disposable test shop.
    hostname: process.env.KULFI_APP_HOST || "app.kulfishop.workers.dev",
    androidScheme: "https",
  },
};
export default config;
