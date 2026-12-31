import {
  IMAGE_LIMITS,
  SYNC_LIMITS,
  VERSION_LIMITS,
  type BoardCommentDTO,
  type BoardVersionDetailDTO,
  type BoardVersionSummaryDTO,
  type CanvasOp,
  type CanvasViewport,
  type CommentReactionEmoji,
  type DocumentSnapshotDTO,
  type ImageProps,
  type StickyProps,
  type StrokePreviewPayload,
  type TextProps,
  type TransformPreviewPayload,
} from '@synclayer/shared';
import { ArrowLeft, ImagePlus, Loader2, X } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Badge, Button, ButtonLink, Card, Skeleton } from '../components/ui';
import { CommentPinsOverlay } from '../components/whiteboard/CommentPinsOverlay';
import type { PendingCommentTarget } from '../components/whiteboard/CommentsDrawer';
import { InlineTextEditor } from '../components/whiteboard/InlineTextEditor';
import { KeyboardShortcutsModal } from '../components/whiteboard/KeyboardShortcutsModal';
import { PresentationBar } from '../components/whiteboard/PresentationBar';
import { StylePopover } from '../components/whiteboard/StylePopover';
import { ViewportControls } from '../components/whiteboard/ViewportControls';
import { WhiteboardCanvas } from '../components/whiteboard/WhiteboardCanvas';
import { WhiteboardShell } from '../components/whiteboard/WhiteboardShell';
import { WhiteboardToolbar } from '../components/whiteboard/WhiteboardToolbar';

const CommentsDrawer = lazy(() =>
  import('../components/whiteboard/CommentsDrawer').then((m) => ({ default: m.CommentsDrawer })),
);
const ExportModal = lazy(() =>
  import('../components/whiteboard/ExportModal').then((m) => ({ default: m.ExportModal })),
);
const VersionHistoryDrawer = lazy(() =>
  import('../components/whiteboard/VersionHistoryDrawer').then((m) => ({
    default: m.VersionHistoryDrawer,
  })),
);
const VersionPreviewOverlay = lazy(() =>
  import('../components/whiteboard/VersionPreviewOverlay').then((m) => ({
    default: m.VersionPreviewOverlay,
  })),
);
import {
  AutosaveQueue,
  buildBoardRecoverySnapshot,
  type QueueSnapshot,
} from '../components/whiteboard/engine/autosaveQueue';
import { reconcileBatchAck } from '../components/whiteboard/engine/conflictReconcile';
import {
  createInitialDocumentState,
  documentReducer,
  getActiveObjects,
  getNextZIndex,
} from '../components/whiteboard/engine/documentReducer';
import { EphemeralStore } from '../components/whiteboard/engine/ephemeralStore';
import { getObjectBounds, screenToWorld } from '../components/whiteboard/engine/geometry';
import {
  buildGroupOps,
  buildUngroupOps,
  getSelectedGroupInfo,
  instantiateClipboardOps,
  loadClipboardSession,
  parseAndValidateClipboard,
  saveClipboardSession,
  serializeClipboardObjects,
} from '../components/whiteboard/engine/grouping';
import {
  evictAllAssets,
  evictWorkspaceAssets,
} from '../components/whiteboard/engine/imageCache';
import {
  createHistoryState,
  getHistoryObjectIds,
  markObjectsSuperseded,
  popRedo,
  popUndo,
  pushHistoryEntry,
  type HistoryState,
} from '../components/whiteboard/engine/historyManager';
import { SyncReconciler } from '../components/whiteboard/engine/syncReconciler';
import { createHybridCanvasTransport } from '../components/whiteboard/engine/syncTransport';
import {
  DEFAULT_STYLE_PREFS,
  type StylePrefs,
  type ToolType,
} from '../components/whiteboard/engine/types';
import { useStageSize } from '../components/whiteboard/engine/useStageSize';
import {
  DEFAULT_VIEWPORT,
  fitViewportToObjects,
  loadLocalViewport,
  saveLocalViewport,
  zoomAroundPoint,
} from '../components/whiteboard/engine/viewport';
import { useAuth } from '../context/AuthContext';
import { useRealtime } from '../context/RealtimeContext';
import { ApiClientError } from '../services/api';
import { uploadWorkspaceAsset } from '../services/assetService';
import {
  addCommentReaction,
  createBoardComment,
  deleteBoardComment,
  listBoardComments,
  removeCommentReaction,
  resolveBoardComment,
  updateBoardComment,
  type CommentFilter,
} from '../services/commentService';
import {
  createRestCanvasTransport,
  type CanvasTransport,
} from '../services/documentService';
import {
  createManualVersion,
  getBoardVersionDetail,
  listBoardVersions,
  restoreBoardVersion,
} from '../services/versionService';

// Standardized shortcuts: V Select, P/H Pan, F Freehand, E Eraser, R Rect, O Circle, L Line, A Arrow, T Text, N Sticky.
const KEY_TO_TOOL: Record<string, ToolType> = {
  v: 'SELECT',
  p: 'PAN',
  h: 'PAN',
  f: 'FREEHAND',
  e: 'ERASER',
  r: 'RECT',
  o: 'CIRCLE',
  l: 'LINE',
  a: 'ARROW',
  t: 'TEXT',
  n: 'STICKY',
};

const INITIAL_QUEUE_SNAPSHOT: QueueSnapshot = {
  status: 'saved',
  pendingCount: 0,
  inFlightCount: 0,
  retryAttempt: 0,
  lastError: null,
  lastErrorCode: null,
  lastSavedAt: null,
  hasUnsaved: false,
  outcomeUnknown: false,
  outcomeUnknownSince: null,
};

const noop = () => {};

