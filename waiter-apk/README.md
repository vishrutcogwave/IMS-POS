# POS Waiter 1.3

The signed Android app uses https://pos.hiremathwebstudio.in/api. Install it on Android 8 or newer. For Firebase delivery use a device with working Google Play services. The APK and server package are separate. Only share the APK with staff.

## Firebase setup

1. In the [Firebase console](https://console.firebase.google.com/), create or choose one project. Under Project settings → General, add an Android app named POS Waiter with package **in.hiremathwebstudio.poswaiter**. Follow the [Android registration steps](https://firebase.google.com/docs/android/setup). If adding a signing certificate, this release's SHA-1 is **27:58:92:AE:CC:18:B2:CE:49:20:25:0C:F3:1F:4C:89:3C:5C:30:DA**.
2. Download the Android configuration file as **google-services.json**. This project loads the Android configuration from the authenticated POS API. You do not need Android Studio or an APK rebuild.
3. Check that the [Firebase Cloud Messaging API](https://console.cloud.google.com/apis/library/fcm.googleapis.com) is enabled in the same project. The server uses [FCM HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api).
4. Use a server service account with permission to send Firebase Cloud Messaging messages. Prefer a dedicated account with the Firebase Cloud Messaging API Admin role. Download its JSON private key, or follow the [Firebase service account instructions](https://firebase.google.com/docs/admin/setup#initialize_the_sdk_in_non-google_environments) under Project settings → Service accounts → Generate new private key. Save the file as **waiter-service.json**. Keep this file private. Never put it in an APK, web directory, chat or Git.
5. Put both files in D:\POS\restaurant-pos-new\.local\waiter-firebase on the development PC. Make sure Windows has not appended another .json extension. Keep the private key in a secure location after deployment.

## Deploy to the POS server

The prepared package in .local\waiter-apk\waiter-server.tar.gz contains backend.jar, deploy.sh and SHA256SUMS. It includes Flyway migration V70 and requires the same Ubuntu service and paths as the previous POS release. The deployment restarts restaurant-pos.service. Schedule it outside active ordering. It makes no backup. No website rebuild or printer update is required.

Run in Windows PowerShell.

~~~powershell
Set-Location D:\POS\restaurant-pos-new
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\waiter-apk\Deploy-Waiter.ps1
~~~

The script checks the project and Android package, uploads over SSH to root@pos.hiremathwebstudio.in, verifies SHA-256, and places the root-only configuration under /etc/restaurant-pos/waiter. It checks that the POS user can read both files through [systemd credentials](https://systemd.io/CREDENTIALS/) before restarting the service. The systemd override sets WAITER_FIREBASE_CONFIG and WAITER_FIREBASE_CREDENTIALS to the paths of the service copies. Flyway applies migration 70 on startup. Expect HTTP 401 for both unsigned health requests, migration 70, and the Firebase configuration loaded message. Confirm the phone test below before relying on alerts.

If a deployment stops, check the failed step in the terminal. To reuse its private upload directory, add `-RetryStage '/root/waiter-…'` to the PowerShell command with the full directory name printed for that run. This uploads all three files again. The installer removes the two staged JSON files on exit. Keep the local originals private.

## Set up each phone

- Enable QR ordering for the restaurant, give the staff login **ORDER** and **QR_REQUESTS** and assign the correct outlet. Add an active waiter in Masters. Use separate staff logins for accountability. Grant PRINT_JOBS for print status, TRANSFER, CANCEL or REPRINT_KOT / REPRINT_NC_KOT only as needed.
- Install D:\POS\restaurant-pos-new\.local\waiter-apk\POS-Waiter.apk. If Android reports a signature conflict with a previous test build, uninstall that prototype and install this APK. Open POS Waiter, enter property ID, staff email and password, select the outlet and allow notifications.
- Open **More** and check for **Connected** and **Firebase registered**. If **Sound off** appears, read the reason, tap **Fix sound**, change that Android setting and return to the app. Repeat if another setting is still blocking sound. The app leaves your phone's volume, silent mode and Do Not Disturb settings under your control.
- Tap **Test ring** to play two local chimes two seconds apart. This uses the same sound as the order reminders without sending a push or placing an order. Check actual background delivery separately using a customer QR order.
- Keep the signing key and password in .local\waiter-signing private. Preserve both in secure storage for future APK upgrades. Never distribute this directory.

## Verify on site

1. Sign in on two phones to the same outlet. Leave one phone minimized with its screen locked. Submit a small test order from a customer table QR during an open business day.
2. Check that both phones play a short two-note chime every two seconds after the initial notification. Reading the request alone leaves it pending. Accept on either phone or on the website. Both phones should stop within the next successful status check. If a second order is still pending, alerts continue at the same pace.
3. Select the waiter and review the cart. Use Send KOT → Confirm KOT. Check the print queue and physical ticket at the assigned kitchen printer. If interrupted after acceptance, find unsent items under KOT.
4. Repeat for a new QR order, decline with a reason, and confirm that the guest sees the outcome. A bill request has its own notification. Acknowledge it and tell the cashier. Billing and settlement stay on the POS.
5. Sign out on one phone and confirm it receives no alerts. Check that a login at another outlet does not receive the test order.

## Operational limits

Firebase only sends a wake-up signal with the outlet ID. The app queries the authenticated POS queue before alerting. With the app active, or while Firebase is unavailable, an Android foreground service checks the queue. With Firebase registered and no pending requests it can stop polling in the background. New orders use a [high priority message](https://firebase.google.com/docs/cloud-messaging/android/message-priority). The initial notification uses the phone's New orders channel sound. A single two-second timer plays the built-in chime while one or more orders are pending. Silent mode, Do Not Disturb and muted notifications suppress the chime. The server controls which requests are still outstanding. Duplicate acceptance is blocked. A lost connection can delay an alert or delay clearing it.

Android can defer delivery, restrict background starts and [limit data-sync service time](https://developer.android.com/develop/background-work/services/fgs/timeout). A force-stopped app needs to be opened again. Expired sessions require sign-in. Keep the website queue available during setup and outages. A print status of PENDING means the ticket has been queued. Confirm paper output separately.

For server troubleshooting run these commands over SSH. Do not paste credential files or sensitive logs into chat.

~~~bash
systemctl is-active restaurant-pos.service
journalctl -u restaurant-pos.service -n 300 --no-pager | grep -E 'Waiter|Firebase'
~~~

## Local checks

The debug package uses in.hiremathwebstudio.poswaiter.dev and http://127.0.0.1:18080/api. Use adb reverse tcp:18080 tcp:18080 with the local backend on port 18080. The Android project uses Gradle 8.10.2, JDK 21 and SDK 35. For signed upgrades provide WAITER_KEYSTORE and WAITER_KEY_PASSWORD to Gradle, use the same alias waiter and increase versionCode. Run assembleDebug and assembleRelease from the Android project. The Playwright waiter tests use a simulated native bridge. PostgreSQL tests require the local POS, PostgreSQL and project test environment.

~~~powershell
Set-Location D:\POS\restaurant-pos-new
$env:TEST_API_URL = 'http://127.0.0.1:18080/api'
npm run test:integration
npm run test:ui -- waiter.spec.mjs
~~~
