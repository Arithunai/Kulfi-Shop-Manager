# Working on Kulfi

Kulfi Franchise Manager: owner and staff app for a kulfi franchise (catalogue, purchases, stock, daily issue/returns/settlement, shop loss, finance, restock, reports). Live at https://app.kulfishop.workers.dev.

## Stack

- One Cloudflare Worker (`apps/worker`) serves the API under `/api/*` and the built web app; data in Cloudflare D1 (`kulfi`, binding `DB`). Config: `wrangler.toml`.
- Web app: React 19, Vite, Tailwind 4, PWA with Dexie offline queue (`apps/web`). Hash routes.
- Shared Zod contracts and money/date helpers in `packages/shared`; D1 schema tooling in `packages/database/d1`.
- Stay on Cloudflare Workers + D1. Do not move to Supabase, Netlify or another host unless Rajesh asks.

## Standards

- Before building a feature or UI part, check `yuvarajeshsp-cloud/rajesh-hub` (`CATALOGUE.md`) and reuse it instead of rebuilding. Colours and fonts come from `@rajesh-hub/tokens`; never hard-code brand colours in new code.
- Every user-facing string goes in all five locale files (`apps/web/src/locales/{en,ta,te,kn,ml}-IN.json`) with the same keys.
- Money is stored as integers: paise, and micro-INR for unit costs. Never use floats for money.
- Every query is scoped by franchise. Business rules enforced by D1 triggers stay in the database.
- Record screens: list first, Add action above the list, each row links to a detail page, editing separate with a way back.

## Android app

- `apps/mobile` is a Capacitor app (`com.rajesh.kulfi`) with every page packed inside the APK (built with `VITE_PHONE=1`), so it opens without internet and when the website is down. Only `/api` and `/health` go to the server. **A deploy does not change the screens in the app: a screen change also needs a new APK.** Raise `versionCode` in `apps/mobile/android/app/build.gradle` and `appVersion` in `packages/shared/phone.ts` together; after the deploy, older apps tell the owner to install the new one.
- Owner data on the phone (`apps/web/src/phone.ts`, `apps/web/src/phone/`): the Worker's own code (`handle` in `apps/worker/auth.mjs`) runs against an encrypted SQLite copy fetched through `apps/worker/replica.mjs`. Entries made without internet wait in a queue, are sent in order with their `operation_id`, then a fresh copy is fetched. A new owner endpoint works offline only when it is listed in `phone/engine.ts`; a new table or column with shop data must be added to `replicaTables`. Staff phones never hold supplier costs and keep the smaller staff queue.
- `npm run android` builds the signed `dist/Kulfi.apk`. `npm run android -- --test` builds `dist/Kulfi-test.apk`, which installs beside it and talks to the disposable shop https://kulfi.test (`scripts/test-shop.mjs`). `npm run test:android` runs it on an emulator (`ANDROID_SERIAL`, default `emulator-5580`) with the server switched off and on.
- Signing key: `apps/mobile/android/release.jks` and `keystore.properties`, ignored by git. Never commit, replace or lose them: phones accept updates only with the same key.
- Downloads and printing go through `apps/web/src/device.ts`; plain `<a download>` and `window.print()` do nothing inside the app.

## Database changes

- Add a new numbered file in `packages/database/d1/migrations/`; never edit a migration that is already applied.
- Try it locally first: `npm run dev:setup` (or `npm run db:reset`) applies it to the local D1 database; `npm run dev` runs the app against it.
- Apply with `npm run db:migrate` (remote D1), then deploy.

## Before committing

Run `npm run lint`, `npm test`, `npm run test:d1`, `npm run test:auth` and `npm run test:standalone`, `npm run test:owner`, `npm run test:kiosk`, `npm run test:phone`, `npm run test:backup`, `npm run test:payroll`, `npm run test:developer` (build first: `npm run build`). `npm run e2e` needs Playwright Chromium.

## Deploying

- `npm run deploy` builds and deploys the Worker. Requires `npx wrangler login`.
- Secrets live only in Cloudflare: `KULFI_AUTH_PEPPER` (never change once an owner exists; every password depends on it) and `KULFI_SETUP_TOKEN`. Never commit secrets or real business data.
- `KULFI_AUTH_MODE=standalone` is set in `wrangler.toml` and is required: the API refuses requests when it is missing. `chatgpt` (ChatGPT Sites header mode) is kept only for compatibility and must be set explicitly.
