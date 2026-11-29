'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import { openTool, validateReading, formatReading, type FieldReading, type FieldToolKind } from '@lrp/field-tools';
import { Button } from '@/components/ui/button';
import { db } from '@/lib/db';
import { dbhText, FIELD_TOOL_LABELS, readingMetadata, type DbhUnit } from '@/lib/2026-10-27_field-readings';
import { createFieldToolDraft } from '@/services/2026-10-27_field-tool-draft';
import type { Assessment } from '@/types/traq';

interface Props {
  assessment: Assessment;
  onReading: (reading: FieldReading, expectedAssessmentId: string) => void;
  onUseDbh: (readingId: string, unit: DbhUnit) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function FieldToolbox({ assessment, onReading, onUseDbh, onBusyChange }: Props) {
  const router = useRouter();
  const settings = useLiveQuery(() => db.settings.get('default'), []);
  const [chosenUnit, setChosenUnit] = useState<DbhUnit>();
  const unit = chosenUnit || settings?.defaultUnits.diameter || 'in';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController | null>(null);
  const latest = useRef({ assessment, onReading, onBusyChange });
  useEffect(() => { latest.current = { assessment, onReading, onBusyChange }; }, [assessment, onReading, onBusyChange]);
  useEffect(() => () => { active.current?.abort(); }, [assessment.id]);
  const readonly = assessment.status === 'complete';

  const capture = async (kind: FieldToolKind) => {
    if (active.current || readonly) return;
    const controller = new AbortController(), ownerId = assessment.id;
    active.current = controller; setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    try {
      const result = await openTool(kind, { title: `${FIELD_TOOL_LABELS[kind]} — ${assessment.header.treeNo || 'this tree'}`,
        signal: controller.signal, units: unit === 'in' ? 'imperial' : 'metric' });
      if (!result || controller.signal.aborted) return;
      if (latest.current.assessment.id !== ownerId || latest.current.assessment.status !== 'draft')
        throw new Error('The assessment changed during capture. No saved readings were replaced.');
      latest.current.onReading(validateReading(result, kind), ownerId);
      setNotice('Reading added to this assessment. Use Save to confirm local storage.');
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The tool could not complete.'); }
    finally { if (active.current === controller) active.current = null; setBusy(false); latest.current.onBusyChange?.(false); }
  };

  const fork = async () => {
    setBusy(true); setError('');
    try {
      const draft = await createFieldToolDraft(assessment.id);
      router.push(`/assessment/edit?id=${encodeURIComponent(draft.id)}`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'The draft could not be created.'); }
    finally { setBusy(false); }
  };

  return <details className="mb-6 rounded-lg border bg-card p-4" data-testid="field-toolbox">
    <summary className="cursor-pointer font-semibold">Field toolbox · {assessment.fieldReadings?.length || 0} readings</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">Measure, level, heading, GPS elevation and DBH. Readings keep their units, method and accuracy. Device readings are estimates; verify for the intended use.</p>
      {readonly ? <div className="space-y-2">
        <p>Completed assessment: readings are read-only. Create a separate draft to record or apply new measurements.</p>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void fork()}>Create draft for field readings</Button>
      </div> : <div className="flex flex-wrap gap-2">
        {(Object.keys(FIELD_TOOL_LABELS) as FieldToolKind[]).map(kind => <Button type="button" variant="outline" key={kind}
          disabled={busy} onClick={() => void capture(kind)}>{FIELD_TOOL_LABELS[kind]}</Button>)}
      </div>}
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {!!assessment.fieldReadings?.length && <label className="flex items-center gap-2 text-sm">DBH units
        <select aria-label="DBH application units" value={unit} onChange={event => setChosenUnit(event.target.value as DbhUnit)} className="rounded border bg-background px-2 py-1">
          <option value="in">Inches (in)</option><option value="cm">Centimetres (cm)</option><option value="m">Metres (m)</option>
        </select>
      </label>}
      <ul className="space-y-3" aria-label="Assessment field readings">
        {(assessment.fieldReadings || []).map(reading => {
          let summary: string, valid = true;
          try { summary = formatReading(reading, { units: unit === 'in' ? 'imperial' : 'metric' }); }
          catch { summary = 'Unsupported reading — original data retained in backup and exchange'; valid = false; }
          const applied = assessment.fieldReadingApplications?.filter(item => item.readingId === reading.id) || [];
          return <li key={reading.id} className="rounded border p-3 space-y-2">
            <p className="font-medium">{FIELD_TOOL_LABELS[reading.kind] || reading.kind}: {summary}</p>
            <p className="text-sm">{reading.estimated ? 'Estimated' : 'Recorded'} · {reading.capturedAt}</p>
            <details><summary className="cursor-pointer text-sm">Method, reference and accuracy</summary>
              <ul className="mt-2 space-y-1 text-sm break-words">{readingMetadata(reading).map((item, index) => <li key={index}>{item}</li>)}</ul>
            </details>
            {valid && reading.kind === 'dbh' && !readonly && <div className="space-y-1">
              <p className="text-sm">DBH field: {assessment.header.dbh || '(blank)'} → {dbhText(reading, unit)}</p>
              <Button type="button" variant="outline" disabled={busy} onClick={() => {
                try { onUseDbh(reading.id, unit); setError(''); setNotice('DBH applied with units. The reading and previous DBH text are retained.'); }
                catch (failure) { setError(failure instanceof Error ? failure.message : 'DBH was not changed.'); }
              }}>Use DBH: {dbhText(reading, unit)}</Button>
            </div>}
            {applied.map((item, index) => <p key={index} className="text-xs text-muted-foreground">Applied {item.value} at {item.appliedAt}; replaced {item.previousValue || '(blank)'}</p>)}
          </li>;
        })}
      </ul>
    </div>
  </details>;
}
