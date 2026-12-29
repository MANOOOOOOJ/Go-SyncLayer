import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UserDTO } from '@synclayer/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { getSafeNextPath } from '../components/auth/ProtectedRoute';
import { ApiClientError } from '../services/api';
import * as authService from '../services/authService';

const USER: UserDTO = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'diya@example.com',
  name: 'Diya Sharma',
  avatarUrl: null,
  bio: null,
  jobTitle: null,
  planTier: 'FREE',
  createdAt: new Date().toISOString(),
};

describe('Phase 4 Frontend Authentication & Route Guards', () => {
  beforeAll(async () => {
    await Promise.all([
      import('../pages/DashboardPage'),
      import('../pages/LoginPage'),
      import('../pages/SettingsPage'),
    ]);
  });

  it('sanitizes redirect next paths to block open redirects', () => {
    expect(getSafeNextPath('/dashboard')).toBe('/dashboard');
    expect(getSafeNextPath('https://evil.example')).toBe('/dashboard');
    expect(getSafeNextPath('//evil.example')).toBe('/dashboard');
    expect(getSafeNextPath('/\\evil.example')).toBe('/dashboard');
  });

  it('redirects unauthenticated users from /dashboard to /login?next=%2Fdashboard', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValueOnce(
      new ApiClientError(401, 'UNAUTHORIZED', 'Authentication required.'),
    );

    window.history.pushState({}, '', '/dashboard');
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    });
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toContain('next=%2Fdashboard');
  });

  it('validates login inputs and displays server authentication errors', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockRejectedValueOnce(new Error('Unauth'));
    vi.spyOn(authService, 'loginAccount').mockRejectedValueOnce(
      new ApiClientError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'),
    );

    window.history.pushState({}, '', '/login');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'diya@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'WrongPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid email or password.');
    });
  });

  it('logs out from account dropdown and redirects to clean /login without ?next=', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(USER);
    const logoutSpy = vi.spyOn(authService, 'logoutAccount').mockResolvedValueOnce(undefined);

    window.history.pushState({}, '', '/dashboard');
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Open account menu' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => {
      expect(logoutSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    });
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('');
  });

  it('redirects to /login?passwordChanged=1 with confirmation banner after changing password', async () => {
    vi.spyOn(authService, 'fetchCurrentUser').mockResolvedValue(USER);
    vi.spyOn(authService, 'fetchActiveSessions').mockResolvedValue([]);
    const changeSpy = vi.spyOn(authService, 'changeAccountPassword').mockResolvedValueOnce(undefined);

    window.history.pushState({}, '', '/settings');
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Change password' })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'OldPassword123' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'NewPassword456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));

    await waitFor(() => {
      expect(changeSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status')).toHaveTextContent(/Password updated/i);
    });
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('?passwordChanged=1');
  });
});
