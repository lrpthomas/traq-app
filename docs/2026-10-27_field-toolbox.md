# TRAQ field toolbox — 2026-10-27

The assessment's **Field toolbox** opens Measure, Level, Compass, Elevation and DBH tape through the shared `@lrp/field-tools` package. A capture must return a valid reading before it is appended to the assessment. Cancellation, unavailable hardware and invalid data leave existing readings and form values unchanged. Moving to another assessment aborts an open tool.

## Data and application rules

- `assessment.fieldReadings` stores complete versioned readings, SI values, time, method, estimated flag, north/ground/height references, accuracy and unknown JSON metadata. Readings are append-only. The ordinary autosave/Save path persists them and retains existing conflict/recovery behavior.
- **Use DBH** explicitly applies a recorded diameter to `header.dbh`. Units default to the existing diameter preference and can be changed to inches, centimetres or metres. `fieldReadingApplications` retains the reading ID, exact applied text, display unit, previous DBH text and application time. Merely recording DBH does not replace the field.
- The shared DBH tool requires height/reference confirmation. The default is 54 in / 1.3716 m above the uphill reference. Circumference divided by pi yields a diameter; a camera diameter is only an estimate, not a measured wrap around the hidden trunk.
- Completed assessments expose readings as read-only. **Create draft for field readings** copies the current durable assessment and all photos transactionally, gives the assessment/photos new IDs and retains source provenance. It never changes the original or copies a Canopy account/project link. Include a new draft in Canopy explicitly as with any new local assessment.
- Backup/restore and Canopy exchange retain the complete reading objects and application history. Both the filled ISA form and generated report append readable readings and an embedded `field-readings.json` containing exact metadata. The original ISA form's DBH field contains only the explicit applied text.

## Validation

Executed locally with synthetic data and no hosted writes:

- `npm run test:run`: 276 tests in 21 files passed, including 14 new toolbox tests.
- `npm run lint -- --max-warnings=0`: passed.
- `npm run build` and `npm run build:native`: passed, including TypeScript.
- `npx playwright test --config 2026-10-27_playwright-field-tools.config.ts`: passed. The browser checks all five tools, confirmation/cancellation, explicit units, true-north metadata, synthetic GPS vertical accuracy, local reload, both actual PDF formats and backup/restore into a clean browser context. All nonlocal traffic was blocked. The mobile screenshot was visually inspected.

## Native acceptance still required

The shared package/native wiring is maintained with the cross-app field-tools patch. A successful web build does not prove that Apple SDK compilation, permissions or physical measurements work. On the Mac/iPhone, verify the unsigned build, installed plugin availability, denied permissions, camera raycast endpoint behavior, magnetic/true heading references, elevation vertical accuracy, sensor freshness, background/cancel cleanup and comparison with a physical tape/level. Keep AR measurements labelled as estimates. No signing, store upload, hosted deployment or real company records are part of this local validation.
