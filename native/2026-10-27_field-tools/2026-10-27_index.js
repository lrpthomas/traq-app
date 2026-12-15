import { Capacitor, registerPlugin } from '@capacitor/core';
import { createReading, createDbhReading, validateReading, formatReading, FIELD_TOOL_KINDS, DEFAULT_DBH_HEIGHT_M } from './2026-10-27_core.js';
export { createReading, createDbhReading, validateReading, formatReading, FIELD_TOOL_KINDS, DEFAULT_DBH_HEIGHT_M };
const Native = registerPlugin('LRPFieldTools');
let active = false;
const labels = { measure: 'Measure', level: 'Level', compass: 'Compass', elevation: 'Elevation', dbh: 'DBH tape' };
const scales = { m: 1, cm: 0.01, ft: 0.3048, in: 0.0254, deg: 1 };
const element = (tag, text) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; return el; };

/** One explicit capture dialog. A returned reading is not an application save. */
export async function openTool(kind, options = {}) {
  if (!FIELD_TOOL_KINDS.includes(kind)) throw Error('Unknown field tool.');
  if (options.signal?.aborted) return null;
  if (active) throw Error('Close the current field tool before opening another.');
  if (typeof document === 'undefined') throw Error('Open field tools in the app.');
  if (options.initial) validateReading(options.initial, kind);
  active = true;
  return new Promise((resolve, reject) => {
    let closed = false, candidate = null, heightReading, diameterReading, stopSensor = () => {}, nativeBusy = false, sensorGeneration = 0;
    const previousFocus = document.activeElement;
    const root = element('div'); root.dataset.lrpFieldTool = kind;
    Object.assign(root.style, { position: 'fixed', inset: '0', background: '#000a', zIndex: '2147483600', display: 'grid', placeItems: 'center', padding: '12px', boxSizing: 'border-box' });
    const dialog = element('section'); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    Object.assign(dialog.style, { width: 'min(560px,100%)', maxHeight: '90dvh', overflow: 'auto', background: '#11202c', color: '#f4f8fc', padding: '20px', borderRadius: '16px', font: '16px system-ui', boxSizing: 'border-box', boxShadow: '0 10px 70px #0008' });
    const heading = element('h2', options.title || labels[kind]); heading.id = 'lrp-field-tool-title'; dialog.setAttribute('aria-labelledby', heading.id);
    const status = element('p'); status.setAttribute('role', 'status'); status.style.whiteSpace = 'pre-line';
    const button = (text, action) => { const b = element('button', text); b.type = 'button'; Object.assign(b.style, { padding: '12px', margin: '5px 5px 5px 0', minHeight: '44px', borderRadius: '7px', border: '1px solid #719bb4', background: '#18384b', color: '#fff', cursor: 'pointer', font: 'inherit' }); b.onclick = action; return b; };
    const field = (title, control) => { const label = element('label', title); label.style.display = 'grid'; label.style.gap = '5px'; label.style.margin = '12px 0'; Object.assign(control.style, { minHeight: '42px', padding: '7px', color: '#101820', background: '#fff', font: 'inherit', boxSizing: 'border-box', maxWidth: '100%' }); label.append(control); dialog.append(label); return control; };
    const choose = (values, selected) => { const select = element('select'); for (const [value, text] of values) { const option = element('option', text); option.value = value; select.append(option); } select.value = selected; return select; };
    const numeric = () => { const input = element('input'); input.type = 'number'; input.step = 'any'; input.inputMode = 'decimal'; return input; };
    const finish = reading => {
      if (closed) return; closed = true; sensorGeneration++; stopSensor();
      if (nativeBusy) Native.cancelCapture().catch(() => {});
      options.signal?.removeEventListener('abort', aborted); document.removeEventListener('keydown', keydown, true); document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', aborted);
      root.remove(); active = false; if (previousFocus?.isConnected) previousFocus.focus?.(); resolve(reading);
    };
    const aborted = () => finish(null);
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
      if (event.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll('button,input,select,textarea')].filter(el => !el.disabled && el.offsetParent !== null);
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    const hidden = () => { if (document.hidden) finish(null); };
    document.addEventListener('keydown', keydown, true); document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', aborted);
    options.signal?.addEventListener('abort', aborted, { once: true });
    dialog.append(heading);
    if (options.initial) dialog.append(element('p', 'Previous: ' + formatReading(options.initial, options)));
    const nativeAvailable = (Capacitor.getPlatform() === 'ios' || Capacitor.getPlatform() === 'android') && Capacitor.isPluginAvailable('LRPFieldTools');
    const nativeCapture = async (toolKind, purpose) => {
      if (nativeBusy || closed) return null;
      nativeBusy = true; stopSensor(); status.textContent = 'Native capture opened. Record explicitly to return a reading.';
      try {
        const result = await Native.capture({ kind: toolKind, ...(purpose ? { purpose } : {}) });
        return closed || !result?.reading ? null : validateReading(result.reading, toolKind);
      } catch (error) { if (!closed) status.textContent = error.message || 'Native capture was unavailable.'; return null; }
      finally { nativeBusy = false; }
    };
    const manual = numeric();
    const units = choose((['level', 'compass'].includes(kind) ? ['deg'] : ['m', 'cm', 'ft', 'in']).map(value => [value, value]), ['level', 'compass'].includes(kind) ? 'deg' : kind === 'dbh' ? (options.units === 'imperial' ? 'in' : 'cm') : options.units === 'imperial' ? 'ft' : 'm');
    const notes = element('textarea'); notes.maxLength = 2000; notes.rows = 2;
    let mode, height, heightUnit, reference, confirmed;
    if (kind === 'dbh') {
      dialog.append(element('p', '1. Establish the measurement point. Default: 54 in (4.5 ft) above the uphill ground reference. Record an appropriate alternate height/reference for leaning, forked or deformed trunks.'));
      height = field('Measurement height', numeric()); heightUnit = field('Height unit', choose([['in', 'in'], ['m', 'm'], ['cm', 'cm'], ['ft', 'ft']], 'in'));
      height.value = '54';
      reference = field('Ground reference', choose([['uphill-ground', 'Uphill ground reference'], ['custom', 'Custom reference — explain in notes']], 'uphill-ground'));
      confirmed = element('input'); confirmed.type = 'checkbox'; field('I checked the measurement height and reference on this tree', confirmed);
      const changePoint = () => { confirmed.checked = false; heightReading = undefined; diameterReading = undefined; manual.value = ''; candidate = null; status.textContent = 'Measurement point changed. Capture or enter the trunk measurement again at this point.'; };
      height.oninput = heightUnit.onchange = reference.onchange = changePoint;
      if (nativeAvailable) dialog.append(button('Camera: check height from ground', async () => {
        const reading = await nativeCapture('measure', 'height'); if (!reading || closed) return;
        changePoint(); heightReading = reading; height.value = String(reading.value / scales[heightUnit.value]); confirmed.checked = false;
        status.textContent = 'Estimated vertical height captured. Check the point on the trunk, then confirm its height/reference.';
      }));
      dialog.append(element('p', '2. Enter a tape circumference or diameter at that point. Circumference ÷ π gives diameter. Camera edge-to-edge distance is only an estimate; the hidden back of the trunk is not measured.'));
      mode = field('Measured input', choose([['circumference', 'Circumference — tape around trunk'], ['diameter', 'Diameter — across trunk']], 'circumference'));
      mode.onchange = () => { diameterReading = undefined; manual.value = ''; candidate = null; };
      if (nativeAvailable) dialog.append(button('Camera: estimate diameter at this height', async () => {
        const reading = await nativeCapture('measure', 'diameter'); if (!reading || closed) return;
        diameterReading = reading; mode.value = 'diameter'; manual.value = String(reading.value / scales[units.value]);
        status.textContent = 'AR edge-to-edge estimate. Compare with a physical tape when accuracy matters.';
      }));
    } else {
      const help = { measure: 'Use two camera endpoints on a supported device, or enter a measured distance. Camera results are estimates.', level: 'Place the phone along the surface. Device readings are estimates; saved values include the axis and reference.', compass: 'Heading depends on its north reference. Metal and electrical equipment can disturb a magnetic reading.', elevation: 'GPS elevation includes vertical uncertainty. It is not tree height or elevation relative to this tree.' };
      dialog.append(element('p', help[kind]));
      const capture = button(nativeAvailable ? (kind === 'measure' ? 'Open camera tape' : 'Open device ' + labels[kind].toLowerCase()) : 'Read browser sensor', async () => {
        if (nativeAvailable) {
          const reading = await nativeCapture(kind); if (!reading || closed) return;
          candidate = reading; manual.value = String(reading.value / scales[units.value]); status.textContent = formatReading(reading, options); return;
        }
        stopSensor(); candidate = null; const attempt = ++sensorGeneration;
        if (kind === 'measure') { status.textContent = 'Camera AR capture requires a native build on supported hardware. Manual entry is available here.'; return; }
        if (kind === 'elevation') {
          if (!navigator.geolocation) { status.textContent = 'Location is unavailable. Enter a measured elevation manually.'; return; }
          let canceled = false; stopSensor = () => { canceled = true; };
          status.textContent = 'Requesting GPS elevation…';
          navigator.geolocation.getCurrentPosition(position => {
            if (closed || canceled || attempt !== sensorGeneration || document.hidden) return;
            const c = position.coords;
            if (!Number.isFinite(c.altitude) || !Number.isFinite(c.altitudeAccuracy) || c.altitudeAccuracy < 0 || Date.now() - position.timestamp > 15000) { status.textContent = 'No current altitude with usable vertical accuracy. Nothing recorded.'; return; }
            candidate = createReading(kind, c.altitude, { method: 'browser-geolocation', estimated: true, capturedAt: new Date(position.timestamp).toISOString(), details: { verticalAccuracyM: c.altitudeAccuracy, reference: 'browser-altitude-datum' } });
            manual.value = String(candidate.value / scales[units.value]); status.textContent = formatReading(candidate, options);
          }, error => { if (!closed && !canceled) status.textContent = error.message || 'Location denied or unavailable.'; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
          return;
        }
        const Orientation = window.DeviceOrientationEvent;
        if (!Orientation) { status.textContent = 'Orientation sensor unavailable. Enter a measured value manually.'; return; }
        try { if (typeof Orientation.requestPermission === 'function' && await Orientation.requestPermission() !== 'granted') throw Error('Motion/orientation permission was denied.'); }
        catch (error) { status.textContent = error.message; return; }
        if (closed || attempt !== sensorGeneration || document.hidden) return;
        let timeout;
        const receive = event => {
          if (closed || attempt !== sensorGeneration || document.hidden) return;
          let reading;
          if (kind === 'compass') {
            if (!Number.isFinite(event.webkitCompassHeading) || !Number.isFinite(event.webkitCompassAccuracy) || event.webkitCompassAccuracy < 0) { status.textContent = 'This browser does not provide a calibrated compass reference. Manual entry remains available.'; return; }
            reading = createReading(kind, (event.webkitCompassHeading + 360) % 360, { method: 'device-orientation', estimated: true, details: { reference: 'magnetic', headingAccuracyDeg: event.webkitCompassAccuracy } });
          } else {
            if (!Number.isFinite(event.beta)) return;
            // Physical long-edge inclination from DeviceOrientation's intrinsic Z-X-Y convention.
            const x = event.beta * Math.PI / 180;
            const degrees = Math.asin(Math.max(-1, Math.min(1, Math.sin(x)))) * 180 / Math.PI;
            reading = createReading(kind, degrees, { method: 'device-orientation', estimated: true, details: { axis: 'long-edge', reference: 'gravity', rawDegrees: degrees, referenceZeroDeg: 0 } });
          }
          candidate = reading; manual.value = String(reading.value); status.textContent = formatReading(reading, options); clearTimeout(timeout);
        };
        window.addEventListener('deviceorientation', receive);
        timeout = setTimeout(() => { if (!closed && !candidate) status.textContent = 'No sensor reading received. Check permission or enter a value manually.'; }, 6000);
        stopSensor = () => { window.removeEventListener('deviceorientation', receive); clearTimeout(timeout); };
      });
      if (kind === 'measure' && !nativeAvailable) capture.textContent = 'Camera tape availability';
      dialog.append(capture);
    }
    field(kind === 'dbh' ? 'Circumference or diameter value' : 'Measured value', manual); field('Value unit', units);
    const invalidate = () => { sensorGeneration++; candidate = null; diameterReading = undefined; stopSensor(); status.textContent = 'Manual entry. The app will retain that method.'; };
    manual.oninput = invalidate;
    units.onchange = () => { manual.value = ''; invalidate(); };
    let north;
    if (kind === 'compass') north = field('Manual north reference', choose([['magnetic', 'Magnetic north'], ['true', 'True north'], ['unspecified', 'Reference not known']], 'unspecified'));
    field('Notes', notes);
    dialog.append(status, button('Use reading', () => {
      try {
        if (nativeBusy) throw Error('Finish or cancel native capture first.');
        if (!manual.value.trim() || !Number.isFinite(Number(manual.value))) throw Error('Enter or capture a finite measured value.');
        let reading;
        if (kind === 'dbh') {
          if (!height.value.trim()) throw Error('Enter the measurement height.');
          reading = createDbhReading({ inputMode: mode.value, inputValueM: Number(manual.value) * scales[units.value], measurementHeightM: Number(height.value) * scales[heightUnit.value], heightReference: reference.value, heightConfirmed: confirmed.checked, notes: notes.value, heightReading, diameterReading });
        } else if (candidate) {
          if (['device-orientation', 'browser-geolocation'].includes(candidate.method) && Date.now() - Date.parse(candidate.capturedAt) > (kind === 'elevation' ? 15000 : 3000)) throw Error('Sensor reading is stale. Read it again.');
          reading = validateReading({ ...candidate, details: { ...candidate.details, notes: notes.value } }, kind);
        } else reading = createReading(kind, Number(manual.value) * scales[units.value], { details: { notes: notes.value, ...(north ? { reference: north.value } : {}) } });
        finish(reading);
      } catch (error) { status.textContent = error.message; }
    }), button('Cancel', () => finish(null)));
    root.append(dialog); document.body.append(root); dialog.querySelector('button,input,select')?.focus();
    if (options.signal?.aborted) finish(null);
    // Keep Promise rejection available only for unexpected setup failures, never silent capture coercion.
    void reject;
  });
}
