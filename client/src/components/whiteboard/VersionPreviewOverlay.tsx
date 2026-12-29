import type {
  BoardVersionDetailDTO,
  CanvasObjectDTO,
  CanvasViewport,
  ImageProps,
} from '@synclayer/shared';
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Group, Layer, Rect, Stage, Text } from 'react-konva';
import { Badge, Button, Modal } from '../ui';
import { CanvasObjectNode } from './CanvasObjectNode';
import { DotGridLayer } from './DotGridLayer';
import { ViewportControls } from './ViewportControls';
import { useStageSize } from './engine/useStageSize';
import {
  DEFAULT_VIEWPORT,
  fitViewportToObjects,
  zoomAroundPoint,
} from './engine/viewport';

interface VersionPreviewOverlayProps {
  workspaceId: string;
  documentId: string;
  detail: BoardVersionDetailDTO | null;
  loading: boolean;
  error: string | null;
  currentRevision: number;
  canWrite: boolean;
  isArchived: boolean;
  hasUnsavedEdits: boolean;
  onClose: () => void;
  onRestore: (opts: {
    versionId: string;
    expectedRevision: number;
    skipMissingImages: boolean;
  }) => Promise<void>;
  onSyncLatest: () => Promise<void>;
}

const noop = () => {};

/**
 * Isolated read-only Konva preview for historical board versions.
 * Completely decoupled from `docState`, `historyState`, and `AutosaveQueue`
 * so inspecting a version can never mutate active board state.
 */
