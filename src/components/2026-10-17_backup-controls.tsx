'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { exportAssessmentBackup, restoreAssessmentBackup } from '@/lib/2026-10-17_assessment-backup';
import { exportFile } from '@/lib/2026-10-20_file-export';

export function BackupControls() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const download = async () => {
    setBusy(true);
    setMessage('');
    try {
      const text = await exportAssessmentBackup();
      const result = await exportFile({
        data: text,
        filename: `${new Date().toISOString().slice(0, 10)}_traq-assessment-backup.json`,
        mimeType: 'application/json',
        title: 'TRAQ assessment backup',
        fallbackFilename: 'traq-assessment-backup.json',
      });
      if (result.method === 'download') {
        setMessage('Backup download started. Check your downloads to confirm it finished. It includes saved assessments and attachments from this browser.');
      } else if (result.cancelled) {
        setMessage('Share/export chooser cancelled. Tap Download Backup to try again.');
      } else {
        setMessage('Share/export chooser opened for the backup. Confirm it arrived where you sent it. It includes saved assessments and attachments from this device.');
      }
    } catch {
      setMessage('Backup failed. Your saved data has not been changed.');
    } finally { setBusy(false); }
  };

  const restore = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await restoreAssessmentBackup(await file.text());
      setMessage(`Restored ${result.restored} assessments. Skipped ${result.skipped} already present. Restored records are local; edit and save to queue cloud sync.`);
    } catch {
      setMessage('Restore failed. Check that this is a complete TRAQ backup. No records were imported.');
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Assessment Backup & Restore</CardTitle>
        <CardDescription>Download saved assessments, sketches, and attachments. Restore adds missing assessments and preserves existing records. Settings and cloud sync state are not included.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button onClick={download} disabled={busy}>Download Backup</Button>
        <label className="block space-y-2">
          <span>Restore a TRAQ backup</span>
          <Input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            void restore(file);
          }} />
        </label>
        {message && <p role="status" className="text-sm">{message}</p>}
      </CardContent>
    </Card>
  );
}
