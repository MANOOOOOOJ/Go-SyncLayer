import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BoardVersionDetailDTO, BoardVersionSummaryDTO } from '@synclayer/shared';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VersionHistoryDrawer } from '../components/whiteboard/VersionHistoryDrawer';
import { VersionPreviewOverlay } from '../components/whiteboard/VersionPreviewOverlay';

vi.mock('react-konva', () => ({
  Stage: ({ children }: { children?: ReactNode }) => <div data-testid="konva-stage">{children}</div>,
  Layer: ({ children }: { children?: ReactNode }) => <div data-testid="konva-layer">{children}</div>,
  Group: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rect: () => <div data-testid="konva-rect" />,
  Ellipse: () => <div data-testid="konva-ellipse" />,
  Line: () => <div data-testid="konva-line" />,
  Arrow: () => <div data-testid="konva-arrow" />,
  Text: ({ text }: { text?: string }) => <div data-testid="konva-text">{text}</div>,
  Shape: () => <div data-testid="konva-shape" />,
  Image: () => <div data-testid="konva-image" />,
}));

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VER_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_ASSET_ID = '99999999-9999-4999-8999-999999999999';

const SAMPLE_VERSION: BoardVersionSummaryDTO = {
  id: VER_ID,
  documentId: DOC_ID,
  revision: 12,
  label: 'Sprint 4 Checkpoint',
  reason: 'MANUAL',
  objectCount: 2,
  createdBy: { id: '22222222-2222-4222-8222-222222222222', name: 'Owner User', avatarUrl: null, jobTitle: null },
  createdAt: new Date().toISOString(),
};

describe('Phase 6E.5 VersionHistoryDrawer & VersionPreviewOverlay', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 700,
      width: 1200,
      height: 700,
      toJSON: () => ({}),
    });
  });

  it('allows writers to save checkpoints and preview versions, hides form for viewers', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onPreview = vi.fn();

    const { rerender } = render(
      <VersionHistoryDrawer
        open
        versions={[]}
        currentRevision={3}
        maxPerDocument={50}
        autoIntervalRevisions={25}
        loading={false}
        error={null}
        canWrite
        isArchived={false}
        activePreviewId={null}
        onClose={vi.fn()}
        onCreateVersion={onCreate}
        onPreviewVersion={onPreview}
      />,
    );

    expect(screen.getByText(/No saved versions yet/i)).toBeInTheDocument();
    const input = screen.getByLabelText('Version label');
    fireEvent.change(input, { target: { value: 'Milestone A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith('Milestone A');
    });

    rerender(
      <VersionHistoryDrawer
        open
        versions={[SAMPLE_VERSION]}
        currentRevision={12}
        maxPerDocument={50}
        autoIntervalRevisions={25}
        loading={false}
        error={null}
        canWrite={false}
        isArchived={false}
        activePreviewId={null}
        onClose={vi.fn()}
        onCreateVersion={onCreate}
        onPreviewVersion={onPreview}
      />,
    );

    expect(screen.queryByLabelText('Version label')).not.toBeInTheDocument();
    expect(screen.getByText(/View-only access/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Preview Sprint 4 Checkpoint/i }));
    expect(onPreview).toHaveBeenCalledWith(VER_ID);
  });

  it('shows missing-image opt-in restore, blocks while unsaved edits exist, and recovers from 409 conflicts', async () => {
    const detailWithMissing: BoardVersionDetailDTO = {
      version: SAMPLE_VERSION,
      currentRevision: 15,
      missingAssetIds: [MISSING_ASSET_ID],
      storageConfigured: true,
      snapshot: {
        schemaVersion: 1,
        gridEnabled: true,
        objects: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            type: 'IMAGE',
            x: 20,
            y: 20,
            width: 200,
            height: 140,
            rotation: 0,
            zIndex: 1,
            props: { assetId: MISSING_ASSET_ID, naturalWidth: 400, naturalHeight: 280, alt: 'Old logo' },
          },
        ],
      },
    };

    const onRestore = vi.fn().mockRejectedValueOnce(
      Object.assign(new Error('Newer edits were saved.'), { code: 'VERSION_RESTORE_CONFLICT' }),
    );
    const onSyncLatest = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { rerender } = render(
      <VersionPreviewOverlay
        workspaceId={WS_ID}
        documentId={DOC_ID}
        detail={detailWithMissing}
        loading={false}
        error={null}
        currentRevision={15}
        canWrite
        isArchived={false}
        hasUnsavedEdits
        onClose={onClose}
        onRestore={onRestore}
        onSyncLatest={onSyncLatest}
      />,
    );

    expect(screen.getByText(/Read-only preview/i)).toBeInTheDocument();
    expect(screen.getByText(/Wait for pending edits to finish saving/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore version' })).toBeDisabled();
    expect(screen.getByText(/1 historical image asset is no longer available/i)).toBeInTheDocument();

    rerender(
      <VersionPreviewOverlay
        workspaceId={WS_ID}
        documentId={DOC_ID}
        detail={detailWithMissing}
        loading={false}
        error={null}
        currentRevision={15}
        canWrite
        isArchived={false}
        hasUnsavedEdits={false}
        onClose={onClose}
        onRestore={onRestore}
        onSyncLatest={onSyncLatest}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Restore version' }));
    const confirmMissingBtn = screen.getByRole('button', {
      name: 'Restore without missing images',
    });
    fireEvent.click(confirmMissingBtn);

    await waitFor(() => {
      expect(onRestore).toHaveBeenCalledWith({
        versionId: VER_ID,
        expectedRevision: 15,
        skipMissingImages: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sync latest board' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sync latest board' }));
    expect(onSyncLatest).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
