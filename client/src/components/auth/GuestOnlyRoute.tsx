import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Skeleton } from '../ui';
import { getSafeNextPath } from './ProtectedRoute';

export function GuestOnlyRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const [searchParams] = useSearchParams();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6" aria-busy="true">
        <Skeleton className="h-[420px] w-full max-w-md rounded-3xl" />
      </div>
    );
  }

  if (isAuthenticated) {
    const target = getSafeNextPath(searchParams.get('next'), '/dashboard');
    return <Navigate to={target} replace />;
  }

  return <>{children}</>;
}
