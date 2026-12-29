import { ApiClientError } from '../../../services/api';
import { fetchWorkspaceAssetBlob } from '../../../services/assetService';

export type ImageCacheStatus = 'loading' | 'ready' | 'error';

export interface ImageCacheSnapshot {
  status: ImageCacheStatus;
  image: HTMLImageElement | null;
  errorMessage: string | null;
  errorStatus: number | null;
  canRetry: boolean;
}

interface CacheEntry {
  key: string;
  workspaceId: string;
  assetId: string;
  status: ImageCacheStatus;
  image: HTMLImageElement | null;
  objectUrl: string | null;
  errorMessage: string | null;
  errorStatus: number | null;
  refCount: number;
  abortController: AbortController | null;
  subscribers: Set<() => void>;
  retryAfter: number | null;
  revoked: boolean;
  evictTimer: ReturnType<typeof setTimeout> | null;
}

const GRACE_REVOKE_MS = 5_000;
const RETRY_COOLDOWN_MS = 30_000;

const entries = new Map<string, CacheEntry>();

function makeKey(workspaceId: string, assetId: string): string {
  return `${workspaceId}:${assetId}`;
}

function isTerminalStatus(status: number | null): boolean {
  return status === 401 || status === 403 || status === 404;
}

function notify(entry: CacheEntry): void {
  for (const fn of entry.subscribers) fn();
}

function revokeAndDestroyEntry(entry: CacheEntry): void {
  if (entry.evictTimer !== null) {
    clearTimeout(entry.evictTimer);
    entry.evictTimer = null;
  }
  entry.revoked = true;
  if (entry.abortController) {
    entry.abortController.abort();
    entry.abortController = null;
  }
  if (entry.image) {
    entry.image.onload = null;
    entry.image.onerror = null;
    entry.image.src = '';
    entry.image = null;
  }
  if (entry.objectUrl) {
    try {
      URL.revokeObjectURL(entry.objectUrl);
    } catch {
      // Ignore already-revoked object URLs.
    }
    entry.objectUrl = null;
  }
  entries.delete(entry.key);
}

function startFetch(entry: CacheEntry): void {
  if (entry.revoked) return;
  entry.status = 'loading';
  entry.errorMessage = null;
  entry.errorStatus = null;
  entry.retryAfter = null;

  const controller = new AbortController();
  entry.abortController = controller;
  notify(entry);

  void fetchWorkspaceAssetBlob(entry.workspaceId, entry.assetId, controller.signal)
    .then((blob) => {
      if (entry.revoked || controller.signal.aborted) return;
      const objectUrl = URL.createObjectURL(blob);
      const img = new window.Image();

      img.onload = () => {
        if (entry.revoked || controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        entry.objectUrl = objectUrl;
        entry.image = img;
        entry.status = 'ready';
        entry.abortController = null;
        notify(entry);
      };

      img.onerror = () => {
        // Corrupt pixel payload passed header check — revoke blob immediately.
        URL.revokeObjectURL(objectUrl);
        if (entry.revoked || controller.signal.aborted) return;
        entry.objectUrl = null;
        entry.image = null;
        entry.status = 'error';
        entry.errorStatus = 422;
        entry.errorMessage = 'Image could not be decoded.';
        entry.abortController = null;
        entry.retryAfter = null;
        notify(entry);
      };

      img.src = objectUrl;
    })
    .catch((err) => {
      if (entry.revoked || controller.signal.aborted) return;
      entry.abortController = null;
      entry.status = 'error';
      if (err instanceof ApiClientError) {
        entry.errorStatus = err.status;
        entry.errorMessage = err.message;
        entry.retryAfter = isTerminalStatus(err.status) ? null : Date.now() + RETRY_COOLDOWN_MS;
      } else {
        entry.errorStatus = null;
        entry.errorMessage = err instanceof Error ? err.message : 'Unable to load image.';
        entry.retryAfter = Date.now() + RETRY_COOLDOWN_MS;
      }
      notify(entry);
    });
}

export function getImageCacheSnapshot(workspaceId: string, assetId: string): ImageCacheSnapshot {
  const entry = entries.get(makeKey(workspaceId, assetId));
  if (!entry) {
    return { status: 'loading', image: null, errorMessage: null, errorStatus: null, canRetry: false };
  }
  return {
    status: entry.status,
    image: entry.image,
    errorMessage: entry.errorMessage,
    errorStatus: entry.errorStatus,
    canRetry: entry.status === 'error' && !isTerminalStatus(entry.errorStatus) && entry.errorStatus !== 422,
  };
}

/**
 * Ref-counted subscription to a workspace asset image with StrictMode-safe grace eviction.
 */
export function subscribeImageAsset(
  workspaceId: string,
  assetId: string,
  listener: () => void,
): () => void {
  const key = makeKey(workspaceId, assetId);
  let entry = entries.get(key);

  if (!entry) {
    entry = {
      key,
      workspaceId,
      assetId,
      status: 'loading',
      image: null,
      objectUrl: null,
      errorMessage: null,
      errorStatus: null,
      refCount: 0,
      abortController: null,
      subscribers: new Set(),
      retryAfter: null,
      revoked: false,
      evictTimer: null,
    };
    entries.set(key, entry);
    startFetch(entry);
  } else {
    if (entry.evictTimer !== null) {
      clearTimeout(entry.evictTimer);
      entry.evictTimer = null;
    }
    if (
      entry.status === 'error' &&
      entry.retryAfter !== null &&
      Date.now() >= entry.retryAfter
    ) {
      startFetch(entry);
    }
  }

  entry.refCount += 1;
  entry.subscribers.add(listener);

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    entry!.subscribers.delete(listener);
    entry!.refCount = Math.max(0, entry!.refCount - 1);

    // Delay abort/revocation so React 19 StrictMode remounts and fast pan-back reuse the entry.
    if (entry!.refCount === 0 && !entry!.revoked) {
      entry!.evictTimer = setTimeout(() => {
        if (entry!.refCount === 0 && !entry!.revoked) {
          revokeAndDestroyEntry(entry!);
        }
      }, GRACE_REVOKE_MS);
    }
  };
}

