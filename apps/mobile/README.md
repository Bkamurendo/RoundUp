# RoundUp mobile app (Expo SDK 58, Android first)

Expo Router app in `src/app`. It talks to the API in `apps/api`; all partner behaviour comes from
`apps/mock-partners` locally.

## Run on an Android phone or emulator

1. Start the stack from the repo root: `pnpm dev` (API on :4000, mock partners on :4100).
2. Point the app at the API. In `apps/mobile/.env`:
   - emulator: `EXPO_PUBLIC_API_URL=http://10.0.2.2:4000` (the default);
   - phone on the same Wi-Fi: `EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:4000`.
3. `pnpm --filter @roundup/mobile start`, then press `a` (emulator) or scan the QR code with
   Expo Go. All native modules used (secure store, image picker, web browser) are in Expo Go.
4. Sign up with any Zimbabwean test number (e.g. `0771234567`). The SMS code is in the mock
   inbox: `http://localhost:4100/mock/sms`.
   - **KYC:** ID numbers ending in 1 are approved, 0 rejected, 9 sent for review.
   - **Linking:** the mock wallet approves automatically, so tap "I've approved — continue".
5. To see round-ups: `POST http://localhost:4100/mock/wallet/sources/<partnerRef>/transactions`
   with `{"count": 10}`. To invest them, run the sweep from the ops console (Batches → Run).

Release builds use Expo's build service (`npx eas-cli build -p android`); nothing native is
checked in (Continuous Native Generation from `app.json`).

## Tests

- `pnpm --filter @roundup/mobile test`: unit tests for the API client (token refresh, errors),
  the onboarding order and money formatting.
- `pnpm --filter @roundup/mobile e2e`: the whole journey in a phone-sized browser against a
  fresh local stack (needs Postgres + Redis and `pnpm build` first). Runs the same code as
  Android through react-native-web.

## Low-end phones and expensive data

- **No downloads beyond the code:** no custom fonts, images or icon fonts; system text; 48dp
  touch targets.
- **Small, split bundles:** each screen is loaded only when opened (1–12 KB per route on web).
- **Few requests:** one request per screen open or pull-to-refresh, with 15 s timeouts; no
  background polling except while a verification or withdrawal is in progress.
- **Offline:** Home, Activity and Fund info show the last good copy, labelled with its time.
- **Secrets:** tokens are kept in the Android keystore (expo-secure-store); on web, session
  storage.
