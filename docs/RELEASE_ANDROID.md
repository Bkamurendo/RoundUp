# Releasing the Android app

The app (`apps/mobile`) is built with Expo's build service (EAS) and published to Google Play,
starting with the **internal testing track** for the pilot. Building needs an Expo account and
a Google Play developer account; none of the steps below have been run yet.

## One-time setup

1. **Expo project:** in `apps/mobile`, run `npx eas-cli@latest login`, then `npx eas-cli init`.
   This writes the project id into the app config (`extra.eas.projectId`). Push notifications
   need it: without it the app skips push and users get SMS.
2. **API address per environment**, stored on Expo and not in the repository:
   - `npx eas-cli env:create --environment preview --name EXPO_PUBLIC_API_URL --value https://<staging API>`
   - the same for `production`.

   Release builds must use `https`: Android blocks plain `http` in release builds.

3. **Google Play:**
   - **App and signing:** create the app (`com.roundup.app`; **[confirm]** the final package
     name and brand, `APP_NAME`). Enable Play App Signing. Let EAS generate and keep the
     upload key (`eas credentials`).
4. **Push notifications (Android):**
   1. Create a Firebase project for the app.
   2. Upload the FCM v1 service-account key to EAS (`eas credentials` → Android → push
      notifications).
   3. On the API, set `PUSH_ADAPTER=expo`, optionally `EXPO_ACCESS_TOKEN` (Expo "enhanced
      security"), and allow outbound access to `exp.host`.
5. **Play Console declarations.** Get these reviewed by compliance before submitting:
   - **Financial features:** it invests in a licensed money market fund through licensed
     partners. Name the fund manager and licence, and say that we don't hold customer money.
   - **Data safety form:**

     | Data                                                     | Collected                      | Purpose                                 | Shared                            |
     | -------------------------------------------------------- | ------------------------------ | --------------------------------------- | --------------------------------- |
     | Phone number                                             | Yes                            | Account, sign-in, security alerts       | SMS provider                      |
     | Name, date of birth, national ID number                  | Yes                            | Identity verification (required by law) | KYC provider, fund manager        |
     | Photos (ID document, selfie)                             | Yes, tier 2 only               | Identity verification                   | KYC provider                      |
     | Financial info (payments from linked accounts, balances) | Yes                            | Round-ups and investing                 | Wallet/bank partner, fund manager |
     | Crash logs                                               | Yes, scrubbed of personal data | App stability                           | Not shared                        |
     | Device id (install id)                                   | Yes                            | Session security                        | Not shared                        |

     Data is encrypted in transit and at rest. Users can request deletion: closing the account
     in the app, subject to records the law requires us to keep.

   - **Countries:** Zimbabwe only for the pilot. **Content:** no guaranteed returns or referral
     rewards in the listing (CLAUDE.md rule 5).

## Each release

1. Run the checks as for any change (`pnpm lint typecheck test`), and run the mobile journey
   test (`pnpm --filter @roundup/mobile e2e`).
2. Bump `version` in `apps/mobile/app.json` for a user-visible release. The Play version code
   increases automatically (`autoIncrement`, remote version source).
3. **Device test build:**
   `npx eas-cli build --platform android --profile preview` → an APK to install on test
   phones. Run the device checklist below.
4. **Store build:** `npx eas-cli build --platform android --profile production`, then
   `npx eas-cli submit --platform android --profile production`. This uploads to the internal
   track as a draft. Promote it in Play Console after sign-off.

## Device test checklist (DECISIONS #96)

Run on at least one low-end phone (2 GB RAM, Android 10) and one current phone, on a slow
mobile network.

- [ ] Sign up with a real phone: the SMS code arrives; PIN; consents.
- [ ] KYC with the camera (ID photo + selfie); permission prompts make sense; photos upload on
      a slow network.
- [ ] Tokens survive an app restart (secure storage); signing out clears them.
- [ ] Link a wallet: the partner consent page opens in the browser and returns to the app.
- [ ] After onboarding, the notification prompt appears once. With it allowed, a sweep or
      withdrawal notification arrives with no amounts on the lock screen. With it denied, the
      SMS arrives instead.
- [ ] Android back button on every screen; no way back into onboarding after finishing it.
- [ ] Offline: Home and Activity show the last saved copy and its time; actions explain they
      need a connection.
- [ ] Rotate, background and resume the app; kill it during a withdrawal and reopen it: the
      status is still correct.
- [ ] Force a crash (preview build, hidden test screen or adb): it appears under Console → App
      errors, with no personal data.
- [ ] App size and start time on the low-end phone are acceptable (record both).
- [ ] Close the account (zero balance): signs out; signing in again is refused.

Record the results (phones, Android versions, build number) in the release notes.
