# POS Print Bridge for Windows

This bridge serves IMS-POS on port 17779. The original IMS bridge can continue using port 17777.

1. Use Extract All, open the extracted folder, then run Install.cmd. The POS icon appears in the notification area and POS Print Bridge is listed in Windows Installed apps.
2. The Bridge key window opens automatically. Select Copy, then add the POS website to allowed websites if needed. If you close the window, click the POS Print Bridge tray icon to reopen it.
3. In IMS-POS Utility Settings, paste the key and select Check POS bridge.
4. Assign installed Windows printer names to KOT categories or bills. Empty assignments use the Windows default printer. For mobile and background printing, the property owner selects Set this PC as branch print PC. After pairing, prints continue while Windows is signed in even with the POS tab closed.

To upgrade, run Install.cmd from the extracted ZIP. The installer closes the old bridge before replacing it. To uninstall, right-click the POS Print Bridge tray icon and choose Uninstall POS Print Bridge, use Windows Settings → Apps → Installed apps, or run Install.cmd -Uninstall from the extracted ZIP. The uninstall removes the app and automatic startup entry, while retaining the saved pairing key and logs in Local AppData.
