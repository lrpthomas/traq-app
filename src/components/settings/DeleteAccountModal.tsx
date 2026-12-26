'use client';

import { useState, useEffect } from 'react';
import { AlertTriangle, Trash2, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { useSync } from '@/hooks/useSync';
import { getSupabaseClient } from '@/lib/supabase/client';
import { discardAccountQueue } from '@/services/syncService';

export interface DeleteAccountModalProps {
  onDeleted?: () => void;
}

const LAST_SYNC_KEY = 'traq-last-sync';

export function DeleteAccountModal({ onDeleted }: DeleteAccountModalProps) {
  const { isAuthenticated, user, session, signOut } = useAuth();
  const { pendingCount, isOnline } = useSync();

  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserOnline, setBrowserOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const currentlyOnline =
    isOnline &&
    browserOnline &&
    (typeof navigator === 'undefined' || navigator.onLine !== false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (isDeleting) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setConfirmText('');
      setError(null);
    } else {
      setBrowserOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    }
  };

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setBrowserOnline(false);
      setError('You are offline. Reconnect to the internet before deleting your cloud account.');
      return;
    }

    if (!currentlyOnline) {
      setError('You are offline. Reconnect to the internet before deleting your cloud account.');
      return;
    }

    if (confirmText !== 'DELETE') {
      setError('Type DELETE in all caps to confirm account deletion.');
      return;
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
    if (!supabaseUrl) {
      setError('Cloud account deletion is unavailable because the Supabase URL is not configured.');
      return;
    }

    setIsDeleting(true);
    try {
      let accessToken = session?.access_token;
      if (!accessToken) {
        const { data } = await getSupabaseClient().auth.getSession();
        accessToken = data.session?.access_token;
      }

      if (!accessToken) {
        setError('Your session has expired. Sign in again before deleting your account.');
        return;
      }

      const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/delete-account`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      };
      if (supabaseAnonKey) {
        headers.apikey = supabaseAnonKey;
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirm: 'DELETE' }),
      });

      const payload = (await response.json().catch(() => null)) as
        | { deleted?: boolean; error?: string }
        | null;

      if (!response.ok || payload?.deleted !== true) {
        setError(
          payload?.error ||
            'Unable to delete your cloud account right now. Your account has not been deleted.',
        );
        return;
      }

      try {
        if (user?.id) discardAccountQueue(user.id);
        localStorage.removeItem(LAST_SYNC_KEY);
      } catch {
        // Ignore storage cleanup errors after remote deletion succeeds
      }

      await signOut();
      setConfirmText('');
      setError(null);
      setOpen(false);
      onDeleted?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? `Unable to reach the account deletion service: ${err.message}`
          : 'Unable to reach the account deletion service.',
      );
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="destructive"
          disabled={!isAuthenticated}
        >
          <Trash2 className="h-4 w-4 mr-2" />
          Delete Account
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            Delete TRAQ Account
          </DialogTitle>
          <DialogDescription>
            This permanently deletes your TRAQ cloud account{user?.email ? ` (${user.email})` : ''},
            cloud-synced assessments, cloud attachments, and team memberships. This action cannot
            be undone.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleDelete} className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Assessments already stored locally on this device remain available offline unless you
            clear app data or export/remove them manually.
          </p>

          {pendingCount > 0 && (
            <div
              role="alert"
              className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-200"
            >
              You have {pendingCount} pending cloud upload{pendingCount === 1 ? '' : 's'} queued on
              this device. Deleting your account will discard the uploads known to be yours. Uploads
              that may belong to someone else stay queued.
            </div>
          )}

          {!currentlyOnline && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              <WifiOff className="h-4 w-4 mt-0.5 shrink-0" />
              <span>
                You are offline. Reconnect to the internet before deleting your cloud account.
              </span>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="delete-account-confirm">
              Type <span className="font-mono font-bold">DELETE</span> to permanently delete your
              account
            </Label>
            <Input
              id="delete-account-confirm"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              disabled={isDeleting}
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={isDeleting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={isDeleting || !currentlyOnline || confirmText !== 'DELETE'}
            >
              {isDeleting ? 'Deleting...' : 'Permanently Delete Account'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
