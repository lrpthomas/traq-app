import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createDbhReading, createReading } from '@lrp/field-tools';
import { db } from '@/lib/db';
import { useAssessment } from './useAssessment';

vi.mock('@/contexts/SyncContext', () => ({ useSync: () => ({ queueAssessment: vi.fn() }) }));
afterEach(async () => { await db.delete(); });

describe('field tools use the assessment save boundary', () => {
  it('retains concurrent form edits and durably saves reading, DBH units and application history together', async () => {
    await db.open();
    const { result } = renderHook(() => useAssessment());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const id = result.current.assessment!.id;
    const reading = createDbhReading({ inputMode: 'diameter', inputValueM: 0.6096, heightConfirmed: true });
    act(() => { result.current.updateField('notes', 'Edited while measuring'); result.current.addFieldReading(reading, id); });
    expect(result.current.assessment?.notes).toBe('Edited while measuring');
    act(() => result.current.useDbhReading(reading.id, 'in'));
    await act(async () => { expect(await result.current.save()).toBe(true); });
    const saved = await db.assessments.get(id);
    expect(saved?.fieldReadings).toEqual([reading]); expect(saved?.header.dbh).toBe('24 in');
    expect(saved?.notes).toBe('Edited while measuring');
    expect(saved?.fieldReadingApplications?.[0]).toMatchObject({ readingId: reading.id, value: '24 in', unit: 'in' });
  });

  it('rejects a callback for another tree without replacing any reading', async () => {
    await db.open();
    const { result } = renderHook(() => useAssessment());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(() => result.current.addFieldReading(createReading('level', 2), 'different-tree')).toThrow('assessment changed');
    expect(result.current.assessment?.fieldReadings).toBeUndefined();
  });
});
