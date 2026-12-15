export const FIELD_TOOL_KINDS = Object.freeze(['measure', 'level', 'compass', 'elevation', 'dbh']);
export const DEFAULT_DBH_HEIGHT_M = 1.3716;
const METHODS = ['manual', 'arkit-raycast', 'arcore-raycast', 'core-motion', 'android-sensor-level', 'core-location-heading', 'android-sensor-heading', 'core-location-altitude', 'android-location-altitude', 'device-orientation', 'browser-geolocation', 'dbh-circumference', 'dbh-diameter'];
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function json(value, depth = 0) {
  if (depth > 16) throw Error('Reading metadata is too deeply nested.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || finite(value)) return;
  if (Array.isArray(value)) { for (const item of value) json(item, depth + 1); return; }
  if (plain(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    for (const item of Object.values(value)) json(item, depth + 1); return;
  }
  throw Error('Reading must contain lossless JSON values.');
}
export function validateReading(value, expectedKind) {
  json(value);
  if (!plain(value) || value.schemaVersion !== 1 || !FIELD_TOOL_KINDS.includes(value.kind) || (expectedKind && value.kind !== expectedKind)) throw Error('Unsupported field reading type or version.');
  if (typeof value.id !== 'string' || !value.id || value.id.length > 200 || typeof value.capturedAt !== 'string' || !Number.isFinite(Date.parse(value.capturedAt))) throw Error('Reading identity and timestamp are required.');
  if (!finite(value.value) || !METHODS.includes(value.method) || typeof value.estimated !== 'boolean' || !plain(value.details)) throw Error('Reading value, method and metadata are required.');
  const methods = { measure: ['manual', 'arkit-raycast', 'arcore-raycast'], level: ['manual', 'core-motion', 'device-orientation', 'android-sensor-level'], compass: ['manual', 'core-location-heading', 'device-orientation', 'android-sensor-heading'], elevation: ['manual', 'core-location-altitude', 'browser-geolocation', 'android-location-altitude'], dbh: ['dbh-circumference', 'dbh-diameter'] };
  if (!methods[value.kind].includes(value.method)) throw Error('Capture method does not match the field tool.');
  const units = ['level', 'compass'].includes(value.kind) ? 'deg' : 'm';
  if (value.unit !== units) throw Error('Reading canonical unit does not match its tool.');
  const ranges = { measure: [0, 10000], level: [-180, 180], compass: [0, 360], elevation: [-1500, 30000], dbh: [0, 20] };
  const [low, high] = ranges[value.kind];
  if (value.value < low || value.value > high || (['measure', 'dbh'].includes(value.kind) && value.value === 0) || (value.kind === 'compass' && value.value === 360)) throw Error('Reading is outside the supported range.');
  if (value.method !== 'manual' && !value.estimated && value.kind !== 'dbh') throw Error('Device readings must be identified as estimates.');
  if (value.kind === 'dbh') {
    const d = value.details;
    if (!['circumference', 'diameter'].includes(d.inputMode) || !finite(d.inputValueM) || d.inputValueM <= 0 || !finite(d.measurementHeightM) || d.measurementHeightM <= 0 || d.measurementHeightM > 10 || d.heightConfirmed !== true || !['uphill-ground', 'custom'].includes(d.heightReference)) throw Error('DBH needs a confirmed height, ground reference and measured circumference or diameter.');
    const diameter = d.inputMode === 'circumference' ? d.inputValueM / Math.PI : d.inputValueM;
    const same = (a, b) => finite(a) && Math.abs(a - b) <= Math.max(1e-10, Math.abs(b) * 1e-9);
    if (!same(value.value, diameter) || !same(d.diameterM, diameter) || !same(d.circumferenceM, diameter * Math.PI)) throw Error('DBH conversion does not match its original reading.');
    if (value.method !== 'dbh-' + d.inputMode) throw Error('DBH method must match the original input.');
    for (const key of ['heightReading', 'diameterReading']) if (d[key] !== undefined) validateReading(d[key], 'measure');
    if (d.heightReading && !same(d.heightReading.value, d.measurementHeightM)) throw Error('Captured height does not match the DBH measurement height.');
    if (d.diameterReading && (d.inputMode !== 'diameter' || !same(d.diameterReading.value, d.inputValueM) || !value.estimated)) throw Error('AR diameter must remain an identified estimate.');
    if (d.notes !== undefined && (typeof d.notes !== 'string' || d.notes.length > 2000)) throw Error('DBH notes are too long.');
    if (d.heightReference === 'custom' && !d.notes?.trim()) throw Error('Explain the custom DBH reference in notes.');
  }
  if (new globalThis.TextEncoder().encode(JSON.stringify(value)).length > 65536) throw Error('Reading metadata exceeds 64 KiB; nothing was truncated.');
  return structuredClone(value);
}
export function createReading(kind, value, options = {}) {
  return validateReading({ schemaVersion: 1, id: options.id || crypto.randomUUID(), kind, value,
    unit: ['level', 'compass'].includes(kind) ? 'deg' : 'm', capturedAt: options.capturedAt || new Date().toISOString(),
    method: options.method || 'manual', estimated: options.estimated ?? (options.method !== undefined && options.method !== 'manual'), details: options.details || {} });
}
export function createDbhReading(options) {
  const { inputMode, inputValueM, heightConfirmed, heightReading, diameterReading } = options;
  const diameterM = inputMode === 'circumference' ? inputValueM / Math.PI : inputValueM;
  const details = { inputMode, inputValueM, measurementHeightM: options.measurementHeightM ?? DEFAULT_DBH_HEIGHT_M,
    heightReference: options.heightReference || 'uphill-ground', heightConfirmed, notes: options.notes || '',
    diameterM, circumferenceM: diameterM * Math.PI, circumferenceBasis: inputMode === 'circumference' ? 'measured' : 'circle-equivalent',
    ...(heightReading ? { heightReading: validateReading(heightReading, 'measure') } : {}),
    ...(diameterReading ? { diameterReading: validateReading(diameterReading, 'measure') } : {}) };
  return createReading('dbh', diameterM, { method: 'dbh-' + inputMode, estimated: Boolean(diameterReading || options.estimated), details });
}
const n = value => Number(value.toFixed(3)).toLocaleString(undefined, { maximumFractionDigits: 3 });
export function formatReading(value, { units = 'metric' } = {}) {
  const r = validateReading(value), length = metres => units === 'imperial' ? n(metres / 0.3048) + ' ft' : n(metres) + ' m';
  let text = ['level', 'compass'].includes(r.kind) ? n(r.value) + '°' : length(r.value);
  if (r.kind === 'dbh') text = 'DBH ' + (units === 'imperial' ? n(r.value / 0.0254) + ' in' : n(r.value * 100) + ' cm') + (r.details.inputMode === 'diameter' ? ' · circle-equivalent circumference ' : ' · measured circumference ') + length(r.details.circumferenceM) + ' · height ' + length(r.details.measurementHeightM);
  if (r.kind === 'compass') text += ' ' + (r.details.reference || 'reference unspecified');
  if (r.kind === 'elevation' && finite(r.details.verticalAccuracyM)) text += ' ±' + length(r.details.verticalAccuracyM);
  return text + (r.estimated ? ' (estimate)' : '') + ' · ' + r.method;
}
