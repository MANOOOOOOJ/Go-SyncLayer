import type { AllowedImageMimeType } from '@synclayer/shared';
import { AppError } from '../utils/AppError.js';

export interface AssetUploadInput {
  key: string;
  body: Buffer;
  contentType: AllowedImageMimeType;
  cacheControl?: string;
}

export interface AssetGetResult {
  body: NodeJS.ReadableStream | ReadableStream | Buffer;
  contentType: string;
  contentLength?: number;
  etag?: string;
}

export interface AssetStorage {
  upload(input: AssetUploadInput): Promise<{ key: string }>;
  get(key: string): Promise<AssetGetResult | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

const MIME_TO_EXT: Record<AllowedImageMimeType, 'png' | 'jpg' | 'webp'> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const SAFE_STORAGE_KEY_RE =
  /^workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/i;

/**
 * Builds a pure server-controlled storage key from UUIDs and an allowlisted extension.
 * Original user filenames are never embedded in object keys.
 */
export function buildAssetStorageKey(
  workspaceId: string,
  assetId: string,
  mimeType: AllowedImageMimeType,
): string {
  const ext = MIME_TO_EXT[mimeType];
  const key = `workspaces/${workspaceId}/assets/${assetId}.${ext}`;
  assertValidStorageKey(key);
  return key;
}

export function assertValidStorageKey(key: string): void {
  if (
    !key ||
    key.includes('..') ||
    key.includes('\\') ||
    key.startsWith('/') ||
    !SAFE_STORAGE_KEY_RE.test(key)
  ) {
    throw new AppError(400, 'INVALID_STORAGE_KEY', 'Invalid asset storage key.');
  }
}

let activeStorageOverride: AssetStorage | null | undefined;
let defaultStorage: AssetStorage | null | undefined;

export function setAssetStorage(storage: AssetStorage | null | undefined): void {
  activeStorageOverride = storage;
}

export function getAssetStorage(): AssetStorage | null {
  if (activeStorageOverride !== undefined) return activeStorageOverride;
  return defaultStorage ?? null;
}

export function setDefaultAssetStorage(storage: AssetStorage | null): void {
  defaultStorage = storage;
}
