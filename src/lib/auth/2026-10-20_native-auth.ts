import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import {
  browserSessionStorage,
  claimCallbackCode,
  isTrustedSupabaseAuthorizeUrl,
  parseNativeAuthCallbackUrl,
  type ParsedAuthCallback,
} from './2026-10-20_auth-callback'

export function isNativeAuthPlatform(): boolean {
  return Capacitor.isNativePlatform()
}

export async function openNativeOAuth(url: string | null | undefined): Promise<void> {
  if (!isTrustedSupabaseAuthorizeUrl(url, process.env.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error('Unable to start sign-in')
  }
  await Browser.open({ url: url as string })
}

async function closeNativeAuthBrowser(): Promise<void> {
  try {
    await Browser.close()
  } catch {
    // not open, or not supported on this platform
  }
}

/** Handles warm (appUrlOpen) and cold (getLaunchUrl) deep links; ignores non-callback URLs. */
export function listenForNativeAuthCallbacks(onCallback: (parsed: ParsedAuthCallback) => void): () => void {
  let disposed = false
  let handle: PluginListenerHandle | null = null
  const seenThisListener = new Set<string>()

  const handleUrl = (url: string | undefined) => {
    if (disposed) return
    const parsed = parseNativeAuthCallbackUrl(url)
    if (!parsed) return
    // Same link via launch URL and appUrlOpen, or replayed by getLaunchUrl after a WebView reload.
    if (parsed.kind === 'code' && !claimCallbackCode(browserSessionStorage(), parsed.code, seenThisListener)) return
    void closeNativeAuthBrowser()
    onCallback(parsed)
  }

  App.addListener('appUrlOpen', event => handleUrl(event.url))
    .then(h => {
      if (disposed) void h.remove()
      else handle = h
    })
    .catch(() => {
      // App plugin unavailable
    })
  App.getLaunchUrl()
    .then(result => handleUrl(result?.url))
    .catch(() => {
      // no launch URL
    })

  return () => {
    disposed = true
    void handle?.remove()
  }
}