export function retryImageAsset(workspaceId: string, assetId: string): void {
  const entry = entries.get(makeKey(workspaceId, assetId));
  if (!entry || entry.revoked || entry.status !== 'error') return;
  if (isTerminalStatus(entry.errorStatus) || entry.errorStatus === 422) return;
  startFetch(entry);
}

export function evictWorkspaceAssets(workspaceId: string): void {
  for (const entry of Array.from(entries.values())) {
    if (entry.workspaceId === workspaceId) {
      revokeAndDestroyEntry(entry);
    }
  }
}

export function evictAllAssets(): void {
  for (const entry of Array.from(entries.values())) {
    revokeAndDestroyEntry(entry);
  }
}

export function getImageCacheEntryCount(): number {
  return entries.size;
}

export interface LoadedImagesHandle {
  images: Map<string, HTMLImageElement>;
  failedAssetIds: string[];
  release: () => void;
}

/**
 * Ensures every requested `assetId` (including viewport-culled off-screen IMAGE objects)
 * is resolved and pinned via ref-count for the duration of an export.
 * Callers MUST call `release()` inside `finally` on every success, error, and cancel path.
 */
export async function ensureImageAssetsLoaded(
  workspaceId: string,
  assetIds: readonly string[],
  options?: {
    signal?: AbortSignal;
    onProgress?: (settled: number, total: number) => void;
  },
): Promise<LoadedImagesHandle> {
  const uniqueIds = Array.from(new Set(assetIds.filter((id) => id.length > 0)));
  const images = new Map<string, HTMLImageElement>();
  const failedAssetIds: string[] = [];
  const unsubscribers: Array<() => void> = [];

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const unsub of unsubscribers) {
      unsub();
    }
    unsubscribers.length = 0;
  };

  if (uniqueIds.length === 0) {
    return { images, failedAssetIds, release };
  }

  if (options?.signal?.aborted) {
    release();
    throw new DOMException('Export cancelled', 'AbortError');
  }

  let settled = 0;
  const total = uniqueIds.length;
  options?.onProgress?.(0, total);

  try {
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        options?.signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => finish(new DOMException('Export cancelled', 'AbortError'));
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const recordSettled = (assetId: string) => {
        const snap = getImageCacheSnapshot(workspaceId, assetId);
        if (snap.status === 'loading') return false;
        if (snap.status === 'ready' && snap.image) {
          images.set(assetId, snap.image);
        } else {
          failedAssetIds.push(assetId);
        }
        settled += 1;
        options?.onProgress?.(settled, total);
        if (settled === total) {
          finish();
        }
        return true;
      };

      for (const assetId of uniqueIds) {
        const checked = new Set<string>();
        const unsub = subscribeImageAsset(workspaceId, assetId, () => {
          if (checked.has(assetId)) return;
          if (recordSettled(assetId)) checked.add(assetId);
        });
        unsubscribers.push(unsub);
        if (!checked.has(assetId) && recordSettled(assetId)) {
          checked.add(assetId);
        }
      }
    });
  } catch (err) {
    release();
    throw err;
  }

  return { images, failedAssetIds, release };
}
