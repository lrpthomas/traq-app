import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/contexts/SyncContext', () => ({ useSync: () => ({ queueAssessment: vi.fn() }) }));

import { createEmptyAssessment } from './useAssessment';

const originalZone = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

describe('new assessment calendar defaults', () => {
  it.each([
    ['America/Los_Angeles', '2026-10-22T03:00:00.000Z', '2026-10-21', '20:00'],
    ['Pacific/Kiritimati', '2026-10-21T12:30:00.000Z', '2026-10-22', '02:30'],
    ['America/Los_Angeles', '2026-03-08T10:30:00.000Z', '2026-03-08', '03:30'],
    ['America/Los_Angeles', '2026-01-01T03:00:00.000Z', '2025-12-31', '19:00'],
  ])('keeps date and time on the same local day in %s at %s', (zone, instant, day, time) => {
    process.env.TZ = zone;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    const assessment = createEmptyAssessment();
    expect(assessment.header.date).toBe(day);
    expect(assessment.header.time).toBe(time);
    expect(assessment.createdAt.toISOString()).toBe(instant);
    expect(assessment.updatedAt.toISOString()).toBe(instant);
  });
});
