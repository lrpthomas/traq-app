import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn<() => boolean>(() => false),
  writeFile: vi.fn<(options: Record<string, unknown>) => Promise<{ uri: string }>>(),
  share: vi.fn<(options: Record<string, unknown>) => Promise<{ activityType?: string }>>(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: mocks.isNativePlatform },
}));

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { writeFile: mocks.writeFile },
  Directory: { Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
}));

vi.mock('@capacitor/share', () => ({
  Share: { share: mocks.share },
}));

import {
  bytesToBase64,
  exportFile,
  toSafeFileLeaf,
} from './2026-10-20_file-export';

// Synthetic bytes only ('%PDF-1.7' header). No assessment or customer data.
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const SAFE_LEAF = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BACKSLASH = String.fromCharCode(92);
const URI = 'file:///synthetic/cache/traq-exports/TRAQ-Oak.pdf';

const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:traq-test');
const revokeObjectURL = vi.fn<(url: string) => void>();
let clicked: HTMLAnchorElement[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mocks.isNativePlatform.mockReset().mockReturnValue(false);
  mocks.writeFile.mockReset();
  mocks.share.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  clicked = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('toSafeFileLeaf', () => {
  it.each([
    ['TRAQ-Report-Quercus_alba-2026-10-20.pdf', 'TRAQ-Report-Quercus_alba-2026-10-20.pdf'],
    ['2026-10-20_traq-assessment-backup.json', '2026-10-20_traq-assessment-backup.json'],
    ['../../etc/passwd', 'etc_passwd'],
    ['/var/mobile/evil.pdf', 'var_mobile_evil.pdf'],
    ['.hidden.json', 'hidden.json'],
    ['report.pdf...', 'report.pdf'],
    ['TRAQ Oak: 10/20.pdf', 'TRAQ_Oak__10_20.pdf'],
  ])('maps %j to %j', (input, expected) => {
    expect(toSafeFileLeaf(input)).toBe(expected);
  });

  it('neutralises Windows-style traversal', () => {
    const leaf = toSafeFileLeaf(['C:', 'Windows', '..', 'evil.pdf'].join(BACKSLASH));
    expect(leaf).toBe('C__Windows_._evil.pdf');
    expect(leaf).not.toContain(BACKSLASH);
    expect(leaf).not.toContain('..');
  });

  it.each(['', '.', '..', '...', '../..', '////'])('uses the fallback for %j', (input) => {
    expect(toSafeFileLeaf(input)).toBe('traq-export');
    expect(toSafeFileLeaf(input, 'backup.json')).toBe('backup.json');
  });

  it('sanitizes an unsafe fallback too', () => {
    expect(toSafeFileLeaf('..', '../../x.json')).toBe('x.json');
    expect(toSafeFileLeaf('..', '..')).toBe('traq-export');
  });

  it('truncates long names but keeps the extension', () => {
    const leaf = toSafeFileLeaf(`${'a'.repeat(300)}.pdf`);
    expect(leaf).toHaveLength(120);
    expect(leaf.endsWith('.pdf')).toBe(true);
  });

  it('always yields a single safe segment for hostile input', () => {
    const hostile = [
      '../../../Library/Preferences/x.plist',
      '..%2F..%2Fsecret',
      './.././file',
      ['..', '..', 'a.json'].join(BACKSLASH),
      'name with spaces & symbols!.pdf',
      '-rf .pdf',
    ];
    for (const input of hostile) {
      const leaf = toSafeFileLeaf(input);
      expect(leaf).toMatch(SAFE_LEAF);
      expect(leaf).not.toContain('..');
      expect(leaf).not.toContain('/');
    }
  });
});

describe('bytesToBase64', () => {
  it('encodes empty input', () => {
    expect(bytesToBase64(new Uint8Array())).toBe('');
  });

  it('matches Node base64 for large inputs without argument-limit errors', () => {
    const bytes = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) % 256);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });
});

describe('exportFile in the browser', () => {
  it('downloads a Blob with a sanitized name and revokes the URL later', async () => {
    vi.useFakeTimers();
    const result = await exportFile({
      data: PDF_BYTES,
      filename: '../../TRAQ Oak.pdf',
      mimeType: 'application/pdf',
    });

    expect(result).toEqual({ method: 'download', filename: 'TRAQ_Oak.pdf' });
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('TRAQ_Oak.pdf');
    expect(clicked[0].getAttribute('href')).toBe('blob:traq-test');
    expect(clicked[0].isConnected).toBe(false);

    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/pdf');
    expect(blob.size).toBe(PDF_BYTES.length);

    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:traq-test');

    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.share).not.toHaveBeenCalled();
  });

  it('downloads string data as the requested MIME type', async () => {
    const text = JSON.stringify({ synthetic: true });
    await exportFile({ data: text, filename: 'backup.json', mimeType: 'application/json' });

    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/json');
    expect(blob.size).toBe(text.length);
    expect(clicked[0].download).toBe('backup.json');
  });

  it('propagates a failed click and cleans up the anchor', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('download blocked');
    });

    await expect(
      exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' })
    ).rejects.toThrow('download blocked');
    expect(document.querySelectorAll('a[download]')).toHaveLength(0);
  });
});

