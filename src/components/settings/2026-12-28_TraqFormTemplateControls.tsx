'use client';

import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { ExternalLink, FileCheck2, FileWarning } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  ISA_TRAQ_FORM_URL,
  TraqTemplateInvalidError,
  getTraqTemplateInfo,
  importTraqTemplate,
  removeTraqTemplate,
  type FormTemplateInfo,
} from '@/lib/2026-12-28_traq-form-template';

export async function openIsaFormPage(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: ISA_TRAQ_FORM_URL });
  } else {
    window.open(ISA_TRAQ_FORM_URL, '_blank', 'noopener,noreferrer');
  }
}

export function TraqFormTemplateControls() {
  const [info, setInfo] = useState<FormTemplateInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    void getTraqTemplateInfo()
      .then((value) => { if (active) setInfo(value); })
      .catch(() => { if (active) setMessage('Could not read the imported form on this device.'); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);

  const onImport = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setMessage('');
    try {
      setInfo(await importTraqTemplate(file));
      setMessage('Form imported. Export → Fill TRAQ Form will now use it.');
    } catch (error) {
      setMessage(error instanceof TraqTemplateInvalidError ? error.message : 'Import failed. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async () => {
    if (!confirm('Remove the imported TRAQ form from this device? Your assessments are not affected.')) return;
    setBusy(true);
    try {
      await removeTraqTemplate();
      setInfo(null);
      setMessage('Imported form removed from this device.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="traq-form">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {info ? <FileCheck2 className="h-5 w-5 text-accent" /> : <FileWarning className="h-5 w-5 text-accent" />}
          Official TRAQ Form
        </CardTitle>
        <CardDescription>
          The ISA Tree Risk Assessment Form belongs to the International Society of Arboriculture and is not
          included with this app. To use Fill TRAQ Form, download the fillable form from ISA, then import it
          here. It stays on this device only. Nothing is uploaded, and it is not included in backups.
          Generate Report works without it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ol className="list-decimal pl-5 text-sm space-y-1 text-muted-foreground">
          <li>
            Open ISA&apos;s TRAQ page and download the fillable <em>Tree Risk Assessment Form</em> PDF.
          </li>
          <li>Come back here and import the PDF you downloaded.</li>
        </ol>
        <Button type="button" variant="outline" onClick={() => void openIsaFormPage()}>
          <ExternalLink className="h-4 w-4 mr-2" />
          Get the form from ISA
        </Button>

        {loaded && (
          <p className="text-sm" data-testid="traq-form-status">
            {info
              ? `Imported: ${info.fileName} (${info.fieldCount} fields) on ${new Date(info.importedAt).toLocaleDateString()}`
              : 'No form imported yet.'}
          </p>
        )}

        <label className="block space-y-2">
          <span>{info ? 'Replace the imported TRAQ form' : 'Import the TRAQ form PDF'}</span>
          <Input
            type="file"
            accept=".pdf,application/pdf"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void onImport(file);
            }}
          />
        </label>

        {info && (
          <Button type="button" variant="outline" onClick={() => void onRemove()} disabled={busy}>
            Remove imported form
          </Button>
        )}

        {message && <p role="status" className="text-sm">{message}</p>}
      </CardContent>
    </Card>
  );
}
