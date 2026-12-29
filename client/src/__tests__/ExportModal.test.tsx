import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CanvasObjectDTO } from '@synclayer/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportModal } from '../components/whiteboard/ExportModal';
import * as exportBoard from '../components/whiteboard/engine/exportBoard';

const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const SAMPLE_OBJ: CanvasObjectDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  documentId: DOC_ID,
  type: 'RECT',
  x: 100,
  y: 120,
  width: 240,
  height: 160,
  rotation: 0,
  zIndex: 1,
  props: { stroke: '#7C3AED', fill: '#EDE9FE', strokeWidth: 2 },
  version: 1,
  revision: 0,
  createdById: null,
  updatedById: null,
  deletedAt: null,
  updatedAt: '2026-12-28T10:00:00.000Z',
};

describe('Phase 6E.4 ExportModal component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults comment markers OFF, shows PDF raster disclaimer, and blocks empty boards', () => {
    const { rerender } = render(
      <ExportModal
        open
        workspaceId={WS_ID}
        boardTitle="Empty Board"
        objects={[]}
        comments={[]}
        defaultGridEnabled
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/This board is empty/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export PNG' })).toBeDisabled();
    expect(screen.getByLabelText(/Include open comment markers/i)).not.toBeChecked();

    rerender(
      <ExportModal
        open
        workspaceId={WS_ID}
        boardTitle="Demo Board"
        objects={[SAMPLE_OBJ]}
        comments={[]}
        defaultGridEnabled
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'PDF Document' }));
    expect(screen.getByText(/text is not selectable/i)).toBeInTheDocument();
    expect(screen.getByText(/Multi-page \(max 24\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
  });

  it('disables duplicate triggers while running, supports cancel, and offers placeholder retry on image failure', async () => {
    let rejectPending: ((err: unknown) => void) | null = null;
    const pngSpy = vi.spyOn(exportBoard, 'exportBoardToPng').mockImplementation(
      (opts) =>
        new Promise((_resolve, reject) => {
          rejectPending = reject;
          opts.signal?.addEventListener('abort', () => {
            reject(new exportBoard.ExportError('EXPORT_CANCELLED', 'Export cancelled.'));
          });
        }),
    );

    render(
      <ExportModal
        open
        workspaceId={WS_ID}
        boardTitle="Demo Board"
        objects={[SAMPLE_OBJ]}
        comments={[]}
        defaultGridEnabled
        onClose={vi.fn()}
      />,
    );

    // Trigger export -> disables duplicate Export clicks and format tab
    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }));
    expect(pngSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Exporting…' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'PDF Document' })).toBeDisabled();

    // Cancel aborts cleanly with no error alert
    fireEvent.click(screen.getByRole('button', { name: 'Cancel export' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Export PNG' })).toBeEnabled();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Image failure shows alert + "Export with placeholders" retry button
    pngSpy.mockRejectedValueOnce(
      new exportBoard.ExportError('IMAGE_LOAD_FAILED', '1 image could not be loaded for export.', ['a1']),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('1 image could not be loaded');
    });
    expect(screen.getByRole('button', { name: 'Export with placeholders' })).toBeInTheDocument();

    pngSpy.mockResolvedValueOnce({
      filename: 'demo-board-2026-12-28.png',
      mimeType: 'image/png',
      byteSize: 2048,
      width: 600,
      height: 400,
      placeholderCount: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export with placeholders' }));
    await waitFor(() => {
      expect(screen.getByText(/Exported demo-board-2026-12-28\.png/i)).toBeInTheDocument();
    });
    expect(pngSpy).toHaveBeenLastCalledWith(expect.objectContaining({ allowPlaceholders: true }));
    void rejectPending;
  });
});