export function WhiteboardPage() {
  const { id: workspaceId, documentId } = useParams<{ id: string; documentId: string }>();
  const { user, isAuthenticated } = useAuth();
  const {
    connectionState,
    joinWorkspace,
    leaveWorkspace,
    setPresenceStatus,
    getWorkspacePresence,
    subscribeMemberChanged,
    subscribeWorkspaceUpdated,
    subscribeWorkspaceArchived,
    emitCursorMove,
    emitStrokePreview,
    emitTransformPreview,
    emitCanvasOps,
    subscribeCanvasOpsApplied,
    subscribeCanvasSyncRequired,
    subscribeCursorUpdate,
    subscribeCursorRemove,
    subscribeStrokePreview,
    subscribeTransformPreview,
    subscribePreviewClear,
  } = useRealtime();
  const currentUserId = user?.id ?? null;

  // Phase 7B: isolated imperative store outside docState (zero full-board redraws).
  const ephemeralStoreRef = useRef<EphemeralStore | null>(null);
  const ephemeralStore = useMemo(() => new EphemeralStore(), [documentId]);
  ephemeralStoreRef.current = ephemeralStore;
  useEffect(() => {
    return () => {
      ephemeralStore.dispose();
      if (ephemeralStoreRef.current === ephemeralStore) {
        ephemeralStoreRef.current = null;
      }
    };
  }, [ephemeralStore]);

  const stageSize = useStageSize();

  const [snapshot, setSnapshot] = useState<DocumentSnapshotDTO | null>(null);
  const [docState, dispatchDoc] = useReducer(documentReducer, undefined, () =>
    createInitialDocumentState([], 0),
  );
  const [historyState, setHistoryState] = useState<HistoryState>(() => createHistoryState());
  const [queueSnapshot, setQueueSnapshot] = useState<QueueSnapshot>(INITIAL_QUEUE_SNAPSHOT);
  const [conflictCount, setConflictCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [outcomeUnknownStale, setOutcomeUnknownStale] = useState(false);
  const [isBrowserOffline, setIsBrowserOffline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [isSyncingDelta, setIsSyncingDelta] = useState(false);

  const [viewport, setViewport] = useState<CanvasViewport>(DEFAULT_VIEWPORT);
  const [gridEnabled, setGridEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTool, setActiveTool] = useState<ToolType>('SELECT');
  const [stylePrefs, setStylePrefs] = useState<StylePrefs>(DEFAULT_STYLE_PREFS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(() =>
    workspaceId ? loadClipboardSession(workspaceId) !== null : false,
  );

  // Image upload state (Phase 6E.3)
  const [uploadState, setUploadState] = useState<{
    status: 'idle' | 'uploading' | 'error';
    progress: number;
    error: string | null;
    failedFile: File | null;
    failedPoint: { x: number; y: number } | null;
  }>({
    status: 'idle',
    progress: 0,
    error: null,
    failedFile: null,
    failedPoint: null,
  });
  const [dragOverCanvas, setDragOverCanvas] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Comments state (Phase 6E.2)
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<BoardCommentDTO[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentsFilter, setCommentsFilter] = useState<CommentFilter>('open');
  const [commentPerms, setCommentPerms] = useState({
    canComment: false,
    canResolve: false,
    canModerate: false,
  });
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [pinModeActive, setPinModeActive] = useState(false);
  const [pendingCommentTarget, setPendingCommentTarget] = useState<PendingCommentTarget>({
    kind: 'board',
  });

  // Version history state (Phase 6E.5) — strictly authenticated workspace members only.
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<BoardVersionSummaryDTO[]>([]);
  const [versionsMeta, setVersionsMeta] = useState<{
    maxPerDocument: number;
    autoIntervalRevisions: number;
  }>({
    maxPerDocument: VERSION_LIMITS.MAX_PER_DOCUMENT,
    autoIntervalRevisions: VERSION_LIMITS.AUTO_INTERVAL_REVISIONS,
  });
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  const [previewDetail, setPreviewDetail] = useState<BoardVersionDetailDTO | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Presentation Mode state (Phase 6E.6) — strictly read-only, zero mutations or localStorage writes.
  const [presenting, setPresenting] = useState(false);
  const [presentationViewport, setPresentationViewport] = useState<CanvasViewport>(DEFAULT_VIEWPORT);
  const [presentationGridEnabled, setPresentationGridEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const prePresentationViewportRef = useRef<CanvasViewport>(DEFAULT_VIEWPORT);
  const prePresentationToolRef = useRef<ToolType>('SELECT');
  const prePresentationSelectedRef = useRef<string[]>([]);
  const presentationViewportDirtyRef = useRef(false);
  const presentationFitInitializedRef = useRef(false);
  const presentButtonRef = useRef<HTMLButtonElement | null>(null);
  const exitPresentationButtonRef = useRef<HTMLButtonElement | null>(null);
  const fullscreenSupported =
    typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  const initializedViewportForDoc = useRef<string | null>(null);
  const docStateRef = useRef(docState);
  docStateRef.current = docState;
  const historyRef = useRef(historyState);
  historyRef.current = historyState;
  const serverKnownIdsRef = useRef<Set<string>>(new Set());
  const clipboardRef = useRef<string | null>(
    workspaceId ? loadClipboardSession(workspaceId) : null,
  );
  const pasteCountRef = useRef(0);
  const viewportRef = useRef<CanvasViewport>(viewport);
  viewportRef.current = viewport;
  const transportRef = useRef<CanvasTransport | null>(null);
  const queueRef = useRef<AutosaveQueue | null>(null);
  const reconcilerRef = useRef<SyncReconciler | null>(null);
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const connectionStateRef = useRef(connectionState);
  connectionStateRef.current = connectionState;
  const joinedDocIdRef = useRef<string | null>(null);
  const gridEnabledRef = useRef(gridEnabled);
  gridEnabledRef.current = gridEnabled;
  const emitCanvasOpsRef = useRef(emitCanvasOps);
  emitCanvasOpsRef.current = emitCanvasOps;

  // Isolate clipboard and blob URL image cache per workspace and authenticated user.
  useEffect(() => {
    const nextClip = workspaceId ? loadClipboardSession(workspaceId) : null;
    clipboardRef.current = nextClip;
    pasteCountRef.current = 0;
    setHasClipboard(nextClip !== null);

    return () => {
      if (workspaceId) {
        evictWorkspaceAssets(workspaceId);
      }
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!currentUserId) {
      clipboardRef.current = null;
      setHasClipboard(false);
      evictAllAssets();
    }
  }, [currentUserId]);

  const canWrite = Boolean(snapshot?.workspace.canWrite);
  const canReadVersions = Boolean(isAuthenticated && snapshot?.workspace.myRole !== null);

  const announce = useCallback((message: string) => {
    setLiveAnnouncement(message);
  }, []);

  useEffect(() => {
    if (!workspaceId || !documentId) return;

    const restTransport = createRestCanvasTransport(workspaceId, documentId);
    const transport = createHybridCanvasTransport({
      workspaceId,
      documentId,
      isSocketReady: () =>
        isAuthenticatedRef.current &&
        connectionStateRef.current === 'connected' &&
        joinedDocIdRef.current === documentId,
      emitCanvasOps: (payload, timeoutMs) => emitCanvasOpsRef.current(payload, timeoutMs),
      restTransport,
    });
    transportRef.current = transport;

    const queue = new AutosaveQueue({
      transport,
      getBaseRevision: () => reconcilerRef.current?.getLastSyncedRevision() ?? docStateRef.current.revision,
      getServerKnownIds: () => serverKnownIdsRef.current,
      onStatusChange: setQueueSnapshot,
      onBatchAck: (sentOps, response, remainingPendingIds) => {
        const reconciler = reconcilerRef.current;
        if (reconciler) {
          reconciler.handleBatchAck(sentOps, response, remainingPendingIds);
          return;
        }
        const result = reconcileBatchAck(sentOps, response, remainingPendingIds);
        for (const obj of response.appliedObjects) serverKnownIdsRef.current.add(obj.id);
        for (const rej of response.rejected) {
          if (rej.serverObject) serverKnownIdsRef.current.add(rej.serverObject.id);
        }
        queue.rebasePendingVersions(result.rebaseVersions);
        if (result.dropPendingIds.length > 0) queue.dropPendingForObjects(result.dropPendingIds);
        dispatchDoc({
          type: 'APPLY_SERVER_OBJECTS',
          objects: result.objectsToApply,
          revision: response.documentRevision,
          versionUpdates: result.rebaseVersions,
          onlyIfNewerVersion: true,
        });
        ephemeralStoreRef.current?.reconcileObjects(result.objectsToApply.map((o) => o.id));
        if (result.supersededObjectIds.length > 0) {
          setHistoryState((prev) => markObjectsSuperseded(prev, result.supersededObjectIds));
        }
      },
      onFatalError: (status, message) => {
        if (status === 'auth_error') {
          setNotice('Session expired — sign in again to save pending edits.');
        } else if (status === 'read_only_error') {
          setNotice(message || 'This board is now read-only. Local edits are preserved on screen.');
        } else {
          setNotice(message || 'Unable to save edits. Please sync or review your changes.');
        }
      },
    });
    queueRef.current = queue;

    const reconciler = new SyncReconciler({
      documentId,
      loadSnapshot: (sinceRevision, signal) => transport.loadSnapshot(sinceRevision, signal),
      getLocalObjects: () => docStateRef.current.objectsById,
      getLocalGridEnabled: () => gridEnabledRef.current,
      getPendingObjectIds: () => queue.getPendingObjectIds(),
      getServerKnownIds: () => serverKnownIdsRef.current,
      getHistoryObjectIds: () => getHistoryObjectIds(historyRef.current),
      getSupersededObjectIds: () => historyRef.current.supersededObjectIds,
      addServerKnownIds: (ids) => {
        for (const id of ids) serverKnownIdsRef.current.add(id);
      },
      canRunSync: () => true,
      isForegroundEligible: () =>
        isAuthenticatedRef.current &&
        connectionStateRef.current === 'connected' &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible',
      applyMetadataPreserveViewport: (doc, workspace) => {
        setGridEnabled(doc.gridEnabled);
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                document: {
                  ...prev.document,
                  title: doc.title,
                  gridEnabled: doc.gridEnabled,
                  revision: doc.revision,
                  updatedAt: doc.updatedAt,
                },
                workspace,
              }
            : prev,
        );
      },
      applyServerObjects: (args) => {
        dispatchDoc({
          type: 'APPLY_SERVER_OBJECTS',
          ...args,
        });
      },
      replaceMergedSnapshot: (objectsById, revision) => {
        dispatchDoc({
          type: 'REPLACE_MERGED',
          objectsById,
          revision,
        });
      },
      markHistorySuperseded: (objectIds) => {
        setHistoryState((prev) => markObjectsSuperseded(prev, objectIds));
      },
      resetHistory: () => {
        setHistoryState(createHistoryState());
      },
      pruneSelectedIds: (deletedIds) => {
        const drop = new Set(deletedIds);
        setSelectedIds((prev) => {
          const next = prev.filter((id) => !drop.has(id));
          return next.length === prev.length ? prev : next;
        });
        setEditingTextId((prev) => (prev && drop.has(prev) ? null : prev));
      },
      reconcileEphemerals: (objectIds) => {
        ephemeralStoreRef.current?.reconcileObjects(objectIds);
      },
      onAckProcessed: (result) => {
        queue.rebasePendingVersions(result.rebaseVersions);
        if (result.dropPendingIds.length > 0) {
          queue.dropPendingForObjects(result.dropPendingIds);
        }
        if (result.conflictCount > 0) {
          setConflictCount((prev) => prev + result.conflictCount);
          const msg = `${result.conflictCount} pending edit${result.conflictCount === 1 ? '' : 's'} expired or conflicted with newer server changes. Latest server state was kept.`;
          setNotice(msg);
          announce(msg);
        } else if (result.hardRejections.length > 0) {
          const first = result.hardRejections[0]!;
          const msg =
            first.reason === 'ID_CONFLICT'
              ? 'This object conflicted with an existing server object. Latest server state was kept.'
              : first.message;
          setNotice(msg);
          announce(msg);
        }
      },
      onNotice: (msg) => {
        setNotice(msg);
        announce(msg);
      },
      onSyncError: (err) => {
        setNotice(
          err instanceof ApiClientError ? err.message : 'Unable to sync latest changes.',
        );
      },
    });
    reconcilerRef.current = reconciler;

    const onOffline = () => {
      setIsBrowserOffline(true);
      queue.handleOffline();
      reconciler.syncEligibilityUpdated();
      announce('You are offline. Edits are kept locally.');
    };
    const onOnline = () => {
      setIsBrowserOffline(false);
      queue.handleOnline();
      reconciler.syncEligibilityUpdated();
      reconciler.requestSync('RECONNECT');
      announce('Back online — syncing changes.');
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (queue.getSnapshot().hasUnsaved) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = () => {
      if (queue.getSnapshot().hasUnsaved) {
        queue.flushKeepalive();
      }
    };
    const onVisibilityChange = () => {
      reconciler.handleVisibilityChange(document.visibilityState);
      if (document.visibilityState === 'hidden' && queue.getSnapshot().hasUnsaved) {
        queue.flushKeepalive();
      }
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (queue.getSnapshot().hasUnsaved) {
        queue.flushKeepalive();
      }
      reconciler.dispose();
      queue.dispose();
      joinedDocIdRef.current = null;
      if (reconcilerRef.current === reconciler) reconcilerRef.current = null;
      if (queueRef.current === queue) queueRef.current = null;
      if (transportRef.current === transport) transportRef.current = null;
    };
  }, [workspaceId, documentId, announce]);

  const loadSnapshot = useCallback(
    async (signal?: AbortSignal) => {
      if (!workspaceId || !documentId) return;
      setLoading(true);
      setError(null);
      try {
        const transport =
          transportRef.current ?? createRestCanvasTransport(workspaceId, documentId);
        const data = await transport.loadSnapshot(undefined, signal);
        if (signal?.aborted) return;

        serverKnownIdsRef.current = new Set(data.objects.map((o) => o.id));
        setSnapshot(data);
        setGridEnabled(data.document.gridEnabled);
        dispatchDoc({
          type: 'HYDRATE',
          objects: data.objects,
          revision: data.document.revision,
        });
        reconcilerRef.current?.markHydrated(data.document.revision);
        setHistoryState(createHistoryState());
        setConflictCount(0);
        setNotice(null);
        setQueueSnapshot(INITIAL_QUEUE_SNAPSHOT);
        setSelectedIds([]);
        setEditingTextId(null);
        initializedViewportForDoc.current = null;
      } catch (err) {
        if (!signal?.aborted) {
          setSnapshot(null);
          setError(
            err instanceof ApiClientError ? err.message : 'Unable to load this whiteboard.',
          );
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [workspaceId, documentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSnapshot(controller.signal);
    return () => controller.abort();
  }, [loadSnapshot, currentUserId]);

  const loadComments = useCallback(
    async (signal?: AbortSignal) => {
      if (!workspaceId || !documentId) return;
      setCommentsLoading(true);
      setCommentsError(null);
      try {
        const data = await listBoardComments(workspaceId, documentId, 'all', signal);
        if (signal?.aborted) return;
        setComments(data.comments);
        setCommentPerms(data.permissions);
      } catch (err) {
        if (!signal?.aborted) {
          setComments([]);
          setCommentPerms({ canComment: false, canResolve: false, canModerate: false });
          setCommentsError(
            err instanceof ApiClientError ? err.message : 'Unable to load comments.',
          );
        }
      } finally {
        if (!signal?.aborted) setCommentsLoading(false);
      }
    },
    [workspaceId, documentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadComments(controller.signal);
    return () => controller.abort();
  }, [loadComments, currentUserId]);

  const loadVersions = useCallback(
    async (signal?: AbortSignal) => {
      if (!workspaceId || !documentId || !canReadVersions) {
        setVersions([]);
        return;
      }
      setVersionsLoading(true);
      setVersionsError(null);
      try {
        const data = await listBoardVersions(workspaceId, documentId, signal);
        if (signal?.aborted) return;
        setVersions(data.versions);
        setVersionsMeta({
          maxPerDocument: data.maxPerDocument,
          autoIntervalRevisions: data.autoIntervalRevisions,
        });
      } catch (err) {
        if (!signal?.aborted) {
          setVersionsError(
            err instanceof ApiClientError ? err.message : 'Unable to load version history.',
          );
        }
      } finally {
        if (!signal?.aborted) setVersionsLoading(false);
      }
    },
    [workspaceId, documentId, canReadVersions],
  );

  // Clear stale version history, preview & presentation state when workspace, document, or auth changes.
  useEffect(() => {
    setVersions([]);
    setVersionsError(null);
    setVersionsOpen(false);
    setPreviewVersionId(null);
    setPreviewDetail(null);
    setPreviewError(null);
    setPresenting(false);
  }, [workspaceId, documentId, currentUserId, canReadVersions]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!versionsOpen || !canReadVersions) return;
    const controller = new AbortController();
    void loadVersions(controller.signal);
    return () => controller.abort();
  }, [versionsOpen, canReadVersions, loadVersions]);

  const handleCreateManualVersion = useCallback(
    async (label: string) => {
      if (!workspaceId || !documentId) return;
      setVersionsError(null);
      const created = await createManualVersion(workspaceId, documentId, label);
      await loadVersions();
      const msg = `Saved version "${created.label}" (rev ${created.revision})`;
      setNotice(msg);
      announce(msg);
    },
    [workspaceId, documentId, loadVersions, announce],
  );

  const handleOpenVersionPreview = useCallback(
    async (versionId: string) => {
      if (!workspaceId || !documentId || !canReadVersions) return;
      setPreviewVersionId(versionId);
      setPreviewDetail(null);
      setPreviewError(null);
      setPreviewLoading(true);
      try {
        const detail = await getBoardVersionDetail(workspaceId, documentId, versionId);
        setPreviewDetail(detail);
      } catch (err) {
        setPreviewError(
          err instanceof ApiClientError ? err.message : 'Unable to load version snapshot.',
        );
      } finally {
        setPreviewLoading(false);
      }
    },
    [workspaceId, documentId, canReadVersions],
  );

  const handleCloseVersionPreview = useCallback(() => {
    setPreviewVersionId(null);
    setPreviewDetail(null);
    setPreviewError(null);
    setPreviewLoading(false);
  }, []);

  const handleRestoreVersion = useCallback(
    async (opts: { versionId: string; expectedRevision: number; skipMissingImages: boolean }) => {
      if (!workspaceId || !documentId) return;
      if (queueRef.current?.getSnapshot().hasUnsaved) {
        throw new Error('Wait for pending edits to finish saving before restoring a version.');
      }

      const res = await restoreBoardVersion(workspaceId, documentId, opts.versionId, {
        expectedRevision: opts.expectedRevision,
        skipMissingImages: opts.skipMissingImages,
      });

      if (!res.noOp) {
        serverKnownIdsRef.current = new Set(res.objects.map((o) => o.id));
        dispatchDoc({
          type: 'HYDRATE',
          objects: res.objects,
          revision: res.document.revision,
        });
        reconcilerRef.current?.markHydrated(res.document.revision);
        setGridEnabled(res.document.gridEnabled);
        setHistoryState(createHistoryState());
        setSelectedIds([]);
        setEditingTextId(null);
        setConflictCount(0);
      }

      handleCloseVersionPreview();
      if (versionsOpen) {
        void loadVersions();
      }
      const msg = res.noOp
        ? 'Board already matches this version.'
        : res.skippedMissingImageIds.length > 0
          ? `Restored board to rev ${res.document.revision} (skipped ${res.skippedMissingImageIds.length} missing image${res.skippedMissingImageIds.length === 1 ? '' : 's'}).`
          : `Restored board to rev ${res.document.revision}. PRE_RESTORE backup saved.`;
      setNotice(msg);
      announce(msg);
    },
    [workspaceId, documentId, handleCloseVersionPreview, versionsOpen, loadVersions, announce],
  );

  const openCommentCount = useMemo(
    () => comments.filter((c) => c.resolvedAt === null).length,
    [comments],
  );
  const resolvedCommentCount = useMemo(
    () => comments.filter((c) => c.resolvedAt !== null).length,
    [comments],
  );
  const filteredComments = useMemo(() => {
    if (commentsFilter === 'open') return comments.filter((c) => c.resolvedAt === null);
    if (commentsFilter === 'resolved') return comments.filter((c) => c.resolvedAt !== null);
    return comments;
  }, [comments, commentsFilter]);

  const handleCreateComment = useCallback(
    async (payload: {
      body: string;
      parentId?: string;
      objectId?: string;
      anchorX?: number;
      anchorY?: number;
    }) => {
      if (!workspaceId || !documentId) return;
      setCommentsError(null);
      const created = await createBoardComment(workspaceId, documentId, payload);
      setComments((prev) => {
        if (created.parentId) {
          return prev.map((t) =>
            t.id === created.parentId
              ? { ...t, replies: [...(t.replies ?? []), created] }
              : t,
          );
        }
        return [created, ...prev];
      });
      if (!created.parentId) {
        setCommentsFilter('open');
        setActiveCommentId(created.id);
      }
      announce(created.parentId ? 'Reply posted' : 'Comment posted');
    },
    [workspaceId, documentId, announce],
  );

  const handleUpdateComment = useCallback(
    async (commentId: string, body: string) => {
      if (!workspaceId || !documentId) return;
      setCommentsError(null);
      try {
        const updated = await updateBoardComment(workspaceId, documentId, commentId, body);
        setComments((prev) =>
          prev.map((t) => {
            if (t.id === updated.id) return { ...updated, replies: t.replies ?? updated.replies };
            if (updated.parentId && t.id === updated.parentId) {
              return {
                ...t,
                replies: (t.replies ?? []).map((r) => (r.id === updated.id ? updated : r)),
              };
            }
            return t;
          }),
        );
        announce('Comment updated');
      } catch (err) {
        setCommentsError(err instanceof ApiClientError ? err.message : 'Unable to update comment.');
        throw err;
      }
    },
    [workspaceId, documentId, announce],
  );

  const handleDeleteComment = useCallback(
    async (commentId: string) => {
      if (!workspaceId || !documentId) return;
      setCommentsError(null);
      try {
        const res = await deleteBoardComment(workspaceId, documentId, commentId);
        setComments((prev) => {
          if (res.parentId) {
            return prev.map((t) =>
              t.id === res.parentId
                ? { ...t, replies: (t.replies ?? []).filter((r) => r.id !== res.deletedId) }
                : t,
            );
          }
          return prev.filter((t) => t.id !== res.deletedId);
        });
        if (activeCommentId === res.deletedId) setActiveCommentId(null);
        announce('Comment deleted');
      } catch (err) {
        setCommentsError(err instanceof ApiClientError ? err.message : 'Unable to delete comment.');
      }
    },
    [workspaceId, documentId, activeCommentId, announce],
  );

  const handleResolveComment = useCallback(
    async (commentId: string, resolved: boolean) => {
      if (!workspaceId || !documentId) return;
      setCommentsError(null);
      try {
        const updated = await resolveBoardComment(workspaceId, documentId, commentId, resolved);
        setComments((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
        announce(resolved ? 'Discussion resolved' : 'Discussion reopened');
      } catch (err) {
        setCommentsError(
          err instanceof ApiClientError ? err.message : 'Unable to update discussion status.',
        );
      }
    },
    [workspaceId, documentId, announce],
  );

  const handleToggleReaction = useCallback(
    async (commentId: string, emoji: CommentReactionEmoji, currentlyReacted: boolean) => {
      if (!workspaceId || !documentId) return;
      setCommentsError(null);
      try {
        const res = currentlyReacted
          ? await removeCommentReaction(workspaceId, documentId, commentId, emoji)
          : await addCommentReaction(workspaceId, documentId, commentId, emoji);
        setComments((prev) =>
          prev.map((t) => {
            if (t.id === res.commentId) return { ...t, reactions: res.reactions };
            return {
              ...t,
              replies: (t.replies ?? []).map((r) =>
                r.id === res.commentId ? { ...r, reactions: res.reactions } : r,
              ),
            };
          }),
        );
      } catch (err) {
        setCommentsError(
          err instanceof ApiClientError ? err.message : 'Unable to update reaction.',
        );
      }
    },
    [workspaceId, documentId],
  );

  const handleFocusComment = useCallback(
    (comment: BoardCommentDTO) => {
      setActiveCommentId(comment.id);
      if (comment.resolvedAt) setCommentsFilter('resolved');
      setCommentsOpen(true);

      let worldX: number | null = null;
      let worldY: number | null = null;
      if (comment.objectId) {
        const obj = docStateRef.current.objectsById[comment.objectId];
        if (obj && obj.deletedAt === null) {
          const b = getObjectBounds(obj);
          worldX = (b.minX + b.maxX) / 2;
          worldY = (b.minY + b.maxY) / 2;
          if (canWrite) setSelectedIds([obj.id]);
        }
      } else if (comment.anchorX !== null && comment.anchorY !== null) {
        worldX = comment.anchorX;
        worldY = comment.anchorY;
      }

      if (worldX !== null && worldY !== null && stageSize.width > 0 && stageSize.height > 0) {
        const next: CanvasViewport = {
          x: stageSize.width / 2 - worldX * viewport.scale,
          y: stageSize.height / 2 - worldY * viewport.scale,
          scale: viewport.scale,
        };
        setViewport(next);
        if (documentId) saveLocalViewport(documentId, next);
      }
    },
    [canWrite, stageSize.width, stageSize.height, viewport.scale, documentId],
  );

  const handleSyncLatest = useCallback(async () => {
    const reconciler = reconcilerRef.current;
    if (reconciler && reconciler.isHydrated()) {
      if (isSyncingDelta) return;
      setIsSyncingDelta(true);
      try {
        // D4.1: Manual Sync bypasses nextAllowedSyncAt ONCE without disabling backoff on failure.
        reconciler.requestSync('GAP', { manual: true });
        void loadComments();
        setConflictCount(0);
        if (queueSnapshot.status !== 'auth_error' && queueSnapshot.status !== 'read_only_error') {
          setNotice(null);
        }
      } finally {
        setIsSyncingDelta(false);
      }
      return;
    }

    const transport = transportRef.current;
    if (!transport || isSyncingDelta) return;
    setIsSyncingDelta(true);
    try {
      const delta = await transport.loadSnapshot(docStateRef.current.revision);
      const protectedIds = queueRef.current?.getPendingObjectIds() ?? new Set<string>();
      for (const obj of delta.objects) {
        serverKnownIdsRef.current.add(obj.id);
      }
      dispatchDoc({
        type: 'APPLY_SERVER_OBJECTS',
        objects: delta.objects,
        revision: delta.document.revision,
        protectedIds,
        onlyIfNewerVersion: true,
      });
      ephemeralStoreRef.current?.reconcileObjects(delta.objects.map((o) => o.id));
      setGridEnabled(delta.document.gridEnabled);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              document: delta.document,
              workspace: delta.workspace,
            }
          : delta,
      );
      void loadComments();
      setConflictCount(0);
      if (delta.objects.length > 0 && protectedIds.size === 0) {
        const msg = `Synced ${delta.objects.length} update${delta.objects.length === 1 ? '' : 's'} from server.`;
        setNotice(msg);
        announce(msg);
      } else if (queueSnapshot.status !== 'auth_error' && queueSnapshot.status !== 'read_only_error') {
        setNotice(null);
      }
    } catch (err) {
      setNotice(err instanceof ApiClientError ? err.message : 'Unable to sync latest changes.');
    } finally {
      setIsSyncingDelta(false);
    }
  }, [isSyncingDelta, queueSnapshot.status, announce, loadComments]);

  // Phase 7A: join verified workspace/document room & maintain live presence (zero canvas ops).
  const loadedWorkspaceId = snapshot?.workspace.id ?? null;
  const loadedDocumentId = snapshot?.document.id ?? null;
  const loadedIsArchived = snapshot?.workspace.isArchived ?? false;
  const liveOnlineUsers = loadedWorkspaceId ? getWorkspacePresence(loadedWorkspaceId) : [];

  useEffect(() => {
    if (!isAuthenticated || !loadedWorkspaceId || !loadedDocumentId) {
      joinedDocIdRef.current = null;
      reconcilerRef.current?.cancelAllSyncWork();
      return;
    }
    if (connectionState !== 'connected') {
      joinedDocIdRef.current = null;
      reconcilerRef.current?.cancelAllSyncWork();
      return;
    }

    let cancelled = false;
    void joinWorkspace(loadedWorkspaceId, loadedDocumentId).then((res) => {
      if (cancelled || !res.ok) return;
      joinedDocIdRef.current = loadedDocumentId;
      reconcilerRef.current?.handleReconnectAck(res.revision);
      const desired = canWrite && !presenting && !loadedIsArchived ? 'EDITING' : 'VIEWING';
      setPresenceStatus(loadedWorkspaceId, desired);
    });

    return () => {
      cancelled = true;
      joinedDocIdRef.current = null;
      reconcilerRef.current?.cancelAllSyncWork();
      leaveWorkspace(loadedWorkspaceId);
    };
  }, [
    isAuthenticated,
    loadedWorkspaceId,
    loadedDocumentId,
    connectionState,
    joinWorkspace,
    leaveWorkspace,
    setPresenceStatus,
    // Deliberately keep status transitions in the dedicated effect below to avoid leave/rejoin churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  // Phase 7C.3: subscribe authoritative canvas:ops_applied & canvas:sync_required broadcasts.
  useEffect(() => {
    if (!loadedDocumentId || !isAuthenticated || connectionState !== 'connected') {
      reconcilerRef.current?.syncEligibilityUpdated();
      return;
    }
    reconcilerRef.current?.syncEligibilityUpdated();

    const unsubApplied = subscribeCanvasOpsApplied((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      reconcilerRef.current?.handleRemoteOpsApplied(payload);
    });
    const unsubSyncRequired = subscribeCanvasSyncRequired((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      reconcilerRef.current?.handleSyncRequired(payload);
    });

    return () => {
      unsubApplied();
      unsubSyncRequired();
    };
  }, [
    loadedDocumentId,
    isAuthenticated,
    connectionState,
    subscribeCanvasOpsApplied,
    subscribeCanvasSyncRequired,
  ]);

  useEffect(() => {
    if (!isAuthenticated || !loadedWorkspaceId || connectionState !== 'connected') return;
    const desired = canWrite && !presenting && !loadedIsArchived ? 'EDITING' : 'VIEWING';
    setPresenceStatus(loadedWorkspaceId, desired);
  }, [isAuthenticated, loadedWorkspaceId, connectionState, canWrite, presenting, loadedIsArchived, setPresenceStatus]);

  useEffect(() => {
    if (!queueSnapshot.outcomeUnknown || queueSnapshot.outcomeUnknownSince === null) {
      setOutcomeUnknownStale(false);
      return;
    }
    const elapsed = Date.now() - queueSnapshot.outcomeUnknownSince;
    if (elapsed >= SYNC_LIMITS.OUTCOME_UNKNOWN_WARN_MS) {
      setOutcomeUnknownStale(true);
      return;
    }
    const timer = setTimeout(() => {
      setOutcomeUnknownStale(true);
    }, SYNC_LIMITS.OUTCOME_UNKNOWN_WARN_MS - elapsed);
    return () => clearTimeout(timer);
  }, [queueSnapshot.outcomeUnknown, queueSnapshot.outcomeUnknownSince]);

  const handleDownloadRecoveryBackup = useCallback(() => {
    if (!snapshot) return;
    const recovery = queueRef.current?.getRecoveryPayload() ?? {
      pendingOps: [],
      inFlightBatch: null,
    };
    const payload = buildBoardRecoverySnapshot({
      workspaceId: snapshot.workspace.id,
      documentId: snapshot.document.id,
      boardTitle: snapshot.document.title,
      revision: docStateRef.current.revision,
      gridEnabled: gridEnabledRef.current,
      objects: Object.values(docStateRef.current.objectsById),
      pendingOps: recovery.pendingOps,
      inFlightBatch: recovery.inFlightBatch,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeTitle = snapshot.document.title.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'board';
    link.href = url;
    link.download = `${safeTitle}-recovery.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
    announce('Downloaded local board recovery backup');
  }, [snapshot, announce]);

  useEffect(() => {
    if (!isAuthenticated || !loadedWorkspaceId) return;
    const unsubMember = subscribeMemberChanged((payload) => {
      if (payload.workspaceId !== loadedWorkspaceId) return;
      if (payload.userId !== currentUserId) return;
      if (payload.action === 'REMOVED') {
        setNotice('Your access to this workspace was removed.');
        announce('Your access to this workspace was removed');
        setSnapshot(null);
        setError('Your access to this workspace has been revoked.');
      } else if (payload.action === 'ROLE_CHANGED') {
        void handleSyncLatest();
      }
    });
    const unsubUpdated = subscribeWorkspaceUpdated((payload) => {
      if (payload.id !== loadedWorkspaceId) return;
      void handleSyncLatest();
    });
    // Advisory cross-tab archival hint: always re-verify against server snapshot.
    const unsubArchived = subscribeWorkspaceArchived((archivedWsId) => {
      if (archivedWsId !== loadedWorkspaceId) return;
      reconcilerRef.current?.requestSync('FULL_SNAPSHOT', { manual: true });
    });
    return () => {
      unsubMember();
      unsubUpdated();
      unsubArchived();
    };
  }, [
    isAuthenticated,
    loadedWorkspaceId,
    currentUserId,
    subscribeMemberChanged,
    subscribeWorkspaceUpdated,
    subscribeWorkspaceArchived,
    handleSyncLatest,
    announce,
  ]);

  // Phase 7B: subscribe ephemeral cursor/stroke/transform broadcasts (strict doc isolation).
  const myRole = snapshot?.workspace.myRole ?? null;
  const canEmitCursor =
    isAuthenticated &&
    connectionState === 'connected' &&
    !presenting &&
    loadedDocumentId !== null &&
    myRole !== null;
  const canEmitEditingPreview = canEmitCursor && canWrite && !loadedIsArchived;

  useEffect(() => {
    if (!loadedDocumentId || connectionState !== 'connected' || presenting) {
      ephemeralStore.clearAll();
      return;
    }

    const unsubCursor = subscribeCursorUpdate((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      ephemeralStore.applyCursorUpdate(payload);
    });
    const unsubCursorRemove = subscribeCursorRemove((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      ephemeralStore.applyCursorRemove(payload);
    });
    const unsubStroke = subscribeStrokePreview((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      ephemeralStore.applyStrokePreview(payload);
    });
    const unsubTransform = subscribeTransformPreview((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      ephemeralStore.applyTransformPreview(payload);
    });
    const unsubClear = subscribePreviewClear((payload) => {
      if (payload.documentId !== loadedDocumentId) return;
      ephemeralStore.applyPreviewClear(payload);
    });

    const pruneTimer = setInterval(() => {
      if (ephemeralStore.hasEntries()) {
        ephemeralStore.pruneStale();
      }
    }, 2_000);

    return () => {
      clearInterval(pruneTimer);
      unsubCursor();
      unsubCursorRemove();
      unsubStroke();
      unsubTransform();
      unsubClear();
      ephemeralStore.clearAll();
    };
  }, [
    loadedDocumentId,
    connectionState,
    presenting,
    ephemeralStore,
    subscribeCursorUpdate,
    subscribeCursorRemove,
    subscribeStrokePreview,
    subscribeTransformPreview,
    subscribePreviewClear,
  ]);

  const handleEmitCursor = useCallback(
    (payload: { x: number; y: number; tool: string; isDrawing: boolean }) => {
      if (!canEmitCursor || !loadedDocumentId) return;
      emitCursorMove({ documentId: loadedDocumentId, ...payload });
    },
    [canEmitCursor, loadedDocumentId, emitCursorMove],
  );

  const handleEmitStrokePreview = useCallback(
    (payload: Omit<StrokePreviewPayload, 'documentId'>) => {
      if (!canEmitEditingPreview || !loadedDocumentId) return;
      emitStrokePreview({ documentId: loadedDocumentId, ...payload });
    },
    [canEmitEditingPreview, loadedDocumentId, emitStrokePreview],
  );

  const handleEmitTransformPreview = useCallback(
    (payload: Omit<TransformPreviewPayload, 'documentId'>) => {
      if (!canEmitEditingPreview || !loadedDocumentId) return;
      emitTransformPreview({ documentId: loadedDocumentId, ...payload });
    },
    [canEmitEditingPreview, loadedDocumentId, emitTransformPreview],
  );

  useEffect(() => {
    if (!snapshot || stageSize.width <= 0 || stageSize.height <= 0) return;
    if (initializedViewportForDoc.current === snapshot.document.id) return;
    initializedViewportForDoc.current = snapshot.document.id;

    const local = loadLocalViewport(snapshot.document.id);
    if (local) {
      setViewport(local);
      return;
    }
    if (snapshot.document.viewport) {
      setViewport(snapshot.document.viewport);
      return;
    }
    setViewport(fitViewportToObjects(snapshot.objects, stageSize.width, stageSize.height));
  }, [snapshot, stageSize.width, stageSize.height]);

  const activeObjects = useMemo(() => getActiveObjects(docState), [docState]);
  const nextZIndex = useMemo(() => getNextZIndex(docState), [docState]);
  const editingObject = editingTextId ? (docState.objectsById[editingTextId] ?? null) : null;
  const groupInfo = useMemo(
    () => getSelectedGroupInfo(selectedIds, docState.objectsById),
    [selectedIds, docState.objectsById],
  );

  const handleEnterPresentation = useCallback(() => {
    if (presenting) return;
    prePresentationViewportRef.current = viewportRef.current;
    prePresentationToolRef.current = activeTool;
    prePresentationSelectedRef.current = selectedIds;
    presentationViewportDirtyRef.current = false;
    presentationFitInitializedRef.current = false;

    setPresentationViewport(viewportRef.current);
    setPresentationGridEnabled(gridEnabled);

    // Mutually exclusive with all drawers, previews, modals, and active editing chrome.
    setCommentsOpen(false);
    setPinModeActive(false);
    setVersionsOpen(false);
    handleCloseVersionPreview();
    setShortcutsOpen(false);
    setExportOpen(false);
    setEditingTextId(null);
    setSelectedIds([]);
    setDragOverCanvas(false);
    setPresenting(true);
    announce('Entered presentation mode. Press Escape to exit.');
  }, [presenting, activeTool, selectedIds, gridEnabled, handleCloseVersionPreview, announce]);

  const handleExitPresentation = useCallback(() => {
    if (!presenting) return;
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setPresenting(false);
    setSpacePanActive(false);

    // Restore pre-presentation viewport unless user deliberately adjusted presentation viewport.
    // Never persists viewport changes to localStorage or PATCHes the document.
    if (presentationViewportDirtyRef.current) {
      setViewport(presentationViewport);
    } else {
      setViewport(prePresentationViewportRef.current);
    }
    setActiveTool(prePresentationToolRef.current);
    setSelectedIds(prePresentationSelectedRef.current);
    announce('Exited presentation mode.');
    requestAnimationFrame(() => {
      presentButtonRef.current?.focus();
    });
  }, [presenting, presentationViewport, announce]);

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined' || !document.fullscreenEnabled) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
  }, []);

  // Auto-fit once when presentation stage expands after hiding header; move focus to Exit control.
  useEffect(() => {
    if (!presenting) return;
    if (!presentationFitInitializedRef.current && stageSize.width > 0 && stageSize.height > 0) {
      presentationFitInitializedRef.current = true;
      setPresentationViewport(
        fitViewportToObjects(activeObjects, stageSize.width, stageSize.height),
      );
    }
  }, [presenting, stageSize.width, stageSize.height, activeObjects]);

  useEffect(() => {
    if (!presenting) return;
    requestAnimationFrame(() => {
      exitPresentationButtonRef.current?.focus();
    });
  }, [presenting]);

  const handleDispatchOps = useCallback(
    (ops: CanvasOp[], label = 'Canvas edit') => {
      if (!canWrite || ops.length === 0) return;
      const before = docStateRef.current.objectsById;
      dispatchDoc({ type: 'APPLY_OPS', ops, source: 'local' });
      setHistoryState((prev) => pushHistoryEntry(prev, before, ops, label));
      queueRef.current?.enqueue(ops);
    },
    [canWrite],
  );

  const handleUndo = useCallback(() => {
    if (!canWrite) return;
    const { nextHistory, opsToApply, skippedObjectIds } = popUndo(
      historyRef.current,
      docStateRef.current.objectsById,
      serverKnownIdsRef.current,
    );
    setHistoryState(nextHistory);
    if (skippedObjectIds.length > 0) {
      const msg = 'Skipped undoing an object superseded by newer server changes.';
      setNotice(msg);
      announce(msg);
    }
    if (opsToApply.length > 0) {
      dispatchDoc({ type: 'APPLY_OPS', ops: opsToApply, source: 'undo' });
      queueRef.current?.enqueue(opsToApply);
      announce('Undid last change');
    }
  }, [canWrite, announce]);

  const handleRedo = useCallback(() => {
    if (!canWrite) return;
    const { nextHistory, opsToApply, skippedObjectIds } = popRedo(
      historyRef.current,
      docStateRef.current.objectsById,
      serverKnownIdsRef.current,
    );
    setHistoryState(nextHistory);
    if (skippedObjectIds.length > 0) {
      const msg = 'Skipped redoing an object superseded by newer server changes.';
      setNotice(msg);
      announce(msg);
    }
    if (opsToApply.length > 0) {
      dispatchDoc({ type: 'APPLY_OPS', ops: opsToApply, source: 'redo' });
      queueRef.current?.enqueue(opsToApply);
      announce('Redid change');
    }
  }, [canWrite, announce]);

  const handleGroupSelected = useCallback(() => {
    if (!canWrite) return;
    const grouped = buildGroupOps(selectedIds, docStateRef.current.objectsById);
    if (!grouped) return;
    handleDispatchOps(grouped.ops, 'Group selection');
    announce(`Grouped ${grouped.ops.length} objects`);
  }, [canWrite, selectedIds, handleDispatchOps, announce]);

  const handleUngroupSelected = useCallback(() => {
    if (!canWrite) return;
    const ops = buildUngroupOps(selectedIds, docStateRef.current.objectsById);
    if (ops.length === 0) return;
    handleDispatchOps(ops, 'Ungroup selection');
    announce(`Ungrouped ${ops.length} objects`);
  }, [canWrite, selectedIds, handleDispatchOps, announce]);

  const handleCopySelected = useCallback(() => {
    if (!workspaceId || selectedIds.length === 0) return;
    const serialized = serializeClipboardObjects(
      selectedIds,
      docStateRef.current.objectsById,
      workspaceId,
    );
    if (!serialized) return;
    clipboardRef.current = serialized;
    saveClipboardSession(workspaceId, serialized);
    pasteCountRef.current = 0;
    setHasClipboard(true);
    announce(`Copied ${selectedIds.length} object${selectedIds.length === 1 ? '' : 's'}`);
  }, [workspaceId, selectedIds, announce]);

  const handlePasteClipboard = useCallback(() => {
    if (!canWrite || !workspaceId || !documentId) return;
    const raw = clipboardRef.current ?? loadClipboardSession(workspaceId);
    const validated = parseAndValidateClipboard(raw, workspaceId);
    if (validated.length === 0) {
      clipboardRef.current = null;
      setHasClipboard(false);
      return;
    }
    pasteCountRef.current += 1;
    const step = pasteCountRef.current * 28;
    const { ops, createdIds } = instantiateClipboardOps(
      validated,
      documentId,
      getNextZIndex(docStateRef.current),
      { x: step, y: step },
    );
    if (ops.length === 0) return;
    handleDispatchOps(ops, 'Paste selection');
    setSelectedIds(createdIds);
    setActiveTool('SELECT');
    announce(`Pasted ${createdIds.length} object${createdIds.length === 1 ? '' : 's'}`);
  }, [canWrite, workspaceId, documentId, handleDispatchOps, announce]);

  const handleDuplicateSelected = useCallback(() => {
    if (!canWrite || !workspaceId || !documentId || selectedIds.length === 0) return;
    const raw = serializeClipboardObjects(
      selectedIds,
      docStateRef.current.objectsById,
      workspaceId,
    );
    const validated = parseAndValidateClipboard(raw, workspaceId);
    if (validated.length === 0) return;
    const { ops, createdIds } = instantiateClipboardOps(
      validated,
      documentId,
      getNextZIndex(docStateRef.current),
      { x: 28, y: 28 },
    );
    if (ops.length === 0) return;
    handleDispatchOps(ops, 'Duplicate selection');
    setSelectedIds(createdIds);
    setActiveTool('SELECT');
    announce(`Duplicated ${createdIds.length} object${createdIds.length === 1 ? '' : 's'}`);
  }, [canWrite, workspaceId, documentId, selectedIds, handleDispatchOps, announce]);

  const handleUploadImageFile = useCallback(
    async (file: File, dropWorldPoint?: { x: number; y: number }) => {
      if (!canWrite || !workspaceId || !documentId) return;

      const normalizedMime = file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase();
      if (!(IMAGE_LIMITS.ALLOWED_MIME_TYPES as readonly string[]).includes(normalizedMime)) {
        setUploadState({
          status: 'error',
          progress: 0,
          error: 'Only PNG, JPEG, and WebP images are supported.',
          failedFile: null,
          failedPoint: null,
        });
        return;
      }
      if (file.size > IMAGE_LIMITS.MAX_BYTES) {
        setUploadState({
          status: 'error',
          progress: 0,
          error: 'Image exceeds the 5 MB upload limit.',
          failedFile: null,
          failedPoint: null,
        });
        return;
      }

      setUploadState({
        status: 'uploading',
        progress: 0,
        error: null,
        failedFile: null,
        failedPoint: null,
      });

      try {
        const asset = await uploadWorkspaceAsset(workspaceId, file, {
          onProgress: (progress) =>
            setUploadState((prev) =>
              prev.status === 'uploading' ? { ...prev, progress } : prev,
            ),
        });

        const maxDisplayW = 480;
        const scale = asset.width > maxDisplayW ? maxDisplayW / asset.width : 1;
        const width = Math.max(40, Math.round(asset.width * scale));
        const height = Math.max(40, Math.round(asset.height * scale));
        const center =
          dropWorldPoint ??
          screenToWorld(
            { x: stageSize.width / 2, y: stageSize.height / 2 },
            viewportRef.current,
          );
        const objId = crypto.randomUUID();

        handleDispatchOps(
          [
            {
              kind: 'CREATE',
              object: {
                id: objId,
                documentId,
                type: 'IMAGE',
                x: Math.round((center.x - width / 2) * 10) / 10,
                y: Math.round((center.y - height / 2) * 10) / 10,
                width,
                height,
                rotation: 0,
                zIndex: getNextZIndex(docStateRef.current),
                props: {
                  assetId: asset.id,
                  naturalWidth: asset.width,
                  naturalHeight: asset.height,
                  alt: asset.originalName,
                },
                version: 1,
                deletedAt: null,
              },
            },
          ],
          'Insert image',
        );
        setSelectedIds([objId]);
        setActiveTool('SELECT');
        setUploadState({
          status: 'idle',
          progress: 0,
          error: null,
          failedFile: null,
          failedPoint: null,
        });
        announce(`Uploaded image ${asset.originalName}`);
      } catch (err) {
        const message =
          err instanceof ApiClientError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Image upload failed.';
        setUploadState({
          status: 'error',
          progress: 0,
          error: message,
          failedFile: file,
          failedPoint: dropWorldPoint ?? null,
        });
        announce(message);
      }
    },
    [canWrite, workspaceId, documentId, stageSize.width, stageSize.height, handleDispatchOps, announce],
  );

  const handleChangeImageAlt = useCallback(
    (alt: string) => {
      if (!canWrite || selectedIds.length !== 1) return;
      const obj = docStateRef.current.objectsById[selectedIds[0]!];
      if (!obj || obj.type !== 'IMAGE' || obj.deletedAt !== null) return;
      const props = obj.props as ImageProps;
      handleDispatchOps(
        [
          {
            kind: 'UPDATE',
            objectId: obj.id,
            baseVersion: obj.version,
            patch: {
              props: {
                ...props,
                alt,
              },
            },
          },
        ],
        'Update image alt text',
      );
      announce('Image alt text updated');
    },
    [canWrite, selectedIds, handleDispatchOps, announce],
  );

  const handleViewportChange = useCallback(
    (next: CanvasViewport, commit: boolean) => {
      setViewport(next);
      setEditingTextId(null);
      if (commit && documentId) {
        saveLocalViewport(documentId, next);
      }
    },
    [documentId],
  );

  const handleZoomBy = useCallback(
    (factor: number) => {
      if (presenting) {
        presentationViewportDirtyRef.current = true;
        setPresentationViewport((prev) =>
          zoomAroundPoint(prev, stageSize.width / 2, stageSize.height / 2, prev.scale * factor),
        );
        return;
      }
      const next = zoomAroundPoint(
        viewport,
        stageSize.width / 2,
        stageSize.height / 2,
        viewport.scale * factor,
      );
      handleViewportChange(next, true);
    },
    [presenting, viewport, stageSize.width, stageSize.height, handleViewportChange],
  );

  const handleResetZoom = useCallback(() => {
    if (presenting) {
      presentationViewportDirtyRef.current = true;
      setPresentationViewport((prev) =>
        zoomAroundPoint(prev, stageSize.width / 2, stageSize.height / 2, 1),
      );
      return;
    }
    const next = zoomAroundPoint(viewport, stageSize.width / 2, stageSize.height / 2, 1);
    handleViewportChange(next, true);
  }, [presenting, viewport, stageSize.width, stageSize.height, handleViewportChange]);

  const handleFitToScreen = useCallback(() => {
    if (presenting) {
      presentationViewportDirtyRef.current = true;
      setPresentationViewport(
        fitViewportToObjects(activeObjects, stageSize.width, stageSize.height),
      );
      return;
    }
    const next = fitViewportToObjects(activeObjects, stageSize.width, stageSize.height);
    handleViewportChange(next, true);
  }, [presenting, activeObjects, stageSize.width, stageSize.height, handleViewportChange]);

  const handleToggleGrid = async () => {
    if (presenting) {
      setPresentationGridEnabled((g) => !g);
      return;
    }
    if (!snapshot || !transportRef.current) return;
    const nextGrid = !gridEnabled;
    setGridEnabled(nextGrid);
    if (snapshot.workspace.canWrite) {
      try {
        await transportRef.current.updateDocumentMeta({ gridEnabled: nextGrid });
      } catch (err) {
        setNotice(err instanceof ApiClientError ? err.message : 'Unable to persist grid setting.');
      }
    }
  };

  const handleChangeStyle = (patch: Partial<StylePrefs>) => {
    setStylePrefs((prev) => ({ ...prev, ...patch }));
    if (!canWrite || selectedIds.length === 0) return;

    const ops: CanvasOp[] = [];
    for (const id of selectedIds) {
      const obj = docState.objectsById[id];
      if (!obj || obj.deletedAt !== null) continue;
      if (obj.type === 'IMAGE') {
        continue;
      }
      if (obj.type === 'STICKY') {
        const p = obj.props as StickyProps;
        ops.push({
          kind: 'UPDATE',
          objectId: id,
          baseVersion: obj.version,
          patch: {
            props: {
              ...p,
              ...(patch.stickyFill ? { fill: patch.stickyFill } : {}),
              ...(patch.stroke ? { textColor: patch.stroke } : {}),
            },
          },
        });
      } else if (obj.type === 'TEXT') {
        const p = obj.props as TextProps;
        ops.push({
          kind: 'UPDATE',
          objectId: id,
          baseVersion: obj.version,
          patch: {
            props: {
              ...p,
              ...(patch.stroke ? { fill: patch.stroke } : {}),
            },
          },
        });
      } else {
        ops.push({
          kind: 'UPDATE',
          objectId: id,
          baseVersion: obj.version,
          patch: {
            props: {
              ...obj.props,
              ...(patch.stroke ? { stroke: patch.stroke } : {}),
              ...(patch.fill && (obj.type === 'RECT' || obj.type === 'CIRCLE')
                ? { fill: patch.fill }
                : {}),
              ...(patch.strokeWidth !== undefined ? { strokeWidth: patch.strokeWidth } : {}),
            } as typeof obj.props,
          },
        });
      }
    }
    if (ops.length > 0) handleDispatchOps(ops, 'Style change');
  };

  const handleDeleteSelected = useCallback(() => {
    if (!canWrite || selectedIds.length === 0) return;
    const ops: CanvasOp[] = [];
    for (const id of selectedIds) {
      const obj = docState.objectsById[id];
      if (obj && obj.deletedAt === null) {
        ops.push({ kind: 'DELETE', objectId: id, baseVersion: obj.version });
      }
    }
    if (ops.length > 0) {
      handleDispatchOps(ops, 'Delete selection');
      setSelectedIds([]);
      setEditingTextId(null);
      announce(`Deleted ${ops.length} object${ops.length === 1 ? '' : 's'}`);
    }
  }, [canWrite, selectedIds, docState.objectsById, handleDispatchOps, announce]);

  const handleBringForward = () => {
    if (!canWrite || selectedIds.length === 0) return;
    let z = nextZIndex;
    const ops: CanvasOp[] = selectedIds
      .map((id) => docState.objectsById[id])
      .filter((obj): obj is NonNullable<typeof obj> => Boolean(obj && obj.deletedAt === null))
      .map((obj) => ({
        kind: 'UPDATE' as const,
        objectId: obj.id,
        baseVersion: obj.version,
        patch: { zIndex: z++ },
      }));
    handleDispatchOps(ops, 'Bring forward');
  };

  const handleSendBackward = () => {
    if (!canWrite || selectedIds.length === 0) return;
    let minZ = 0;
    for (const obj of activeObjects) {
      if (obj.zIndex < minZ) minZ = obj.zIndex;
    }
    let z = minZ - 1;
    const ops: CanvasOp[] = selectedIds
      .map((id) => docState.objectsById[id])
      .filter((obj): obj is NonNullable<typeof obj> => Boolean(obj && obj.deletedAt === null))
      .map((obj) => ({
        kind: 'UPDATE' as const,
        objectId: obj.id,
        baseVersion: obj.version,
        patch: { zIndex: z-- },
      }));
    handleDispatchOps(ops, 'Send backward');
  };

  const handleCommitTextEdit = (text: string) => {
    if (!editingObject) return;
    const trimmed = text.replace(/\r\n/g, '\n');
    const prevProps = editingObject.props as StickyProps | TextProps;
    setEditingTextId(null);
    if (trimmed === prevProps.text) return;
    handleDispatchOps(
      [
        {
          kind: 'UPDATE',
          objectId: editingObject.id,
          baseVersion: editingObject.version,
          patch: {
            props: { ...prevProps, text: trimmed },
          },
        },
      ],
      'Edit text',
    );
  };

  const handleSelectTool = useCallback(
    (tool: ToolType) => {
      setActiveTool(tool);
      announce(`${tool.charAt(0)}${tool.slice(1).toLowerCase()} tool active`);
    },
    [announce],
  );

  // Global keyboard shortcuts (strictly protected from input/textarea/select/contentEditable).
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || editingTextId !== null) return;

      const lower = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      // Shift+P toggles Presentation Mode for all readers (OWNER, EDITOR, VIEWER, PUBLIC).
      // Intercepted before KEY_TO_TOOL so it never collides with Pan (P).
      if (!mod && !e.altKey && e.shiftKey && lower === 'p') {
        e.preventDefault();
        if (presenting) handleExitPresentation();
        else handleEnterPresentation();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePanActive(true);
        return;
      }

      if (e.key === 'Escape') {
        if (shortcutsOpen || exportOpen || previewVersionId) return; // Modal / overlay handles Escape first
        if (presenting) {
          e.preventDefault();
          handleExitPresentation();
          return;
        }
        if (pinModeActive) {
          setPinModeActive(false);
          return;
        }
        setSelectedIds([]);
        setEditingTextId(null);
        setActiveTool('SELECT');
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomBy(1.2);
        return;
      }
      if (e.key === '-') {
        e.preventDefault();
        handleZoomBy(1 / 1.2);
        return;
      }
      if (e.key === '0' && !mod) {
        handleResetZoom();
        return;
      }

      // Strictly block all editing & non-presentation shortcuts while presenting
      // (preventDefault stops native Ctrl+A from selecting floating control pill text).
      if (presenting) {
        if (
          (mod && ['a', 'c', 'x', 'v', 'd', 'g', 'z', 'y', 's'].includes(lower)) ||
          e.key === 'Delete' ||
          e.key === 'Backspace'
        ) {
          e.preventDefault();
        }
        return;
      }

      if (e.key === '?' && !mod && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (!canWrite) return;

      if (mod && lower === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (mod && lower === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (mod && lower === 'a') {
        e.preventDefault();
        const allIds = activeObjects.map((o) => o.id);
        setSelectedIds(allIds);
        setActiveTool('SELECT');
        announce(`Selected all ${allIds.length} objects`);
        return;
      }

      if (mod && lower === 'g') {
        e.preventDefault();
        if (e.shiftKey) handleUngroupSelected();
        else handleGroupSelected();
        return;
      }

      if (mod && lower === 'c') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleCopySelected();
        }
        return;
      }

      if (mod && lower === 'v') {
        e.preventDefault();
        handlePasteClipboard();
        return;
      }

      if (mod && lower === 'd') {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }

      if (!mod && !e.altKey) {
        const mapped = KEY_TO_TOOL[lower];
        if (mapped) {
          e.preventDefault();
          handleSelectTool(mapped);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePanActive(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    canWrite,
    editingTextId,
    presenting,
    shortcutsOpen,
    exportOpen,
    previewVersionId,
    pinModeActive,
    activeObjects,
    selectedIds,
    handleEnterPresentation,
    handleExitPresentation,
    handleDeleteSelected,
    handleZoomBy,
    handleResetZoom,
    handleUndo,
    handleRedo,
    handleGroupSelected,
    handleUngroupSelected,
    handleCopySelected,
    handlePasteClipboard,
    handleDuplicateSelected,
    handleSelectTool,
    announce,
  ]);

  if (loading) {
    return (
      <div className="flex h-[100dvh] flex-col bg-[#fcfbfe] p-4">
        <Skeleton className="h-12 w-full rounded-2xl" />
        <Skeleton className="mt-4 flex-1 rounded-3xl" />
      </div>
    );
  }

  if (!snapshot || !workspaceId) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-canvas px-4">
        <Card radius="3xl" className="w-full max-w-md p-8 text-center">
          <Badge tone="pink" className="mb-3">
            Board Unavailable
          </Badge>
          <h1 className="text-2xl font-extrabold text-ink-primary">Unable to open board</h1>
          <p className="mt-2 text-sm text-ink-secondary">
            {error ?? 'This board may not exist, may be private, or may be archived.'}
          </p>
          <ButtonLink
            to={
              workspaceId
                ? `/workspaces/${workspaceId}`
                : isAuthenticated
                  ? '/workspaces'
                  : '/explore'
            }
            variant="primary"
            size="sm"
            leftIcon={<ArrowLeft className="h-4 w-4" />}
            className="mt-6"
          >
            Go back
          </ButtonLink>
        </Card>
      </div>
    );
  }

  const unsavedCount = queueSnapshot.pendingCount + queueSnapshot.inFlightCount;
  const selectedSingleObject =
    selectedIds.length === 1 ? (docState.objectsById[selectedIds[0]!] ?? null) : null;
  const effectiveCanComment = !snapshot.workspace.isArchived && commentPerms.canComment;

  return (
    <WhiteboardShell
      workspaceId={snapshot.workspace.id}
      workspaceName={snapshot.workspace.name}
      boardTitle={snapshot.document.title}
      canWrite={canWrite}
      isArchived={snapshot.workspace.isArchived}
      objectCount={activeObjects.length}
      revision={docState.revision}
      saveStatus={queueSnapshot.status}
      unsavedCount={unsavedCount}
      conflictCount={conflictCount}
      canUndo={historyState.undoStack.length > 0}
      canRedo={historyState.redoStack.length > 0}
      isSyncingDelta={isSyncingDelta}
      commentsOpen={commentsOpen}
      openCommentCount={openCommentCount}
      canReadVersions={canReadVersions}
      versionsOpen={versionsOpen}
      presentationMode={presenting}
      presentButtonRef={presentButtonRef}
      connectionState={connectionState}
      onlineUsers={liveOnlineUsers}
      onEnterPresentation={handleEnterPresentation}
      onToggleVersions={() => {
        setVersionsOpen((prev) => {
          const next = !prev;
          if (next) {
            setCommentsOpen(false);
            setPinModeActive(false);
          }
          return next;
        });
      }}
      onToggleComments={() => {
        setCommentsOpen((prev) => {
          const next = !prev;
          if (next) setVersionsOpen(false);
          return next;
        });
      }}
      onOpenExport={() => setExportOpen(true)}
      onUndo={handleUndo}
      onRedo={handleRedo}
      onSyncLatest={() => void handleSyncLatest()}
      onRetrySave={() => queueRef.current?.retryManual()}
      onOpenShortcuts={() => setShortcutsOpen(true)}
    >
      {/* Screen-reader live region for tool, selection, grouping, clipboard, and sync updates */}
      <div role="status" aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <div
        ref={stageSize.ref}
        className="relative h-full w-full"
        onDragOver={(e) => {
          if (!canWrite || presenting) return;
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragOverCanvas(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragOverCanvas(false);
          }
        }}
        onDrop={(e) => {
          if (!canWrite || presenting) return;
          e.preventDefault();
          setDragOverCanvas(false);
          const file = e.dataTransfer.files?.[0];
          if (!file) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const world = screenToWorld(
            { x: e.clientX - rect.left, y: e.clientY - rect.top },
            viewportRef.current,
          );
          void handleUploadImageFile(file, world);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          aria-label="Choose image file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleUploadImageFile(file);
          }}
        />

        {dragOverCanvas && canWrite && (
          <div className="pointer-events-none fixed inset-14 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-accent-violet bg-accent-lavender/12 backdrop-blur-[2px]">
            <div className="flex items-center gap-2 rounded-full bg-surface px-5 py-2.5 text-sm font-bold text-accent-violet shadow-soft">
              <ImagePlus className="h-4 w-4" />
              <span>Drop PNG, JPEG, or WebP image to insert</span>
            </div>
          </div>
        )}

        <WhiteboardCanvas
          workspaceId={snapshot.workspace.id}
          documentId={snapshot.document.id}
          objects={activeObjects}
          objectsById={docState.objectsById}
          nextZIndex={nextZIndex}
          viewport={presenting ? presentationViewport : viewport}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          gridEnabled={presenting ? presentationGridEnabled : gridEnabled}
          canWrite={presenting ? false : canWrite}
          activeTool={presenting ? 'PAN' : activeTool}
          spacePanActive={spacePanActive}
          stylePrefs={stylePrefs}
          selectedIds={presenting ? [] : selectedIds}
          editingTextId={presenting ? null : editingTextId}
          onSelectIds={presenting ? noop : setSelectedIds}
          onDispatchOps={presenting ? noop : handleDispatchOps}
          onStartTextEdit={presenting ? noop : setEditingTextId}
          onAfterPlaceShape={presenting ? noop : () => setActiveTool('SELECT')}
          onViewportChange={
            presenting
              ? (next) => {
                  presentationViewportDirtyRef.current = true;
                  setPresentationViewport(next);
                }
              : handleViewportChange
          }
          ephemeralStore={presenting ? null : ephemeralStore}
          onEmitCursor={canEmitCursor ? handleEmitCursor : undefined}
          onEmitStrokePreview={canEmitEditingPreview ? handleEmitStrokePreview : undefined}
          onEmitTransformPreview={canEmitEditingPreview ? handleEmitTransformPreview : undefined}
        />

        {presenting && (
          <PresentationBar
            boardTitle={snapshot.document.title}
            objectCount={activeObjects.length}
            isFullscreen={isFullscreen}
            fullscreenSupported={fullscreenSupported}
            exitButtonRef={exitPresentationButtonRef}
            onFitToScreen={handleFitToScreen}
            onToggleFullscreen={handleToggleFullscreen}
            onExit={handleExitPresentation}
          />
        )}

        {!presenting && (
          <CommentPinsOverlay
            comments={comments}
            objectsById={docState.objectsById}
            viewport={viewport}
            stageWidth={stageSize.width}
            stageHeight={stageSize.height}
            activeCommentId={activeCommentId}
            showResolved={commentsFilter === 'resolved' || commentsFilter === 'all'}
            pinModeActive={pinModeActive}
            pendingPin={pendingCommentTarget.kind === 'pin' ? pendingCommentTarget : null}
            onSelectComment={(commentId) => {
              const target = comments.find((c) => c.id === commentId);
              if (target) handleFocusComment(target);
            }}
            onPlacePin={(x, y) => {
              setPinModeActive(false);
              setPendingCommentTarget({ kind: 'pin', x, y });
              setCommentsOpen(true);
              announce('Comment pin placed on board');
            }}
          />
        )}

        {!presenting &&
          editingObject &&
          (editingObject.type === 'TEXT' || editingObject.type === 'STICKY') && (
            <InlineTextEditor
              object={editingObject}
              viewport={viewport}
              onCommit={handleCommitTextEdit}
              onCancel={() => setEditingTextId(null)}
            />
          )}

        {!presenting &&
          (notice ||
            queueSnapshot.lastError ||
            uploadState.status !== 'idle' ||
            isBrowserOffline ||
            (isAuthenticated && connectionState === 'reconnecting')) && (
            <div
              className={`pointer-events-none fixed right-4 left-4 z-30 flex flex-col gap-2 md:right-auto md:bottom-4 md:left-4 md:max-w-sm ${
                canWrite ? 'bottom-[144px]' : 'bottom-[76px]'
              }`}
            >
              {(isBrowserOffline ||
                (isAuthenticated && connectionState === 'reconnecting')) &&
                !queueSnapshot.lastError && (
                  <div
                    role="status"
                    className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-border-lavender bg-surface/95 px-3.5 py-2 text-xs font-medium text-ink-secondary shadow-soft backdrop-blur-md"
                  >
                    <span className="min-w-0 flex-1 break-words">
                      {isBrowserOffline
                        ? 'Offline — edits stay saved locally until you reconnect.'
                        : 'Reconnecting live sync…'}
                    </span>
                    {queueSnapshot.hasUnsaved && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleDownloadRecoveryBackup}
                      >
                        Backup
                      </Button>
                    )}
                  </div>
                )}

              {uploadState.status !== 'idle' && (
                <div
                  role={uploadState.status === 'error' ? 'alert' : 'status'}
                  className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-border-lavender bg-surface/95 px-3.5 py-2.5 text-xs font-medium text-ink-primary shadow-soft backdrop-blur-md"
                >
                  {uploadState.status === 'uploading' ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-violet" />
                      <span className="min-w-0 flex-1 tabular-nums">
                        Uploading image… {uploadState.progress}%
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 break-words text-[#be123c]">
                        {uploadState.error}
                      </span>
                      {uploadState.failedFile && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            void handleUploadImageFile(
                              uploadState.failedFile!,
                              uploadState.failedPoint ?? undefined,
                            )
                          }
                        >
                          Retry
                        </Button>
                      )}
                      <button
                        type="button"
                        aria-label="Dismiss upload error"
                        onClick={() =>
                          setUploadState({
                            status: 'idle',
                            progress: 0,
                            error: null,
                            failedFile: null,
                            failedPoint: null,
                          })
                        }
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-nav-active/70 hover:text-ink-primary"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              )}

              {(notice || queueSnapshot.lastError) && (
                <div
                  role="status"
                  className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border border-border-lavender bg-surface/95 px-3.5 py-2.5 text-xs font-medium text-ink-primary shadow-soft backdrop-blur-md"
                >
                  <span className="min-w-0 flex-1 break-words">
                    {notice ?? queueSnapshot.lastError}
                  </span>
                  {(conflictCount > 0 ||
                    queueSnapshot.lastErrorCode === 'IDEMPOTENCY_KEY_REUSED') && (
                    <Button variant="secondary" size="sm" onClick={() => void handleSyncLatest()}>
                      Sync
                    </Button>
                  )}
                  {(queueSnapshot.status === 'auth_error' ||
                    queueSnapshot.status === 'read_only_error' ||
                    queueSnapshot.status === 'error' ||
                    queueSnapshot.lastErrorCode === 'IDEMPOTENCY_KEY_REUSED' ||
                    outcomeUnknownStale ||
                    (queueSnapshot.status === 'offline' && queueSnapshot.hasUnsaved)) && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleDownloadRecoveryBackup}
                    >
                      Backup
                    </Button>
                  )}
                  <button
                    type="button"
                    aria-label="Dismiss notice"
                    onClick={() => setNotice(null)}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-nav-active/70 hover:text-ink-primary"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

        {activeObjects.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div className="rounded-3xl border border-border-subtle bg-surface/90 px-6 py-4 text-center shadow-pill backdrop-blur-sm">
              <p className="text-sm font-bold text-ink-primary">Empty canvas ready</p>
              <p className="mt-1 text-xs text-ink-secondary">
                {canWrite
                  ? 'Pick a tool to start drawing. Edits autosave automatically to PostgreSQL.'
                  : 'Drag to pan and scroll to zoom.'}
              </p>
            </div>
          </div>
        )}

        {!presenting && canWrite && (
          <>
            <WhiteboardToolbar
              activeTool={activeTool}
              uploadingImage={uploadState.status === 'uploading'}
              onSelectTool={handleSelectTool}
              onUploadImageClick={() => fileInputRef.current?.click()}
            />
            <StylePopover
              activeTool={activeTool}
              selectedCount={selectedIds.length}
              selectedImageAlt={
                selectedSingleObject?.type === 'IMAGE'
                  ? ((selectedSingleObject.props as ImageProps).alt ?? '')
                  : null
              }
              canGroup={groupInfo.canGroup}
              canUngroup={groupInfo.canUngroup}
              hasClipboard={hasClipboard}
              canComment={effectiveCanComment}
              shiftForDrawer={!presenting && (commentsOpen || versionsOpen)}
              stylePrefs={stylePrefs}
              onChangeStyle={handleChangeStyle}
              onChangeImageAlt={handleChangeImageAlt}
              onBringForward={handleBringForward}
              onSendBackward={handleSendBackward}
              onGroupSelected={handleGroupSelected}
              onUngroupSelected={handleUngroupSelected}
              onCopySelected={handleCopySelected}
              onPasteClipboard={handlePasteClipboard}
              onDuplicateSelected={handleDuplicateSelected}
              onCommentOnSelection={() => {
                if (!selectedSingleObject) return;
                setPendingCommentTarget({
                  kind: 'object',
                  objectId: selectedSingleObject.id,
                  objectType: selectedSingleObject.type,
                });
                setCommentsOpen(true);
              }}
              onDeleteSelected={handleDeleteSelected}
            />
          </>
        )}

        <ViewportControls
          scale={presenting ? presentationViewport.scale : viewport.scale}
          gridEnabled={presenting ? presentationGridEnabled : gridEnabled}
          shiftForDrawer={!presenting && (commentsOpen || versionsOpen)}
          onZoomIn={() => handleZoomBy(1.2)}
          onZoomOut={() => handleZoomBy(1 / 1.2)}
          onResetZoom={handleResetZoom}
          onFitToScreen={handleFitToScreen}
          onToggleGrid={handleToggleGrid}
        />

        {!presenting && commentsOpen && (
          <Suspense fallback={null}>
            <CommentsDrawer
              open={commentsOpen}
              comments={filteredComments}
              objectsById={docState.objectsById}
              filter={commentsFilter}
              openCount={openCommentCount}
              resolvedCount={resolvedCommentCount}
              loading={commentsLoading}
              error={commentsError}
              canComment={effectiveCanComment}
              canResolve={!snapshot.workspace.isArchived && commentPerms.canResolve}
              canModerate={!snapshot.workspace.isArchived && commentPerms.canModerate}
              isArchived={snapshot.workspace.isArchived}
              currentUserId={currentUserId}
              activeCommentId={activeCommentId}
              selectedSingleObject={selectedSingleObject}
              pendingTarget={pendingCommentTarget}
              onClose={() => {
                setCommentsOpen(false);
                setPinModeActive(false);
              }}
              onChangeFilter={setCommentsFilter}
              onChangeTarget={setPendingCommentTarget}
              onStartPinMode={() => {
                setPinModeActive(true);
                if (stageSize.width < 640) setCommentsOpen(false);
              }}
              onFocusComment={handleFocusComment}
              onCreateComment={handleCreateComment}
              onUpdateComment={handleUpdateComment}
              onDeleteComment={handleDeleteComment}
              onResolveComment={handleResolveComment}
              onToggleReaction={handleToggleReaction}
            />
          </Suspense>
        )}

        {!presenting && exportOpen && (
          <Suspense fallback={null}>
            <ExportModal
              open={exportOpen}
              workspaceId={snapshot.workspace.id}
              boardTitle={snapshot.document.title}
              objects={activeObjects}
              comments={comments}
              defaultGridEnabled={gridEnabled}
              onClose={() => setExportOpen(false)}
              onExportSuccess={(res) => {
                const msg = `Exported ${res.filename}`;
                setNotice(msg);
                announce(msg);
              }}
            />
          </Suspense>
        )}

        {!presenting && (
          <KeyboardShortcutsModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        )}

        {!presenting && canReadVersions && versionsOpen && (
          <Suspense fallback={null}>
            <VersionHistoryDrawer
              open={versionsOpen}
              versions={versions}
              currentRevision={docState.revision}
              maxPerDocument={versionsMeta.maxPerDocument}
              autoIntervalRevisions={versionsMeta.autoIntervalRevisions}
              loading={versionsLoading}
              error={versionsError}
              canWrite={canWrite}
              isArchived={snapshot.workspace.isArchived}
              activePreviewId={previewVersionId}
              onClose={() => setVersionsOpen(false)}
              onCreateVersion={handleCreateManualVersion}
              onPreviewVersion={(id) => void handleOpenVersionPreview(id)}
            />
          </Suspense>
        )}

        {!presenting && canReadVersions && previewVersionId && (
          <Suspense fallback={null}>
            <VersionPreviewOverlay
              workspaceId={snapshot.workspace.id}
              documentId={snapshot.document.id}
              detail={previewDetail}
              loading={previewLoading}
              error={previewError}
              currentRevision={docState.revision}
              canWrite={canWrite}
              isArchived={snapshot.workspace.isArchived}
              hasUnsavedEdits={queueSnapshot.hasUnsaved}
              onClose={handleCloseVersionPreview}
              onRestore={handleRestoreVersion}
              onSyncLatest={handleSyncLatest}
            />
          </Suspense>
        )}
      </div>
    </WhiteboardShell>
  );
}

export default WhiteboardPage;