export function VersionPreviewOverlay({
  workspaceId,
  documentId,
  detail,
  loading,
  error,
  currentRevision,
  canWrite,
  isArchived,
  hasUnsavedEdits,
  onClose,
  onRestore,
  onSyncLatest,
}: VersionPreviewOverlayProps) {
  const stageSize = useStageSize();
  const [viewport, setViewport] = useState<CanvasViewport>(DEFAULT_VIEWPORT);
  const [gridEnabled, setGridEnabled] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [needsMissingOptIn, setNeedsMissingOptIn] = useState(false);

  const missingAssetSet = useMemo(
    () => new Set(detail?.missingAssetIds ?? []),
    [detail?.missingAssetIds],
  );

  const previewObjects = useMemo<CanvasObjectDTO[]>(() => {
    if (!detail) return [];
    return detail.snapshot.objects.map((obj) => ({
      ...obj,
      documentId,
      version: 1,
      revision: detail.version.revision,
      createdById: null,
      updatedById: null,
      deletedAt: null,
      updatedAt: detail.version.createdAt,
    }));
  }, [detail, documentId]);

  useEffect(() => {
    if (!detail || stageSize.width <= 0 || stageSize.height <= 0) return;
    setGridEnabled(detail.snapshot.gridEnabled);
    setViewport(fitViewportToObjects(previewObjects, stageSize.width, stageSize.height));
  }, [detail?.version.id, stageSize.width, stageSize.height]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmOpen) return; // Modal handles Escape first
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen, onClose]);

  const handleConfirmRestore = async (skipMissingImages: boolean) => {
    if (!detail || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    setIsConflict(false);
    try {
      await onRestore({
        versionId: detail.version.id,
        expectedRevision: currentRevision,
        skipMissingImages,
      });
      setConfirmOpen(false);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const message = err instanceof Error ? err.message : 'Unable to restore version.';
      setRestoreError(message);
      if (code === 'VERSION_RESTORE_CONFLICT') {
        setIsConflict(true);
      } else if (code === 'MISSING_VERSION_ASSETS' || code === 'STORAGE_NOT_CONFIGURED') {
        setNeedsMissingOptIn(true);
      }
    } finally {
      setRestoring(false);
    }
  };

  const hasMissingAssets = missingAssetSet.size > 0;
  const restoreBlocked = !canWrite || isArchived || hasUnsavedEdits || restoring || !detail;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Version preview"
      className="fixed inset-0 z-40 flex flex-col bg-[#fcfbfe] text-ink-primary"
    >
      {/* Preview top banner */}
      <header className="z-20 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface/95 px-3 py-2.5 backdrop-blur-md sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-3 text-xs font-semibold text-ink-secondary shadow-pill transition-colors hover:border-border-lavender hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back</span>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="lavender">Read-only preview</Badge>
              {detail && (
                <span className="text-[11px] font-semibold text-ink-muted tabular-nums">
                  rev {detail.version.revision} · current rev {currentRevision}
                </span>
              )}
            </div>
            <h2 className="truncate text-xs font-bold text-ink-primary sm:text-sm">
              {detail ? detail.version.label : loading ? 'Loading version…' : 'Version preview'}
            </h2>
          </div>
        </div>

        {canWrite && !isArchived && detail && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={restoreBlocked}
            onClick={() => {
              setRestoreError(null);
              setIsConflict(false);
              setNeedsMissingOptIn(hasMissingAssets);
              setConfirmOpen(true);
            }}
            leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          >
            Restore version
          </Button>
        )}
      </header>

      {/* Non-blocking status notices */}
      {(hasUnsavedEdits || hasMissingAssets || error) && (
        <div className="z-20 shrink-0 space-y-1.5 border-b border-border-subtle bg-canvas/85 px-3 py-2 text-xs sm:px-4">
          {error && (
            <div role="alert" className="font-medium text-[#be123c]">
              {error}
            </div>
          )}
          {hasUnsavedEdits && canWrite && !isArchived && (
            <div className="flex items-center gap-2 font-medium text-[#92400e]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Wait for pending edits to finish saving before restoring this version.</span>
            </div>
          )}
          {hasMissingAssets && (
            <div className="flex items-center gap-2 font-medium text-[#92400e]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {!detail?.storageConfigured
                  ? `Image storage is not configured — ${missingAssetSet.size} historical image${missingAssetSet.size === 1 ? '' : 's'} shown as placeholder${missingAssetSet.size === 1 ? '' : 's'}.`
                  : `${missingAssetSet.size} historical image asset${missingAssetSet.size === 1 ? ' is' : 's are'} no longer available and shown as placeholder${missingAssetSet.size === 1 ? '' : 's'}.`}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Read-only Konva stage */}
      <div ref={stageSize.ref} className="relative min-h-0 flex-1 overflow-hidden touch-none">
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <div className="flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-4 py-2 text-xs font-semibold text-ink-secondary shadow-pill">
              <Loader2 className="h-4 w-4 animate-spin text-accent-violet" />
              <span>Loading snapshot…</span>
            </div>
          </div>
        ) : (
          stageSize.width > 0 &&
          stageSize.height > 0 && (
            <Stage
              width={stageSize.width}
              height={stageSize.height}
              x={viewport.x}
              y={viewport.y}
              scaleX={viewport.scale}
              scaleY={viewport.scale}
              draggable
              onDragEnd={(e) => {
                setViewport((prev) => ({ ...prev, x: e.target.x(), y: e.target.y() }));
              }}
              onWheel={(e) => {
                e.evt.preventDefault();
                const stage = e.target.getStage();
                const ptr = stage?.getPointerPosition();
                if (!ptr) return;
                const factor = e.evt.deltaY > 0 ? 1 / 1.1 : 1.1;
                setViewport((prev) => zoomAroundPoint(prev, ptr.x, ptr.y, prev.scale * factor));
              }}
            >
              <DotGridLayer
                enabled={gridEnabled}
                viewport={viewport}
                stageWidth={stageSize.width}
                stageHeight={stageSize.height}
              />
              <Layer listening={false}>
                {previewObjects.map((obj) => {
                  if (
                    obj.type === 'IMAGE' &&
                    missingAssetSet.has((obj.props as ImageProps).assetId)
                  ) {
                    const p = obj.props as ImageProps;
                    const w = Math.max(obj.width, 40);
                    const h = Math.max(obj.height, 40);
                    return (
                      <Group
                        key={obj.id}
                        x={obj.x}
                        y={obj.y}
                        rotation={obj.rotation}
                        listening={false}
                      >
                        <Rect
                          width={w}
                          height={h}
                          cornerRadius={10}
                          fill="#FFF1F2"
                          stroke="#FDA4AF"
                          strokeWidth={1.5}
                          dash={[6, 4]}
                          perfectDrawEnabled={false}
                        />
                        <Text
                          x={10}
                          y={h / 2 - 16}
                          width={Math.max(w - 20, 20)}
                          text={
                            p.alt
                              ? `Image unavailable\n${p.alt}`
                              : 'Historical image unavailable'
                          }
                          fill="#BE123C"
                          fontSize={12}
                          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
                          fontStyle="600"
                          align="center"
                          wrap="word"
                          perfectDrawEnabled={false}
                        />
                      </Group>
                    );
                  }

                  return (
                    <CanvasObjectNode
                      key={obj.id}
                      workspaceId={workspaceId}
                      object={obj}
                      interactive={false}
                      isEditingText={false}
                      registerNode={noop}
                      onSelect={noop}
                      onDragStartNode={noop}
                      onDragMoveNode={noop}
                      onDragEndNode={noop}
                      onDoubleClickEdit={noop}
                    />
                  );
                })}
              </Layer>
            </Stage>
          )
        )}

        <ViewportControls
          scale={viewport.scale}
          gridEnabled={gridEnabled}
          onZoomIn={() =>
            setViewport((prev) =>
              zoomAroundPoint(prev, stageSize.width / 2, stageSize.height / 2, prev.scale * 1.2),
            )
          }
          onZoomOut={() =>
            setViewport((prev) =>
              zoomAroundPoint(prev, stageSize.width / 2, stageSize.height / 2, prev.scale / 1.2),
            )
          }
          onResetZoom={() =>
            setViewport((prev) =>
              zoomAroundPoint(prev, stageSize.width / 2, stageSize.height / 2, 1),
            )
          }
          onFitToScreen={() =>
            setViewport(fitViewportToObjects(previewObjects, stageSize.width, stageSize.height))
          }
          onToggleGrid={() => setGridEnabled((g) => !g)}
        />
      </div>

      {/* Non-destructive restore confirmation modal */}
      <Modal
        open={confirmOpen}
        onClose={() => {
          if (!restoring) setConfirmOpen(false);
        }}
        title="Restore this board version?"
        description="Your current board stays safe — SyncLayer records a PRE_RESTORE backup before restoring."
      >
        <div className="space-y-4">
          {detail && (
            <div className="rounded-2xl border border-border-subtle bg-canvas/70 px-3.5 py-2.5 text-xs text-ink-secondary">
              Restoring <strong className="text-ink-primary">{detail.version.label}</strong> (rev{' '}
              {detail.version.revision}, {detail.version.objectCount} object
              {detail.version.objectCount === 1 ? '' : 's'}) onto current revision{' '}
              <strong className="text-ink-primary">rev {currentRevision}</strong>. The revision
              number will increment monotonically.
            </div>
          )}

          {(needsMissingOptIn || hasMissingAssets) && (
            <div
              role="alert"
              className="rounded-2xl border border-[#fde68a] bg-[#fefce8] px-3.5 py-2.5 text-xs text-[#92400e]"
            >
              {missingAssetSet.size} historical image asset
              {missingAssetSet.size === 1 ? ' is' : 's are'} unavailable. You can cancel, or
              explicitly restore without those missing images so no broken references are created.
            </div>
          )}

          {restoreError && (
            <div
              role="alert"
              className="rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-xs text-[#be123c]"
            >
              <p>{restoreError}</p>
              {isConflict && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setIsConflict(false);
                    setRestoreError(null);
                    void onSyncLatest();
                  }}
                >
                  Sync latest board
                </Button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={restoring}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            {needsMissingOptIn || hasMissingAssets ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={restoring || hasUnsavedEdits}
                onClick={() => void handleConfirmRestore(true)}
                leftIcon={
                  restoring ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )
                }
              >
                {restoring ? 'Restoring…' : 'Restore without missing images'}
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={restoring || hasUnsavedEdits}
                onClick={() => void handleConfirmRestore(false)}
                leftIcon={
                  restoring ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )
                }
              >
                {restoring ? 'Restoring…' : 'Confirm restore'}
              </Button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
