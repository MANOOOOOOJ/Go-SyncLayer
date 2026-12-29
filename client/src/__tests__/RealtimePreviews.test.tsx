import { render, screen, act } from '@testing-library/react';
import { SYNC_LIMITS } from '@synclayer/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteCursorsOverlay } from '../components/whiteboard/RemoteCursorsOverlay';
import { EphemeralStore } from '../components/whiteboard/engine/ephemeralStore';
import { createThrottledEmitter } from '../components/whiteboard/engine/throttle';

describe('Phase 7B ephemeralStore, throttling & RemoteCursorsOverlay', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks cursors, strokes, and transform previews with seq monotonicity, caps, reconciliation, and stale pruning', () => {
    const store = new EphemeralStore();
    const docId = '11111111-1111-4111-8111-111111111111';
    const strokeId = '22222222-2222-4222-8222-222222222222';
    const objId = '33333333-3333-4333-8333-333333333333';
    const now = 10_000;

    // Cursor add + remove respects documentId
    store.applyCursorUpdate(
      {
        documentId: docId,
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        avatarUrl: null,
        color: '#8B5CF6',
        x: 100,
        y: 200,
        tool: 'FREEHAND',
        isDrawing: true,
      },
      now,
    );
    expect(store.getSnapshot().cursors).toHaveLength(1);
    store.applyCursorRemove({ documentId: 'other-doc', userId: 'u1', socketId: 's1' });
    expect(store.getSnapshot().cursors).toHaveLength(1);

    // Stroke start -> update -> stale seq ignored -> cancel removes cleanly
    store.applyStrokePreview(
      {
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 5,
        tool: 'FREEHAND',
        points: [0, 0, 10, 10],
        stroke: '#7C3AED',
        strokeWidth: 3,
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now,
    );
    store.applyStrokePreview(
      {
        documentId: docId,
        strokeId,
        phase: 'update',
        seq: 3, // stale
        tool: 'FREEHAND',
        points: [0, 0, 99, 99],
        stroke: '#7C3AED',
        strokeWidth: 3,
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now + 10,
    );
    expect(store.getSnapshot().strokes[0]?.points).toEqual([0, 0, 10, 10]);

    store.applyStrokePreview(
      {
        documentId: docId,
        strokeId,
        phase: 'cancel',
        seq: 6,
        tool: 'FREEHAND',
        points: [],
        stroke: '#7C3AED',
        strokeWidth: 3,
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now + 20,
    );
    expect(store.getSnapshot().strokes).toHaveLength(0);

    // Concurrent same-object transform preview resolves visually by latest timestamp & reconciles on REST save
    store.applyTransformPreview(
      {
        documentId: docId,
        phase: 'update',
        seq: 1,
        items: [{ objectId: objId, x: 10, y: 20, width: 100, height: 60 }],
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now,
    );
    store.applyTransformPreview(
      {
        documentId: docId,
        phase: 'update',
        seq: 1,
        items: [{ objectId: objId, x: 50, y: 80, width: 100, height: 60 }],
        userId: 'u2',
        socketId: 's2',
        name: 'Bob',
        color: '#3B82F6',
      },
      now + 50,
    );
    expect(store.getSnapshot().transformItems).toHaveLength(1);
    expect(store.getSnapshot().transformItems[0]).toMatchObject({
      objectId: objId,
      userId: 'u2',
      x: 50,
      y: 80,
    });

    // Authoritative REST save reconciles matching object preview immediately
    store.reconcileObjects([objId]);
    expect(store.getSnapshot().transformItems).toHaveLength(0);

    // Stale pruning clears idle cursors
    expect(store.pruneStale(now + SYNC_LIMITS.CURSOR_STALE_MS + 100)).toBe(true);
    expect(store.getSnapshot().cursors).toHaveLength(0);

    // preview_clear removes both active strokes & transforms for that socket/doc
    store.applyStrokePreview(
      {
        documentId: docId,
        strokeId,
        phase: 'start',
        seq: 1,
        tool: 'RECT',
        points: [0, 0, 50, 50],
        stroke: '#7C3AED',
        strokeWidth: 2,
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now,
    );
    store.applyTransformPreview(
      {
        documentId: docId,
        phase: 'start',
        seq: 1,
        items: [{ objectId: objId, x: 5, y: 5 }],
        userId: 'u1',
        socketId: 's1',
        name: 'Alice',
        color: '#8B5CF6',
      },
      now,
    );
    store.applyPreviewClear({ documentId: docId, userId: 'u1', socketId: 's1' });
    expect(store.getSnapshot().strokes).toHaveLength(0);
    expect(store.getSnapshot().transformItems).toHaveLength(0);

    // Active stroke cap prevents unbounded growth
    for (let i = 0; i < SYNC_LIMITS.MAX_ACTIVE_REMOTE_PREVIEWS + 10; i++) {
      store.applyStrokePreview(
        {
          documentId: docId,
          strokeId: `stroke-${i}`,
          phase: 'start',
          seq: 1,
          tool: 'FREEHAND',
          points: [0, 0, 1, 1],
          stroke: '#7C3AED',
          strokeWidth: 2,
          userId: 'u1',
          socketId: 's1',
          name: 'Alice',
          color: '#8B5CF6',
        },
        now + i,
      );
    }
    expect(store.getSnapshot().strokes.length).toBe(SYNC_LIMITS.MAX_ACTIVE_REMOTE_PREVIEWS);
    store.dispose();
  });

  it('throttles rapid events with trailing flush and immediate start/end bypass', () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const emitter = createThrottledEmitter<number>((v) => sent.push(v), 40);

    emitter.schedule(1);
    emitter.schedule(2);
    emitter.schedule(3);
    expect(sent).toEqual([1]);

    vi.advanceTimersByTime(40);
    expect(sent).toEqual([1, 3]);

    emitter.flushImmediate(99);
    expect(sent).toEqual([1, 3, 99]);
    emitter.schedule(100);
    emitter.cancel();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([1, 3, 99]);
  });

  it('projects remote world-coordinate cursors accurately across pan & zoom', async () => {
    const store = new EphemeralStore();
    const docId = '11111111-1111-4111-8111-111111111111';
    const { rerender } = render(
      <RemoteCursorsOverlay
        store={store}
        viewport={{ x: 50, y: 20, scale: 2 }}
        stageWidth={1440}
        stageHeight={900}
      />,
    );

    act(() => {
      store.applyCursorUpdate({
        documentId: docId,
        userId: 'u-bob',
        socketId: 's-bob',
        name: 'Bob',
        avatarUrl: null,
        color: '#3B82F6',
        x: 100,
        y: 80,
        tool: 'RECT',
        isDrawing: false,
      });
    });

    const el = await screen.findByTestId('remote-cursor-u-bob');
    // screen = world * scale + offset = (100*2 + 50, 80*2 + 20) = (250, 180)
    expect(el.style.transform).toBe('translate3d(250px, 180px, 0px)');
    expect(screen.getByText('Bob')).toBeInTheDocument();

    // Changing viewport updates screen position smoothly without changing world coords
    rerender(
      <RemoteCursorsOverlay
        store={store}
        viewport={{ x: -20, y: 10, scale: 0.5 }}
        stageWidth={1440}
        stageHeight={900}
      />,
    );
    // (100*0.5 - 20, 80*0.5 + 10) = (30, 50)
    expect(screen.getByTestId('remote-cursor-u-bob').style.transform).toBe(
      'translate3d(30px, 50px, 0px)',
    );
    store.dispose();
  });
});
