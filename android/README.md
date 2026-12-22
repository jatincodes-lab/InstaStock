# StockSpace Android

The Bubblewrap configuration wraps https://app.stockspace.in/login with a Trusted Web Activity. The Android project is generated in GitHub Actions. Web updates are delivered by the existing Vercel deployment.

## First cloud build

1. Keep a secure backup of the local signing keystore and password in android/signing (ignored by Git).
2. In the GitHub repository Settings > Secrets and variables > Actions, create ANDROID_KEYSTORE_BASE64 from the contents of signing/keystore-base64.txt and ANDROID_KEYSTORE_PASSWORD from signing/password.txt.
3. Push the Android configuration and deploy the website. Confirm https://app.stockspace.in/.well-known/assetlinks.json returns the certificate association as JSON.
4. In GitHub Actions, run Build StockSpace Android. Download the stockspace-android artifact from the completed run.
5. Install the signed APK on an Android phone and test login, navigation, exports, back behavior and offline behavior.

## Play Console

Upload the AAB to internal testing. Enable Play App Signing and add the Play app signing certificate SHA-256 fingerprint to web/public/.well-known/assetlinks.json alongside the existing upload certificate before testing the Play-installed app. Increment the app version in the manifest when releasing a new user-visible version. Build numbers are assigned by GitHub Actions.

Never commit the signing files or share the passwords.