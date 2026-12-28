import crypto from 'node:crypto';

/**
 * Builds a clean, URL-safe unique slug with a short random suffix to avoid collisions.
 */
export function createWorkspaceSlug(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  const prefix = base || 'workspace';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${suffix}`;
}
