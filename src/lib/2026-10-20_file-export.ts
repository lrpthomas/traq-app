/**
 * File export helper (browser download + Capacitor native share).
 *
 * - Browser: creates a Blob and clicks a temporary download anchor.
 * - Native (iOS/Android): writes the file to Directory.Cache with
 *   @capacitor/filesystem, then opens the system share/export chooser with
 *   @capacitor/share using the written file URI.
 *
 * Every native step is awaited, so write/share failures reject to the caller
 * instead of being reported as success. A resolved result means a download
 * was started or the chooser was opened and closed; it does not prove the
 * user saved the file anywhere, so UI copy must not claim that.
 */

import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { v4 as uuidv4 } from 'uuid';

/** Cache sub-folder used for native exports (OS may purge it at any time). */
export const NATIVE_EXPORT_DIR = 'traq-exports';

const DEFAULT_FALLBACK_NAME = 'traq-export';
const MAX_LEAF_LENGTH = 120;
const MAX_EXTENSION_LENGTH = 10;
/** Bytes per String.fromCharCode call; far below engine argument limits. */
const BASE64_CHUNK_SIZE = 0x2000;
const OBJECT_URL_REVOKE_DELAY_MS = 10_000;

export interface FileExportOptions {
  /** File contents. Strings are written as UTF-8 text. */
  data: Uint8Array | string;
  /** Requested file name. Always reduced to a single safe path segment. */
  filename: string;
  /** MIME type for the browser Blob. */
  mimeType: string;
  /** Title for the native share/export chooser where the OS supports it. */
  title?: string;
  /** Used when the requested name sanitizes to nothing. Also sanitized. */
  fallbackFilename?: string;
}

export type FileExportResult =
  | { method: 'download'; filename: string }
  | { method: 'share'; filename: string; uri: string; cancelled: boolean };

function sanitizeLeaf(name: string): string {
  let leaf = (typeof name === 'string' ? name : '')
    .normalize('NFKC')
    // Only a conservative ASCII set survives; path separators become '_'.
    .replace(/[^A-Za-z0-9._-]/g, '_')
    // No '..' sequences can remain anywhere in the leaf.
    .replace(/[.]{2,}/g, '.')
    // No hidden files, no leading dash/underscore noise.
    .replace(/^[._-]+/, '')
    .replace(/[.]+$/, '');

  if (!/[A-Za-z0-9]/.test(leaf)) return '';

  if (leaf.length > MAX_LEAF_LENGTH) {
    const dot = leaf.lastIndexOf('.');
    const ext = dot > 0 && leaf.length - dot <= MAX_EXTENSION_LENGTH ? leaf.slice(dot) : '';
    leaf = leaf.slice(0, MAX_LEAF_LENGTH - ext.length).replace(/[._-]+$/, '') + ext;
  }

  return leaf;
}

/**
 * Reduce any requested name to a single safe file leaf (no directories, no
 * traversal, no hidden-file prefix). Falls back to a sanitized fallback name.
 */
export function toSafeFileLeaf(name: string, fallback: string = DEFAULT_FALLBACK_NAME): string {
  return sanitizeLeaf(name) || sanitizeLeaf(fallback) || DEFAULT_FALLBACK_NAME;
}

/** Base64-encode bytes in fixed-size chunks to avoid argument-count limits. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    parts.push(String.fromCharCode(...Array.from(chunk)));
  }
  return btoa(parts.join(''));
}

function isShareCancellation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /cancel/i.test(message);
}

function downloadInBrowser(filename: string, options: FileExportOptions): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('File download is not available in this environment.');
  }

  const part = typeof options.data === 'string' ? options.data : new Uint8Array(options.data);
  const blob = new Blob([part], { type: options.mimeType });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Delay revocation so slower browsers can start reading the Blob.
    setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_REVOKE_DELAY_MS);
  }
}

async function shareNativeFile(
  filename: string,
  options: FileExportOptions
): Promise<FileExportResult> {
  const path = `${NATIVE_EXPORT_DIR}/${uuidv4()}/${filename}`;

  const written =
    typeof options.data === 'string'
      ? await Filesystem.writeFile({
          path,
          data: options.data,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
          recursive: true,
        })
      : await Filesystem.writeFile({
          path,
          data: bytesToBase64(options.data),
          directory: Directory.Cache,
          recursive: true,
        });

  const uri = written?.uri;
  if (!uri) {
    throw new Error('Native export failed: no file URI was returned.');
  }

  const title = options.title ?? filename;
  try {
    await Share.share({ title, dialogTitle: title, files: [uri] });
  } catch (error) {
    if (isShareCancellation(error)) {
      return { method: 'share', filename, uri, cancelled: true };
    }
    throw error;
  }

  return { method: 'share', filename, uri, cancelled: false };
}

/**
 * Export a file: browser download on the web, cache file + share/export
 * chooser on native. Rejects on any failure; never reports early success.
 */
export async function exportFile(options: FileExportOptions): Promise<FileExportResult> {
  const filename = toSafeFileLeaf(options.filename, options.fallbackFilename);

  if (Capacitor.isNativePlatform()) {
    return shareNativeFile(filename, options);
  }

  downloadInBrowser(filename, options);
  return { method: 'download', filename };
}
