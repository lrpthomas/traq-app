# TRAQ actual Android emulator receipt — 2026-10-21

**Native create/save, force-stop/relaunch, autosaved-edit recovery, and PDF share invocation passed.** This is bounded emulator acceptance of a synthetic draft, not a complete tree-risk assessment or physical-device signoff.

Device: `emulator-5554`, exclusively released by parent; no commands targeted emulator-5556. Wi-Fi and mobile data disabled, with no host network changes. Used the existing dated APK `android/app/build/outputs/apk/debug/2026-10-21_traq-android-debug.apk`; SHA-256 `232135193af89204139e41ea0cc5e3d645ea81e0eac0fb409a5ca83ca6e9d090`. Installed with `adb install -r`, preserving app data. Package `com.traq.app`, activity `.MainActivity`, actual Android WebView `https://localhost/`.

1. PASS: native launch directly into local assessments with no login. The pre-existing synthetic record `NATIVE-SYN-1` was retained and never opened for editing or deleted.
2. PASS: created a separate assessment through **New Assessment**. A pause requested by parent interrupted this test while TORQ was repaired; the blank draft survived and was resumed by its own ID `618e2c1b-b72f-4e63-9eb7-f098c374ad3b`.
3. PASS: entered synthetic client `SYNTHETIC-TRAQ-2026-10-21`, fictional site `SYNTHETIC OFFLINE SITE - NOT A REAL ADDRESS`, tree number `SYN-TRAQ-20261021`, species `SYNTHETIC TREE`, DBH `12 in`, height `20 ft`, crown spread `10 ft`, assessor `SYNTHETIC ASSESSOR`, and selected date `2026-10-21`. Pressed **Save**.
4. PASS: changed height to **21 ft** without pressing Save again, waited for autosave, force-stopped/relaunched the native package, and reopened this same assessment. All entered values survived, including the autosaved **21 ft**. Evidence `2026-10-21_traq-native-filled.json` and `2026-10-21_traq-native-recovered.json`.
5. PASS: **Export → Fill TRAQ Form** generated a PDF and opened the actual Android `com.android.intentresolver` share sheet: **Sharing 1 file**, `TRAQ-SYNTHETIC_TREE-2026-10-21.pdf`. Dismissed with Back, selected no recipient/app, and sent nothing. Evidence `2026-10-21_traq-native-pdf-picker.xml`. This does not certify every filled PDF field or recipient delivery.

Test-harness note: Radix's Export menu responds to pointer-down, so a programmatic click alone did not open it. Repeating the actual WebView control's pointer-down event exposed the real menu; its real `Fill TRAQ Form` action then called the native share bridge. No application code or storage was injected or stubbed.

Date observation for follow-up: the new assessment initially defaulted to `2026-10-22` while the emulator's Los Angeles clock was October 21, 20:07. The fixture date was explicitly entered as October 21 and correctly retained. The initial default appears to use UTC; no source change was made.

All evidence is from the actual emulator APK, not the earlier browser acceptance. No source edits, data clears, uninstalls, login, cloud service, GPS acquisition, camera capture, Bluetooth/ECU activity, external job or publication occurred. No screenshots were taken and no FLAG_SECURE protection was disabled. Native share-sheet XML and actual WebView snapshots are retained. Both synthetic assessments remain for parent review.
