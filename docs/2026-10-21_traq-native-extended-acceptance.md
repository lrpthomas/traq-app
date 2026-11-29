# TRAQ extended native acceptance — 2026-10-21

**PASS: native backup export, duplicate restore, additive restore, malformed-backup rejection, restored-record restart, and report export.** The UTC initial-date defect remains open. This extends `2026-10-21_traq-native-acceptance.md`; it does not replace its earlier evidence or certify production readiness.

## Scope and device

- Actual installed Android APK on `emulator-5554`, package `com.traq.app`, activity `.MainActivity`, native WebView `https://localhost/`, Capacitor platform `android`.
- Same dated APK as the original receipt: `android/app/build/outputs/apk/debug/2026-10-21_traq-android-debug.apk`, SHA-256 `232135193af89204139e41ea0cc5e3d645ea81e0eac0fb409a5ca83ca6e9d090`. No rebuild, reinstall, or product source change during this extension.
- Only emulator-5554 was targeted. Wi-Fi and mobile data remained disabled (`wifi_on=0`, `mobile_data=0`). Parent owns emulator-5556 and Forms source/retest. No host network changes.
- Actual Android file/share pickers were exercised. WebView control interaction used the existing dated probe helper, without application storage injection, mocked native bridges, or browser substitution. Final IndexedDB inspection was read-only.

## Observed gates

1. **PASS — backup export:** Settings → Download Backup opened the actual Android share sheet with `Sharing 1 file` and `2026-10-22_traq-assessment-backup.json`. Dismissed with Back; no app/recipient selected and nothing sent. Evidence: `2026-10-21_traq-native-backup-picker.xml`. The UTC filename date is recorded as observed.
2. **PASS — duplicate restore:** Copied this native-generated backup from the app's export cache into a dated synthetic local fixture and Android Downloads. Selected it using the real Android file picker. UI reported `Restored 0 assessments. Skipped 2 already present.` Evidence: `2026-10-21_traq-native-restore-duplicates.json` and restore picker XML files.
3. **PASS — additive restore:** Created a separate backup fixture containing one synthetic clone with a new UUID and client/tree markers. Selected it with the real Android file picker. UI reported `Restored 1 assessments. Skipped 0 already present.` Restored ID: `8b6c8edb-1abd-418f-af0c-0986ae1d0315`; client `SYNTHETIC-TRAQ-RESTORE-2026-10-21`. Evidence: `2026-10-21_traq-native-additive-restored.json`.
4. **PASS — malformed rejection:** Selected a deliberately truncated, synthetic JSON backup through the real picker. UI reported `Restore failed. Check that this is a complete TRAQ backup. No records were imported.` Evidence: `2026-10-21_traq-native-malformed-rejected.json`.
5. **PASS — restart and preservation:** Force-stopped and relaunched TRAQ. The list showed exactly three records, including the restored assessment. Read-only inspection compared both pre-existing records against the native-generated pre-restore backup, including ISO timestamps: both were exactly unchanged. Evidence: `2026-10-21_traq-native-restored-relaunch.json`, `2026-10-21_traq-native-final-records_v2.json`, and `2026-10-21_traq-native-preservation-validation.json`.
6. **PASS — generated report:** Original synthetic assessment → Export → Generate Report opened the actual Android share sheet for `TRAQ-Report-SYNTHETIC_TREE-2026-10-21.pdf`. Dismissed without sending. Evidence: `2026-10-21_traq-native-report-picker.xml`.
7. **PASS — native PDF contents:** Pulled only the generated synthetic PDFs from this app's export cache. The two-page filled TRAQ form contains AcroForm values Client `SYNTHETIC-TRAQ-2026-10-21`, Date `2026-10-21`, Tree species `SYNTHETIC TREE`, Height `21 ft`. The four-page generated report contains these same selected values as text. PDFs and hashes are retained in `2026-10-21_traq-native-pdf-validation.json`. PDF visual/layout coverage and every assessment field are not certified by this content check.

## Open defect

New-assessment date initially defaults to the UTC date. The original native run observed `2026-10-22` while Los Angeles local time was October 21 at 20:07. Current source confirms `src/hooks/useAssessment.ts:34` uses `now.toISOString().split('T')[0]`; time uses the local clock. Explicitly entering October 21 persists correctly and exports as October 21. This differs from the separate Forms detail-rendering defect being fixed by parent. TRAQ source was left untouched for parent review. Backup filenames also use the observed UTC day.

## Evidence handling and limits

The first read-only preservation assertion failed because CDP serialized JavaScript Date values as `{}`. The only differences were `createdAt` and `updatedAt` serialization. The first snapshot and explanation remain in `2026-10-21_traq-native-final-records.json` and `2026-10-21_traq-native-probe-date-serialization.txt`. Repeating read-only inspection with JSON serialization preserved ISO dates and passed exact comparison. This was a probe issue, not observed data loss.

No app data was cleared, no package uninstalled, and the pre-existing `NATIVE-SYN-1` assessment was neither edited nor deleted. Three synthetic assessments and the dated synthetic fixture files remain for review. No Forms or TORQ source changed. No login, company data, cloud API, GPS/camera acquisition, Bluetooth/ECU operation, external job, account/signing action, or publication occurred. No screenshots were taken and no FLAG_SECURE protection was changed. Attachment backup, interrupted imports, physical devices, and iOS runtime are outside this receipt.

Release state and the final filtered runtime log are recorded separately in `2026-10-21_traq-native-emulator-handoff.json` and `2026-10-21_traq-native-extended-runtime.log`.
