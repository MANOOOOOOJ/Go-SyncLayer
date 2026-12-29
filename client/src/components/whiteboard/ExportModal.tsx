import type { BoardCommentDTO, CanvasObjectDTO } from '@synclayer/shared';
import { AlertTriangle, CheckCircle2, Download, FileImage, FileText, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../../utils/cn';
import { Badge, Button, Modal } from '../ui';
import {
  EXPORT_LIMITS,
  ExportError,
  captureExportSnapshot,
  computeExportBounds,
  computePdfTileGrid,
  computeSafePixelRatio,
  exportBoardToPdf,
  exportBoardToPng,
  type ExportBackground,
  type ExportPixelRatio,
  type ExportProgress,
  type ExportResult,
  type PdfLayoutMode,
  type PdfOrientation,
  type PdfPageSize,
} from './engine/exportBoard';

export type ExportFormat = 'png' | 'pdf';

interface ExportModalProps {
  open: boolean;
  workspaceId: string;
  boardTitle: string;
  objects: readonly CanvasObjectDTO[];
  comments: readonly BoardCommentDTO[];
  defaultGridEnabled: boolean;
  onClose: () => void;
  onExportSuccess?: (result: ExportResult) => void;
}

const pillCls = (active: boolean) =>
  cn(
    'rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-50',
    active
      ? 'border-accent-lavender bg-nav-active text-accent-violet'
      : 'border-border-subtle bg-surface text-ink-secondary hover:border-border-lavender hover:text-ink-primary',
  );

export function ExportModal({
  open,
  workspaceId,
  boardTitle,
  objects,
  comments,
  defaultGridEnabled: _defaultGridEnabled,
  onClose,
  onExportSuccess,
}: ExportModalProps) {
  const [format, setFormat] = useState<ExportFormat>('png');
  const [background, setBackground] = useState<ExportBackground>('white');
  const [pixelRatio, setPixelRatio] = useState<ExportPixelRatio>(2);
  const [orientation, setOrientation] = useState<PdfOrientation>('landscape');
  const [pageSize, setPageSize] = useState<PdfPageSize>('a4');
  const [pdfLayout, setPdfLayout] = useState<PdfLayoutMode>('fit');
  const [includeGrid, setIncludeGrid] = useState(false);
  const [includeCommentMarkers, setIncludeCommentMarkers] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [imageFailureCount, setImageFailureCount] = useState(0);
  const [lastResult, setLastResult] = useState<ExportResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    setErrorMessage(null);
    setImageFailureCount(0);
    setLastResult(null);
    setProgress(null);
  }, [open]);

  const preview = useMemo(() => {
    const snap = captureExportSnapshot(objects, comments);
    const computed = computeExportBounds(snap.objects, snap.comments, includeCommentMarkers);
    if (!computed) return { empty: true as const };

    const safe = computeSafePixelRatio(computed.width, computed.height, pixelRatio);
    const pdfPlan = computePdfTileGrid(computed, pageSize, orientation, pdfLayout);
    return {
      empty: false as const,
      objectCount: snap.objects.length,
      openMarkerCount: computed.markers.length,
      safe,
      pageCount: pdfPlan.tiles.length,
    };
  }, [objects, comments, includeCommentMarkers, pixelRatio, pageSize, orientation, pdfLayout]);

  const handleClose = () => {
    if (exporting) {
      abortRef.current?.abort();
    }
    onClose();
  };

  const runExport = async (allowPlaceholders = false) => {
    if (exporting || preview.empty) return;
    setErrorMessage(null);
    setImageFailureCount(0);
    setLastResult(null);
    setExporting(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result =
        format === 'png'
          ? await exportBoardToPng({
              workspaceId,
              boardTitle,
              objects,
              comments,
              background,
              pixelRatio,
              includeGrid,
              includeCommentMarkers,
              allowPlaceholders,
              signal: controller.signal,
              onProgress: setProgress,
            })
          : await exportBoardToPdf({
              workspaceId,
              boardTitle,
              objects,
              comments,
              orientation,
              pageSize,
              layout: pdfLayout,
              includeGrid,
              includeCommentMarkers,
              allowPlaceholders,
              signal: controller.signal,
              onProgress: setProgress,
            });

      setLastResult(result);
      onExportSuccess?.(result);
    } catch (err) {
      if (err instanceof ExportError) {
        if (err.code === 'EXPORT_CANCELLED') {
          setProgress(null);
        } else if (err.code === 'IMAGE_LOAD_FAILED') {
          setErrorMessage(err.message);
          setImageFailureCount(err.failedAssetIds.length);
        } else {
          setErrorMessage(err.message);
        }
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to export board.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setExporting(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      maxWidthClass="max-w-lg"
      badge={<Badge tone="lavender">Board Export</Badge>}
      title="Export whiteboard"
      description="Captures every active object cleanly without toolbars, selections, or temporary previews."
      footer={
        <>
          {exporting ? (
            <Button variant="secondary" size="sm" onClick={handleCancel}>
              Cancel export
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={handleClose}>
              Close
            </Button>
          )}
          {imageFailureCount > 0 && !exporting && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void runExport(true)}
            >
              Export with placeholders
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={exporting || preview.empty}
            leftIcon={
              exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )
            }
            onClick={() => void runExport(false)}
          >
            {exporting ? 'Exporting…' : `Export ${format.toUpperCase()}`}
          </Button>
        </>
      }
    >
      <div className="max-h-[62vh] space-y-4 overflow-y-auto pr-1">
        {/* Format switcher */}
        <div
          role="tablist"
          aria-label="Export format"
          className="grid grid-cols-2 gap-2 rounded-2xl bg-canvas p-1"
        >
          {(
            [
              { id: 'png', label: 'PNG Image', Icon: FileImage },
              { id: 'pdf', label: 'PDF Document', Icon: FileText },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              disabled={exporting}
              aria-selected={format === id}
              onClick={() => {
                setFormat(id);
                setErrorMessage(null);
                setImageFailureCount(0);
              }}
              className={cn(
                'flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender disabled:opacity-50',
                format === id
                  ? 'bg-surface text-accent-violet shadow-pill'
                  : 'text-ink-secondary hover:text-ink-primary',
              )}
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {preview.empty && (
          <div
            role="status"
            className="rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-xs font-medium text-[#be123c]"
          >
            This board is empty. Add at least one object before exporting.
          </div>
        )}

        {/* PNG options */}
        {format === 'png' && (
          <div className="space-y-3">
            <div>
              <p className="mb-1.5 text-xs font-bold text-ink-primary">Background</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="PNG background">
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={background === 'white'}
                  onClick={() => setBackground('white')}
                  className={pillCls(background === 'white')}
                >
                  White
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={background === 'transparent'}
                  onClick={() => setBackground('transparent')}
                  className={pillCls(background === 'transparent')}
                >
                  Transparent
                </button>
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold text-ink-primary">Resolution</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="PNG resolution">
                {([1, 2, 3] as const).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    disabled={exporting}
                    aria-pressed={pixelRatio === ratio}
                    onClick={() => setPixelRatio(ratio)}
                    className={pillCls(pixelRatio === ratio)}
                  >
                    {ratio}×{ratio === 2 ? ' (Crisp)' : ratio === 3 ? ' (Print)' : ' (Standard)'}
                  </button>
                ))}
              </div>
            </div>

            {!preview.empty && (
              <div className="rounded-2xl bg-canvas/70 px-3.5 py-2.5 text-xs text-ink-secondary">
                <p className="font-semibold text-ink-primary tabular-nums">
                  Output: {preview.safe.outputWidth} × {preview.safe.outputHeight} px
                  {preview.safe.wasClamped && ` (adjusted to ${preview.safe.effectivePixelRatio}×)`}
                </p>
                {preview.safe.wasClamped && (
                  <p className="mt-1 text-[11px] text-[#b45309]">
                    Large board resolution automatically adjusted to stay within safe browser memory limits ({EXPORT_LIMITS.MAX_CANVAS_SIDE_PX}px max side).
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* PDF options */}
        {format === 'pdf' && (
          <div className="space-y-3">
            <div>
              <p className="mb-1.5 text-xs font-bold text-ink-primary">Orientation</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="PDF orientation">
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={orientation === 'landscape'}
                  onClick={() => setOrientation('landscape')}
                  className={pillCls(orientation === 'landscape')}
                >
                  Landscape
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={orientation === 'portrait'}
                  onClick={() => setOrientation('portrait')}
                  className={pillCls(orientation === 'portrait')}
                >
                  Portrait
                </button>
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold text-ink-primary">Page size</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="PDF page size">
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={pageSize === 'a4'}
                  onClick={() => setPageSize('a4')}
                  className={pillCls(pageSize === 'a4')}
                >
                  A4
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={pageSize === 'letter'}
                  onClick={() => setPageSize('letter')}
                  className={pillCls(pageSize === 'letter')}
                >
                  Letter
                </button>
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold text-ink-primary">Layout</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="PDF layout">
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={pdfLayout === 'fit'}
                  onClick={() => setPdfLayout('fit')}
                  className={pillCls(pdfLayout === 'fit')}
                >
                  Fit to page
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  aria-pressed={pdfLayout === 'multi'}
                  onClick={() => setPdfLayout('multi')}
                  className={pillCls(pdfLayout === 'multi')}
                >
                  Multi-page (max {EXPORT_LIMITS.MAX_PDF_PAGES})
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-canvas/70 px-3.5 py-2.5 text-xs text-ink-secondary">
              {!preview.empty && (
                <p className="font-semibold text-ink-primary tabular-nums">
                  Estimated: {preview.pageCount} {preview.pageCount === 1 ? 'page' : 'pages'} · White paper background · 10 mm margin
                </p>
              )}
              <p className="mt-1 text-[11px] text-ink-muted">
                PDF pages contain high-resolution rasterized board images; text is not selectable.
              </p>
            </div>
          </div>
        )}

        {/* Shared optional toggles */}
        <div className="space-y-2 border-t border-border-subtle pt-3">
          <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-ink-secondary">
            <input
              type="checkbox"
              disabled={exporting}
              checked={includeGrid}
              onChange={(e) => setIncludeGrid(e.target.checked)}
              className="h-4 w-4 rounded border-border-subtle accent-accent-violet"
            />
            <span>Include subtle dot grid background</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-ink-secondary">
            <input
              type="checkbox"
              disabled={exporting}
              checked={includeCommentMarkers}
              onChange={(e) => setIncludeCommentMarkers(e.target.checked)}
              className="h-4 w-4 rounded border-border-subtle accent-accent-violet"
            />
            <span>Include open comment markers (off by default)</span>
          </label>
        </div>

        {/* Progress state */}
        {exporting && progress && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-2xl border border-border-lavender bg-nav-active/50 px-3.5 py-2.5 text-xs font-semibold text-accent-violet"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>{progress.message}</span>
          </div>
        )}

        {/* Error state */}
        {errorMessage && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-xs font-medium text-[#be123c]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <p>{errorMessage}</p>
              {imageFailureCount > 0 && (
                <p className="text-[11px] text-[#9f1239]">
                  You can retry once images load, or choose &ldquo;Export with placeholders&rdquo;.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Success state */}
        {lastResult && !exporting && !errorMessage && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-2xl border border-[#bbf7d0] bg-[#f0fdf4] px-3.5 py-2.5 text-xs font-semibold text-[#166534]"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              Exported {lastResult.filename}
              {lastResult.pageCount ? ` (${lastResult.pageCount} page${lastResult.pageCount === 1 ? '' : 's'})` : ''}
              {lastResult.placeholderCount > 0 ? ` · ${lastResult.placeholderCount} placeholder${lastResult.placeholderCount === 1 ? '' : 's'}` : ''}.
            </span>
          </div>
        )}
      </div>
    </Modal>
  );
}
