import test from 'node:test';
import assert from 'node:assert/strict';
import { createReading, createDbhReading, validateReading, formatReading, DEFAULT_DBH_HEIGHT_M } from '../2026-10-27_core.js';
test('54 inches and circumference convert without rounding the saved values', () => {
  assert.equal(DEFAULT_DBH_HEIGHT_M, 54 * 0.0254);
  const r = createDbhReading({ inputMode: 'circumference', inputValueM: Math.PI * 0.254, heightConfirmed: true });
  assert.equal(r.value, 0.254); assert.equal(r.details.diameterM, r.value); assert.equal(r.estimated, false);
  assert.match(formatReading(r, { units: 'imperial' }), /10 in/); assert.match(formatReading(r), /measured circumference/);
});
test('diameter-derived circumference is labeled circle-equivalent, and AR provenance remains estimated', () => {
  const source = createReading('measure', 0.4, { method: 'arkit-raycast', estimated: true, details: { sessionId: 'synthetic' } });
  const r = createDbhReading({ inputMode: 'diameter', inputValueM: 0.4, diameterReading: source, heightConfirmed: true });
  assert.equal(r.details.circumferenceM, 0.4 * Math.PI); assert.equal(r.estimated, true);
  assert.match(formatReading(r), /circle-equivalent circumference/);
  assert.throws(() => validateReading({ ...r, estimated: false }), /estimate/);
});
test('DBH requires confirmed height and rejects contradictory measurement evidence', () => {
  const base = { inputMode: 'circumference', inputValueM: 1, heightConfirmed: true };
  assert.throws(() => createDbhReading({ ...base, heightConfirmed: false }), /confirmed/);
  assert.throws(() => createDbhReading({ ...base, heightReference: 'custom' }), /Explain/);
  assert.throws(() => createDbhReading({ ...base, heightReading: createReading('measure', 2) }), /height/);
  const r = createDbhReading({ ...base, heightReading: createReading('measure', DEFAULT_DBH_HEIGHT_M) });
  assert.equal(r.details.heightReading.value, DEFAULT_DBH_HEIGHT_M);
  assert.throws(() => validateReading({ ...r, value: r.value * 2 }), /conversion/);
});
test('zero level and negative elevation stay valid while unsupported values are rejected', () => {
  assert.equal(validateReading(createReading('level', 0)).value, 0);
  assert.equal(validateReading(createReading('elevation', -10)).value, -10);
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => createReading('measure', value));
  assert.throws(() => createReading('measure', 0)); assert.throws(() => createReading('compass', 360));
  assert.throws(() => createReading('level', 2, { method: 'arkit-raycast' }), /method/);
  assert.throws(() => validateReading({ ...createReading('measure', 1), unit: 'ft' }), /unit/);
});
test('unknown metadata round-trips intact and rejected metadata is never silently truncated', () => {
  const r = createReading('measure', 2, { details: { future: { values: [0, false, null, ''] } } });
  r.futureRoot = { version: 2 }; const copy = validateReading(r); copy.details.future.values.push(3);
  assert.equal(r.details.future.values.length, 4); assert.deepEqual(validateReading(r).futureRoot, { version: 2 });
  assert.throws(() => createReading('measure', 2, { details: { bad: undefined } }), /lossless/);
  assert.throws(() => createReading('measure', 2, { details: { huge: 'x'.repeat(66000) } }), /64 KiB/);
});
test('sensor reference and accuracy stay visible in readable output', () => {
  const compass = createReading('compass', 120, { method: 'core-location-heading', estimated: true, details: { reference: 'true', headingAccuracyDeg: 3 } });
  const elevation = createReading('elevation', 210, { method: 'core-location-altitude', estimated: true, details: { verticalAccuracyM: 8, reference: 'mean-sea-level' } });
  assert.match(formatReading(compass), /true/); assert.match(formatReading(elevation), /±8 m/);
  assert.throws(() => validateReading({ ...compass, estimated: false }), /estimates/);
});
test('Android sensor and ARCore methods validate per-kind and enforce estimate provenance', () => {
  const level = createReading('level', 12.5, { method: 'android-sensor-level', estimated: true, details: { axis: 'long-edge', reference: 'gravity', rawDegrees: 12.5, referenceZeroDeg: 0 } });
  const compass = createReading('compass', 245, { method: 'android-sensor-heading', estimated: true, details: { reference: 'true', headingAccuracyDeg: 5, deviceAxis: 'screen-top', declinationDeg: -11.2 } });
  const elevation = createReading('elevation', 152.4, { method: 'android-location-altitude', estimated: true, details: { verticalAccuracyM: 6.5, horizontalAccuracyM: 4.2, reference: 'wgs84-ellipsoid' } });
  const measure = createReading('measure', 1.85, { method: 'arcore-raycast', estimated: true, details: { sessionId: 'arcore-test', endpoints: [], dimension: 'straight-line', purpose: 'distance', tracking: 'normal', circumferenceMeasured: false } });
  assert.equal(validateReading(level, 'level').method, 'android-sensor-level');
  assert.equal(validateReading(compass, 'compass').method, 'android-sensor-heading');
  assert.equal(validateReading(elevation, 'elevation').method, 'android-location-altitude');
  assert.equal(validateReading(measure, 'measure').method, 'arcore-raycast');
  assert.match(formatReading(compass), /true/);
  assert.match(formatReading(elevation), /±6\.5 m/);
  const dbh = createDbhReading({ inputMode: 'diameter', inputValueM: 0.45, diameterReading: measure.value === 0.45 ? measure : createReading('measure', 0.45, { method: 'arcore-raycast', estimated: true }), heightConfirmed: true });
  assert.equal(dbh.estimated, true);
  for (const reading of [level, compass, elevation, measure]) {
    assert.throws(() => validateReading({ ...reading, estimated: false }), /estimate/);
  }
  assert.throws(() => createReading('level', 10, { method: 'arcore-raycast' }), /method/);
  assert.throws(() => createReading('measure', 2, { method: 'android-sensor-level' }), /method/);
  assert.throws(() => createReading('compass', 90, { method: 'android-location-altitude' }), /method/);
  assert.throws(() => createReading('elevation', 100, { method: 'android-sensor-heading' }), /method/);
});
