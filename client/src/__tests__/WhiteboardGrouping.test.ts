import type { CanvasObjectDTO } from '@synclayer/shared';
import { describe, expect, it } from 'vitest';
import {
  buildGroupOps,
  buildUngroupOps,
  expandSelectionWithGroups,
  getObjectGroupId,
  getSelectedGroupInfo,
  instantiateClipboardOps,
  parseAndValidateClipboard,
  serializeClipboardObjects,
  toggleSelectionWithGroups,
} from '../components/whiteboard/engine/grouping';

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_WS_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const GRP_1 = '44444444-4444-4444-8444-444444444444';

function makeObj(
  id: string,
  x: number,
  y: number,
  groupId?: string,
): CanvasObjectDTO {
  return {
    id,
    documentId: DOC_ID,
    type: 'RECT',
    x,
    y,
    width: 120,
    height: 80,
    rotation: 12,
    zIndex: 1,
    props: {
      stroke: '#7C3AED',
      fill: '#EDE9FE',
      strokeWidth: 2,
      ...(groupId ? { groupId } : {}),
    },
    version: 1,
    revision: 1,
    createdById: null,
    updatedById: null,
    deletedAt: null,
    createdAt: '2026-12-28T05:00:00.000Z',
    updatedAt: '2026-12-28T05:00:00.000Z',
  };
}

describe('Milestone 6E.1 grouping & clipboard helpers', () => {
  const idA = '11111111-1111-4111-8111-111111111111';
  const idB = '22222222-2222-4222-8222-222222222223';
  const idC = '33333333-3333-4333-8333-333333333333';

  it('expands and toggles selection across shared groupId members', () => {
    const map: Record<string, CanvasObjectDTO> = {
      [idA]: makeObj(idA, 10, 20, GRP_1),
      [idB]: makeObj(idB, 160, 20, GRP_1),
      [idC]: makeObj(idC, 300, 20),
    };

    expect(expandSelectionWithGroups([idA], map).sort()).toEqual([idA, idB].sort());
    expect(toggleSelectionWithGroups([], idA, map).sort()).toEqual([idA, idB].sort());
    expect(toggleSelectionWithGroups([idA, idB, idC], idB, map)).toEqual([idC]);

    expect(getSelectedGroupInfo([idA, idB], map)).toEqual({
      canGroup: false,
      canUngroup: true,
      uniqueGroupIds: [GRP_1],
    });
    expect(getSelectedGroupInfo([idA, idB, idC], map).canGroup).toBe(true);
    expect(getSelectedGroupInfo([idA, idB, idC], map).canUngroup).toBe(true);
  });

  it('builds atomic group and ungroup UPDATE ops preserving styles and geometry', () => {
    const map: Record<string, CanvasObjectDTO> = {
      [idA]: makeObj(idA, 10, 20),
      [idC]: makeObj(idC, 300, 20),
    };

    const grouped = buildGroupOps([idA, idC], map);
    expect(grouped).not.toBeNull();
    expect(grouped!.ops).toHaveLength(2);
    for (const op of grouped!.ops) {
      expect(op.kind).toBe('UPDATE');
      if (op.kind === 'UPDATE') {
        expect((op.patch.props as { groupId?: string }).groupId).toBe(grouped!.groupId);
        expect((op.patch.props as { stroke?: string }).stroke).toBe('#7C3AED');
      }
    }

    const groupedMap: Record<string, CanvasObjectDTO> = {
      [idA]: makeObj(idA, 10, 20, grouped!.groupId),
      [idC]: makeObj(idC, 300, 20, grouped!.groupId),
    };
    const ungroupOps = buildUngroupOps([idA, idC], groupedMap);
    expect(ungroupOps).toHaveLength(2);
    for (const op of ungroupOps) {
      expect(op.kind).toBe('UPDATE');
      if (op.kind === 'UPDATE') {
        expect(op.patch.props?.groupId).toBeUndefined();
        expect((op.patch.props as { fill?: string }).fill).toBe('#EDE9FE');
      }
    }
  });

  it('validates clipboard payloads and rejects corrupted, cross-workspace, or cross-type data', () => {
    expect(parseAndValidateClipboard('not json', WS_ID)).toEqual([]);
    expect(parseAndValidateClipboard(JSON.stringify({ version: 2, workspaceId: WS_ID, objects: [] }), WS_ID)).toEqual([]);
    expect(
      parseAndValidateClipboard(
        JSON.stringify({
          version: 2,
          workspaceId: WS_ID,
          objects: [
            {
              id: idA,
              documentId: DOC_ID,
              type: 'RECT',
              x: Number.NaN,
              y: 10,
              width: 100,
              height: 100,
              props: { text: 'wrong', fill: '#111837', fontSize: 16 },
            },
          ],
        }),
        WS_ID,
      ),
    ).toEqual([]);
  });

  it('instantiates copied/duplicated groups with fresh object UUIDs and remapped fresh group UUIDs', () => {
    const map: Record<string, CanvasObjectDTO> = {
      [idA]: makeObj(idA, 10, 20, GRP_1),
      [idB]: makeObj(idB, 160, 20, GRP_1),
    };
    const raw = serializeClipboardObjects([idA], map, WS_ID);
    const parsed = parseAndValidateClipboard(raw, WS_ID);
    expect(parsed).toHaveLength(2);
    expect(parseAndValidateClipboard(raw, OTHER_WS_ID)).toEqual([]);

    const { ops, createdIds } = instantiateClipboardOps(parsed, DOC_ID, 10, { x: 28, y: 28 });
    expect(ops).toHaveLength(2);
    expect(createdIds).toHaveLength(2);
    expect(createdIds).not.toContain(idA);
    expect(createdIds).not.toContain(idB);

    const cloneGroups = ops.map((op) =>
      op.kind === 'CREATE' ? getObjectGroupId({ ...op.object, revision: 0, createdById: null, updatedById: null, updatedAt: '' }) : undefined,
    );
    expect(cloneGroups[0]).toBeDefined();
    expect(cloneGroups[0]).toBe(cloneGroups[1]);
    expect(cloneGroups[0]).not.toBe(GRP_1);
    if (ops[0]?.kind === 'CREATE') {
      expect(ops[0].object.x).toBe(38);
      expect(ops[0].object.y).toBe(48);
      expect(ops[0].object.rotation).toBe(12);
    }
  });
});
