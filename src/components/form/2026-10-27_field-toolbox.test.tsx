import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createReading, createDbhReading, type FieldReading } from '@lrp/field-tools';
import { createEmptyAssessment } from '@/hooks/useAssessment';
import { FieldToolbox } from './2026-10-27_field-toolbox';

const mocks = vi.hoisted(() => ({ open: vi.fn(), push: vi.fn(), fork: vi.fn() }));
vi.mock('@lrp/field-tools', async importOriginal => ({ ...await importOriginal<typeof import('@lrp/field-tools')>(), openTool: (...args: unknown[]) => mocks.open(...args) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => ({ defaultUnits: { diameter: 'cm' } }) }));
vi.mock('@/services/2026-10-27_field-tool-draft', () => ({ createFieldToolDraft: (...args: unknown[]) => mocks.fork(...args) }));
beforeEach(() => vi.clearAllMocks());

describe('assessment field toolbox', () => {
  it('offers all tools, uses settings units, and adds a valid reading only after capture returns', async () => {
    const assessment = createEmptyAssessment(), onReading = vi.fn();
    const reading = createReading('compass', 12, { details: { reference: 'magnetic' } });
    mocks.open.mockResolvedValue(reading);
    render(<FieldToolbox assessment={assessment} onReading={onReading} onUseDbh={vi.fn()} />);
    for (const name of ['Measure', 'Level', 'Compass', 'Elevation', 'DBH tape']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Compass' }));
    await waitFor(() => expect(onReading).toHaveBeenCalledWith(reading, assessment.id));
    expect(mocks.open).toHaveBeenCalledWith('compass', expect.objectContaining({ units: 'metric', signal: expect.any(AbortSignal) }));
    expect(screen.getByRole('status')).toHaveTextContent('Reading added');
  });

  it('preserves existing readings and DBH when the dialog cancels or rejects an invalid result', async () => {
    const assessment = createEmptyAssessment(), onReading = vi.fn(), onUseDbh = vi.fn();
    assessment.fieldReadings = [createReading('level', 4)]; assessment.header.dbh = '24 in';
    mocks.open.mockResolvedValueOnce(null).mockResolvedValueOnce({ value: NaN });
    render(<FieldToolbox assessment={assessment} onReading={onReading} onUseDbh={onUseDbh} />);
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Measure' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    await screen.findByRole('alert');
    expect(onReading).not.toHaveBeenCalled(); expect(onUseDbh).not.toHaveBeenCalled();
    expect(assessment.header.dbh).toBe('24 in'); expect(assessment.fieldReadings).toHaveLength(1);
  });

  it('requires explicit DBH application and exposes measurement/reference metadata', () => {
    const assessment = createEmptyAssessment(), onUseDbh = vi.fn();
    const reading = createDbhReading({ inputMode: 'circumference', inputValueM: 0.6096 * Math.PI, heightConfirmed: true });
    assessment.fieldReadings = [reading]; assessment.header.dbh = 'old value';
    render(<FieldToolbox assessment={assessment} onReading={vi.fn()} onUseDbh={onUseDbh} />);
    expect(onUseDbh).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('DBH application units'), { target: { value: 'in' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use DBH: 24 in' }));
    expect(onUseDbh).toHaveBeenCalledWith(reading.id, 'in');
    expect(screen.getByText(/heightReference: uphill-ground/)).toBeInTheDocument();
  });

  it('aborts an outstanding tool when this assessment is replaced and never assigns its result to another tree', async () => {
    let resolve!: (reading: FieldReading) => void;
    mocks.open.mockImplementation(() => new Promise<FieldReading>(done => { resolve = done; }));
    const assessment = createEmptyAssessment(), onReading = vi.fn();
    const view = render(<FieldToolbox assessment={assessment} onReading={onReading} onUseDbh={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    const signal = mocks.open.mock.calls[0][1].signal as AbortSignal;
    view.rerender(<FieldToolbox assessment={createEmptyAssessment()} onReading={onReading} onUseDbh={vi.fn()} />);
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve(createReading('measure', 2)); });
    expect(onReading).not.toHaveBeenCalled();
  });

  it('keeps completed originals read-only and opens a separate saved draft', async () => {
    const assessment = createEmptyAssessment(); assessment.status = 'complete';
    assessment.fieldReadings = [createDbhReading({ inputMode: 'diameter', inputValueM: 0.5, heightConfirmed: true })];
    mocks.fork.mockResolvedValue({ id: 'separate-draft' });
    render(<FieldToolbox assessment={assessment} onReading={vi.fn()} onUseDbh={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Measure' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use DBH:/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create draft for field readings' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/assessment/edit?id=separate-draft'));
    expect(mocks.fork).toHaveBeenCalledWith(assessment.id); expect(assessment.status).toBe('complete');
  });
});