describe('exportFile on a native platform', () => {
  beforeEach(() => {
    mocks.isNativePlatform.mockReturnValue(true);
  });

  it('writes base64 bytes to the cache and shares that file URI', async () => {
    mocks.writeFile.mockResolvedValue({ uri: URI });
    mocks.share.mockResolvedValue({});

    const result = await exportFile({
      data: PDF_BYTES,
      filename: 'TRAQ-Oak.pdf',
      mimeType: 'application/pdf',
      title: 'TRAQ form PDF',
    });

    expect(result).toEqual({ method: 'share', filename: 'TRAQ-Oak.pdf', uri: URI, cancelled: false });
    expect(mocks.writeFile).toHaveBeenCalledWith({
      path: expect.stringMatching(/^traq-exports\/[a-f0-9-]{36}\/TRAQ-Oak\.pdf$/),
      data: Buffer.from(PDF_BYTES).toString('base64'),
      directory: 'CACHE',
      recursive: true,
    });
    expect(mocks.share).toHaveBeenCalledWith({
      title: 'TRAQ form PDF',
      dialogTitle: 'TRAQ form PDF',
      files: [URI],
    });
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(clicked).toHaveLength(0);
  });

  it('gives repeated same-name exports separate cache URIs', async () => {
    mocks.writeFile.mockImplementation(async (options) => ({ uri: `file:///cache/${options.path}` }));
    mocks.share.mockResolvedValue({});
    const options = { data: PDF_BYTES, filename: 'same.pdf', mimeType: 'application/pdf' };
    await exportFile(options);
    await exportFile(options);
    const paths = mocks.writeFile.mock.calls.map(([write]) => String(write.path));
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) expect(path).toMatch(/^traq-exports\/[a-f0-9-]{36}\/same\.pdf$/);
    expect(mocks.share.mock.calls[0][0].files).not.toEqual(mocks.share.mock.calls[1][0].files);
  });

  it('writes string data as UTF-8 text', async () => {
    const text = JSON.stringify({ synthetic: true });
    mocks.writeFile.mockResolvedValue({ uri: 'file:///synthetic/cache/traq-exports/backup.json' });
    mocks.share.mockResolvedValue({});

    await exportFile({ data: text, filename: 'backup.json', mimeType: 'application/json' });

    expect(mocks.writeFile).toHaveBeenCalledWith({
      path: expect.stringMatching(/^traq-exports\/[a-f0-9-]{36}\/backup\.json$/),
      data: text,
      directory: 'CACHE',
      encoding: 'utf8',
      recursive: true,
    });
  });

  it('keeps the cache path to a single safe segment for unsafe names', async () => {
    mocks.writeFile.mockResolvedValue({ uri: URI });
    mocks.share.mockResolvedValue({});

    await exportFile({
      data: PDF_BYTES,
      filename: '../../../Library/Preferences/evil.pdf',
      mimeType: 'application/pdf',
    });

    const path = String(mocks.writeFile.mock.calls[0][0].path);
    expect(path).toMatch(/^traq-exports\/[a-f0-9-]{36}\/Library_Preferences_evil\.pdf$/);
    expect(path.split('/')).toHaveLength(3);
    expect(path).not.toContain('..');
  });

  it('does not open the chooser until the cache write finishes', async () => {
    const pendingWrite = deferred<{ uri: string }>();
    mocks.writeFile.mockReturnValue(pendingWrite.promise);
    mocks.share.mockResolvedValue({});

    const exporting = exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' });
    await flushAsync();
    expect(mocks.share).not.toHaveBeenCalled();

    pendingWrite.resolve({ uri: URI });
    await expect(exporting).resolves.toMatchObject({ method: 'share', cancelled: false });
    expect(mocks.share).toHaveBeenCalledTimes(1);
  });

  it('does not resolve until the share chooser settles', async () => {
    mocks.writeFile.mockResolvedValue({ uri: URI });
    const pendingShare = deferred<{ activityType?: string }>();
    mocks.share.mockReturnValue(pendingShare.promise);

    let settled = false;
    const exporting = exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' }).then(
      (result) => {
        settled = true;
        return result;
      }
    );
    await flushAsync();
    expect(mocks.share).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    pendingShare.resolve({});
    await expect(exporting).resolves.toMatchObject({ method: 'share', cancelled: false });
    expect(settled).toBe(true);
  });

  it('propagates a cache write failure without sharing or falling back', async () => {
    mocks.writeFile.mockRejectedValue(new Error('disk full'));

    await expect(
      exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' })
    ).rejects.toThrow('disk full');
    expect(mocks.share).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('rejects when no file URI is returned', async () => {
    mocks.writeFile.mockResolvedValue({ uri: '' });

    await expect(
      exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' })
    ).rejects.toThrow(/no file URI/);
    expect(mocks.share).not.toHaveBeenCalled();
  });

  it('propagates a share failure', async () => {
    mocks.writeFile.mockResolvedValue({ uri: URI });
    mocks.share.mockRejectedValue(new Error('No app can handle this file'));

    await expect(
      exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' })
    ).rejects.toThrow('No app can handle this file');
  });

  it('reports a user-cancelled chooser as cancelled, not as an error', async () => {
    mocks.writeFile.mockResolvedValue({ uri: URI });
    mocks.share.mockRejectedValue(new Error('Share canceled'));

    await expect(
      exportFile({ data: PDF_BYTES, filename: 'a.pdf', mimeType: 'application/pdf' })
    ).resolves.toEqual({ method: 'share', filename: 'a.pdf', uri: URI, cancelled: true });
  });
});
