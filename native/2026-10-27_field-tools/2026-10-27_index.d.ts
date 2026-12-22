export type FieldToolKind = 'measure' | 'level' | 'compass' | 'elevation' | 'dbh';
export interface FieldReading {
  schemaVersion: 1;
  id: string;
  kind: FieldToolKind;
  value: number;
  unit: 'm' | 'deg';
  capturedAt: string;
  method:
    | 'manual'
    | 'arkit-raycast'
    | 'arcore-raycast'
    | 'core-motion'
    | 'android-sensor-level'
    | 'core-location-heading'
    | 'android-sensor-heading'
    | 'core-location-altitude'
    | 'android-location-altitude'
    | 'device-orientation'
    | 'browser-geolocation'
    | 'dbh-circumference'
    | 'dbh-diameter';
  estimated: boolean;
  details: Record<string, unknown>;
  [key: string]: unknown;
}
export interface FieldToolOptions {
  initial?: FieldReading;
  signal?: AbortSignal;
  title?: string;
  units?: 'metric' | 'imperial';
}
export const FIELD_TOOL_KINDS: readonly FieldToolKind[];
export const DEFAULT_DBH_HEIGHT_M: number;
export function validateReading(value: unknown, expectedKind?: FieldToolKind): FieldReading;
export function formatReading(value: unknown, options?: { units?: 'metric' | 'imperial' }): string;
export function openTool(kind: FieldToolKind, options?: FieldToolOptions): Promise<FieldReading | null>;
export function createReading(kind: FieldToolKind, value: number, options?: { method?: FieldReading['method']; estimated?: boolean; details?: Record<string, unknown>; capturedAt?: string; id?: string }): FieldReading;
export function createDbhReading(options: { inputMode: 'circumference' | 'diameter'; inputValueM: number; measurementHeightM?: number; heightReference?: 'uphill-ground' | 'custom'; heightConfirmed: boolean; notes?: string; heightReading?: FieldReading; diameterReading?: FieldReading; estimated?: boolean }): FieldReading;
