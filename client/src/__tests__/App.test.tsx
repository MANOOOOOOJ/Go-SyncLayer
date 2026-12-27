import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HealthStatusDTO } from '@synclayer/shared';
import { App } from '../App';
import * as api from '../services/api';

describe('Phase 1 client shell', () => {
  it('renders SyncLayer branding and live health probe data', async () => {
    const mockHealth: HealthStatusDTO = {
      status: 'ok',
      service: 'go-synclayer-api',
      phase: 1,
      environment: 'test',
      uptimeSeconds: 12,
      timestamp: new Date().toISOString(),
      realtime: { transport: 'socket.io', connectedClients: 0 },
      database: 'unconfigured',
      databaseNote: 'DATABASE_URL not set yet.',
    };

    vi.spyOn(api, 'fetchHealthStatus').mockResolvedValueOnce(mockHealth);

    render(<App />);

    expect(screen.getByText('SyncLayer')).toBeInTheDocument();
    expect(screen.getByText('Work together. Stay in sync.')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Online (v1.0 shell)')).toBeInTheDocument();
      expect(screen.getByText('unconfigured')).toBeInTheDocument();
      expect(screen.getByText('0 connected')).toBeInTheDocument();
    });
  });

  it('displays an honest unreachable state when the API fails', async () => {
    vi.spyOn(api, 'fetchHealthStatus').mockRejectedValueOnce(new Error('Network down'));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Unreachable')).toBeInTheDocument();
      expect(screen.getByText('Network down')).toBeInTheDocument();
    });
  });
});
