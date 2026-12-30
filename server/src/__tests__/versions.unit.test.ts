import { VERSION_LIMITS, type BoardVersionObjectSnapshot } from '@synclayer/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCompactSnapshot,
  collectValidatedImageAssetIds,
  computeVersionDiff,
  deepEqualJson,
  getSnapshotByteSize,
  selectVersionsToPrune,
} from '../utils/boardVersions.js';

const OBJ_RECT_ID = '11111111-1111-4111-8111-111111111111';
const OBJ_STICKY_ID = '22222222-2222-4222-8222-222222222222';
const OBJ_IMG_ID = '33333333-3333-4333-8333-333333333333';
const ASSET_ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ASSET_ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('Phase 6E.5 board version pure helpers', () => {
  it('builds compact snapshots excluding tombstones and sorted deterministically', () => {
    const snap = buildCompactSnapshot(true, [
      {
        id: OBJ_STICKY_ID,
        type: 'STICKY',
        x: 20,
        y: 30,
        width: 180,
        height: 150,
        rotation: 0,
        zIndex: 5,
        propsJson: { text: 'Keep', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
        deletedAt: null,
      },
      {
        id: OBJ_RECT_ID,
        type: 'RECT',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        rotation: 0,
        zIndex: 1,
        propsJson: { stroke: '#111837', fill: '#EDE9FE', strokeWidth: 2 },
        deletedAt: null,
      },
      {
        id: OBJ_IMG_ID,
        type: 'IMAGE',
        x: 0,
        y: 0,
        width: 200,
        height: 120,
        rotation: 0,
        zIndex: 9,
        propsJson: { assetId: ASSET_ID_A, naturalWidth: 400, naturalHeight: 240 },
        deletedAt: new Date(),
      },
    ]);

    expect(snap.schemaVersion).toBe(1);
    expect(snap.gridEnabled).toBe(true);
    expect(snap.objects.map((o) => o.id)).toEqual([OBJ_RECT_ID, OBJ_STICKY_ID]);
    expect(getSnapshotByteSize(snap)).toBeGreaterThan(20);
  });

  it('compares JSONB objects independent of key order', () => {
    expect(deepEqualJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(deepEqualJson({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);
    expect(deepEqualJson([1, 2], [2, 1])).toBe(false);
  });

  it('prunes oldest AUTO checkpoints first and never evicts protected IDs', () => {
    const rows = [
      { id: 'm1', reason: 'MANUAL' as const },
      { id: 'a1', reason: 'AUTO' as const },
      { id: 'm2', reason: 'MANUAL' as const },
      { id: 'a2', reason: 'AUTO' as const },
      { id: 'pr', reason: 'PRE_RESTORE' as const },
      { id: 'rs', reason: 'RESTORE' as const },
    ];

    expect(selectVersionsToPrune(rows, 5, new Set(['pr', 'rs']))).toEqual(['a1']);
    expect(selectVersionsToPrune(rows, 4, new Set(['pr', 'rs']))).toEqual(['a1', 'a2']);
    expect(selectVersionsToPrune(rows, 3, new Set(['pr', 'rs']))).toEqual(['a1', 'a2', 'm1']);
    // Protected IDs survive even if maxPerDocument is smaller than protected count.
    expect(selectVersionsToPrune(rows, 1, new Set(['pr', 'rs']))).toEqual([
      'a1',
      'a2',
      'm1',
      'm2',
    ]);
  });

  it('computes forward diffs cleanly and skips missing IMAGE assets without creating dangling refs', () => {
    const target: BoardVersionObjectSnapshot[] = [
      {
        id: OBJ_RECT_ID,
        type: 'RECT',
        x: 50,
        y: 60,
        width: 120,
        height: 90,
        rotation: 0,
        zIndex: 1,
        props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
      },
      {
        id: OBJ_STICKY_ID,
        type: 'STICKY',
        x: 10,
        y: 10,
        width: 180,
        height: 150,
        rotation: 0,
        zIndex: 2,
        props: { text: 'Restored', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
      },
      {
        id: OBJ_IMG_ID,
        type: 'IMAGE',
        x: 200,
        y: 100,
        width: 300,
        height: 200,
        rotation: 0,
        zIndex: 3,
        props: { assetId: ASSET_ID_A, naturalWidth: 600, naturalHeight: 400 },
      },
    ];

    const diff = computeVersionDiff(
      [
        {
          id: OBJ_RECT_ID,
          type: 'RECT',
          x: 50,
          y: 60,
          width: 120,
          height: 90,
          rotation: 0,
          zIndex: 1,
          propsJson: { strokeWidth: 2, fill: '#EDE9FE', stroke: '#7C3AED' }, // identical modulo key order
          deletedAt: null,
        },
        {
          id: OBJ_STICKY_ID,
          type: 'STICKY',
          x: 10,
          y: 10,
          width: 180,
          height: 150,
          rotation: 0,
          zIndex: 2,
          propsJson: { text: 'Old', fill: '#FCE7F3', textColor: '#111837', fontSize: 15 },
          deletedAt: new Date(),
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'TEXT',
          x: 0,
          y: 0,
          width: 100,
          height: 30,
          rotation: 0,
          zIndex: 4,
          propsJson: { text: 'Extra', fill: '#111837', fontSize: 16 },
          deletedAt: null,
        },
      ],
      target,
      { skipMissingAssetIds: new Set([ASSET_ID_A]) },
    );

    expect(diff.toCreate).toEqual([]);
    expect(diff.toUpdate).toEqual([]);
    expect(diff.toRestore.map((o) => o.id)).toEqual([OBJ_STICKY_ID]);
    expect(diff.toDeleteIds).toEqual(['44444444-4444-4444-8444-444444444444']);
    expect(diff.skippedMissingImageIds).toEqual([OBJ_IMG_ID]);
  });

  it('collects only strictly validated IMAGE assetIds sorted ascending', () => {
    const ids = collectValidatedImageAssetIds([
      {
        id: OBJ_IMG_ID,
        type: 'IMAGE',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
        zIndex: 1,
        props: { assetId: ASSET_ID_B, naturalWidth: 100, naturalHeight: 100 },
      },
      {
        id: OBJ_RECT_ID,
        type: 'RECT',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
        zIndex: 2,
        // Forged assetId on RECT must be ignored
        props: { stroke: '#111837', fill: '#EDE9FE', strokeWidth: 2, assetId: ASSET_ID_A } as never,
      },
      {
        id: OBJ_STICKY_ID,
        type: 'IMAGE',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
        zIndex: 3,
        props: { assetId: ASSET_ID_A, naturalWidth: 200, naturalHeight: 200 },
      },
    ]);

    expect(ids).toEqual([ASSET_ID_A, ASSET_ID_B]);
  });
});

describe('Phase 6E.5 version.service unconfigured storage & 5 MB cap guards (mocked)', () => {
  const mockQueryRaw = vi.fn();
  const mockDocFindFirst = vi.fn();
  const mockVersionFindFirst = vi.fn();
  const mockVersionFindMany = vi.fn();
  const mockVersionCreate = vi.fn();
  const mockVersionDeleteMany = vi.fn();
  const mockObjFindMany = vi.fn();
  const mockActivityCreate = vi.fn();
  const mockLoggerWarn = vi.fn();

  const mockTx = {
    $queryRaw: mockQueryRaw,
    boardVersion: {
      findFirst: mockVersionFindFirst,
      findMany: mockVersionFindMany,
      create: mockVersionCreate,
      deleteMany: mockVersionDeleteMany,
    },
    canvasObject: {
      findMany: mockObjFindMany,
    },
    activityLog: {
      create: mockActivityCreate,
    },
  };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('never queries workspace_assets on preview or restore when storage is null', async () => {
    vi.doMock('../storage/assetStorage.js', () => ({ getAssetStorage: () => null }));
    vi.doMock('../config/db.js', () => ({
      getPrismaClient: () => ({
        canvasDocument: { findFirst: mockDocFindFirst },
        boardVersion: { findFirst: mockVersionFindFirst },
        $queryRaw: mockQueryRaw,
        $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      }),
    }));

    const { getBoardVersionDetail, restoreBoardVersion } = await import(
      '../services/version.service.js'
    );

    const imgSnapshot = {
      schemaVersion: 1,
      gridEnabled: true,
      objects: [
        {
          id: OBJ_IMG_ID,
          type: 'IMAGE',
          x: 0,
          y: 0,
          width: 200,
          height: 150,
          rotation: 0,
          zIndex: 1,
          props: { assetId: ASSET_ID_A, naturalWidth: 400, naturalHeight: 300 },
        },
      ],
    };

    mockDocFindFirst.mockResolvedValue({ id: OBJ_RECT_ID, revision: 3 });
    mockVersionFindFirst.mockResolvedValue({
      id: OBJ_STICKY_ID,
      documentId: OBJ_RECT_ID,
      revision: 2,
      label: 'With image',
      reason: 'MANUAL',
      objectCount: 1,
      createdAt: new Date(),
      createdBy: null,
      snapshotJson: imgSnapshot,
    });

    const detail = await getBoardVersionDetail(ASSET_ID_A, OBJ_RECT_ID, OBJ_STICKY_ID);
    expect(detail.storageConfigured).toBe(false);
    expect(detail.missingAssetIds).toEqual([ASSET_ID_A]);
    expect(mockQueryRaw).not.toHaveBeenCalled();

    // Strict restore rejects 503 STORAGE_NOT_CONFIGURED without querying workspace_assets
    // Level 1: workspaces FOR SHARE -> Level 2: canvas_documents FOR UPDATE
    mockQueryRaw.mockResolvedValueOnce([{ is_archived: false }]);
    mockQueryRaw.mockResolvedValueOnce([
      { id: OBJ_RECT_ID, title: 'Main Board', revision: 3, grid_enabled: true },
    ]);
    mockObjFindMany.mockResolvedValueOnce([]);

    await expect(
      restoreBoardVersion(ASSET_ID_A, OBJ_RECT_ID, OBJ_STICKY_ID, ASSET_ID_B, false, {
        expectedRevision: 3,
        skipMissingImages: false,
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'STORAGE_NOT_CONFIGURED' });

    const allSql = mockQueryRaw.mock.calls.map((c) => String(c[0])).join(' ');
    expect(allSql).not.toContain('workspace_assets');
  });

  it('skips AUTO checkpoint gracefully when snapshot exceeds 5 MB without throwing', async () => {
    vi.doMock('../utils/logger.js', () => ({
      logger: { warn: mockLoggerWarn, error: vi.fn(), info: vi.fn() },
    }));
    const { createAutoCheckpointInTx } = await import('../services/version.service.js');

    mockVersionFindFirst.mockResolvedValue(null);
    // ~1,600 oversized freehand points -> >5 MB serialized across objects
    const bigText = 'x'.repeat(5000);
    mockObjFindMany.mockResolvedValue(
      Array.from({ length: Math.ceil(VERSION_LIMITS.MAX_SNAPSHOT_BYTES / 5000) + 10 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        type: 'TEXT',
        x: 0,
        y: 0,
        width: 100,
        height: 40,
        rotation: 0,
        zIndex: i,
        propsJson: { text: bigText, fill: '#111837', fontSize: 16 },
        deletedAt: null,
      })),
    );

    const res = await createAutoCheckpointInTx(mockTx as never, {
      documentId: OBJ_RECT_ID,
      actorId: ASSET_ID_A,
      revision: 25,
      gridEnabled: true,
    });
    expect(res).toBeNull();
    expect(mockVersionCreate).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
  });
});
