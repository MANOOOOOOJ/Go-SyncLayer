import {
  assertValidStorageKey,
  type AssetGetResult,
  type AssetStorage,
  type AssetUploadInput,
} from './assetStorage.js';

interface StoredObject {
  body: Buffer;
  contentType: string;
  etag: string;
}

/**
 * In-memory AssetStorage implementation for automated unit and integration tests.
 * Never used as a silent fallback in production.
 */
export class InMemoryAssetStorage implements AssetStorage {
  private readonly store = new Map<string, StoredObject>();
  public failNextUpload: Error | null = null;
  public failDeleteKeys = new Set<string>();
  public readonly deletedKeys: string[] = [];

  async upload(input: AssetUploadInput): Promise<{ key: string }> {
    assertValidStorageKey(input.key);
    if (this.failNextUpload) {
      const err = this.failNextUpload;
      this.failNextUpload = null;
      throw err;
    }
    this.store.set(input.key, {
      body: Buffer.from(input.body),
      contentType: input.contentType,
      etag: `"mem-${input.body.length}"`,
    });
    return { key: input.key };
  }

  async get(key: string): Promise<AssetGetResult | null> {
    assertValidStorageKey(key);
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      body: Buffer.from(entry.body),
      contentType: entry.contentType,
      contentLength: entry.body.length,
      etag: entry.etag,
    };
  }

  async delete(key: string): Promise<void> {
    assertValidStorageKey(key);
    if (this.failDeleteKeys.has(key)) {
      throw new Error(`Simulated R2 delete failure for ${key}`);
    }
    this.deletedKeys.push(key);
    this.store.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    assertValidStorageKey(key);
    return this.store.has(key);
  }

  get size(): number {
    return this.store.size;
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }

  clear(): void {
    this.store.clear();
    this.failNextUpload = null;
    this.failDeleteKeys.clear();
    this.deletedKeys.length = 0;
  }
}
