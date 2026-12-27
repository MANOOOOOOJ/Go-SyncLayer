import type { WorkspaceCoverKey, WorkspaceVisibility } from '@synclayer/shared';
import type { AvatarTone } from '../components/ui';

/**
 * ==============================================================================
 * PHASE 3 SAMPLE DATA ONLY
 * These records are static UI preview fixtures for the Dashboard & Shell routes.
 * Real PostgreSQL persistence, auth sessions, workspace CRUD, notifications,
 * and Socket.IO presence replace this file across Phases 4–9.
 * ==============================================================================
 */

export interface SampleWorkspace {
  id: string;
  name: string;
  description: string;
  memberCount: number;
  updatedLabel: string;
  coverKey: WorkspaceCoverKey;
  visibility: WorkspaceVisibility;
  category: string;
}

export interface SampleCollaborator {
  id: string;
  name: string;
  roleLabel: string;
  status: 'editing' | 'viewing';
  tone: AvatarTone;
}

export type SampleActivityKind = 'sticky' | 'shape' | 'text' | 'member' | 'board';

export interface SampleActivity {
  id: string;
  kind: SampleActivityKind;
  summary: string;
  timeAgo: string;
}

export interface SampleNotification {
  id: string;
  title: string;
  body: string;
  timeAgo: string;
  unread: boolean;
}

export const SAMPLE_CURRENT_USER = {
  name: 'You (Demo Preview)',
  shortName: 'You',
  email: 'demo-preview@local.invalid',
  roleTitle: 'Workspace Owner · Sample',
  tone: 'lavender' as AvatarTone,
} as const;

export const SAMPLE_WORKSPACES: readonly SampleWorkspace[] = [
  {
    id: 'sample-design-lab',
    name: 'Design Lab',
    description: 'Wireframes, visual explorations, and UI component critiques.',
    memberCount: 3,
    updatedLabel: '2m ago',
    coverKey: 'design-pink',
    visibility: 'TEAM',
    category: 'Design',
  },
  {
    id: 'sample-project-alpha',
    name: 'Project Alpha',
    description: 'Private sprint planning board and system architecture notes.',
    memberCount: 1,
    updatedLabel: '1h ago',
    coverKey: 'alpha-sky',
    visibility: 'PRIVATE',
    category: 'Product',
  },
  {
    id: 'sample-study-group',
    name: 'Study Group',
    description: 'Weekly CS study outlines, algorithm diagrams, and exam prep.',
    memberCount: 5,
    updatedLabel: '3h ago',
    coverKey: 'study-lavender',
    visibility: 'TEAM',
    category: 'Education',
  },
  {
    id: 'sample-creative-board',
    name: 'Creative Board',
    description: 'Public moodboard for brainstorming ideas and concept sketches.',
    memberCount: 4,
    updatedLabel: '1d ago',
    coverKey: 'creative-ice',
    visibility: 'PUBLIC',
    category: 'Ideation',
  },
];

export const SAMPLE_COLLABORATORS: readonly SampleCollaborator[] = [
  { id: 'c-you', name: 'You', roleLabel: 'Owner', status: 'editing', tone: 'lavender' },
  { id: 'c-aarav', name: 'Aarav', roleLabel: 'Editor', status: 'viewing', tone: 'sky' },
  { id: 'c-diya', name: 'Diya', roleLabel: 'Editor', status: 'editing', tone: 'pink' },
  { id: 'c-rohan', name: 'Rohan', roleLabel: 'Viewer', status: 'viewing', tone: 'mint' },
];

export const SAMPLE_REALTIME_AVATARS = [
  { id: 'a1', name: 'Aarav Patel', tone: 'sky' as AvatarTone },
  { id: 'a2', name: 'Diya Sharma', tone: 'pink' as AvatarTone },
  { id: 'a3', name: 'Rohan Mehta', tone: 'lavender' as AvatarTone },
  { id: 'a4', name: 'Maya Nair', tone: 'mint' as AvatarTone },
  { id: 'a5', name: 'Kabir Das', tone: 'peach' as AvatarTone },
] as const;

export const SAMPLE_ACTIVITIES: readonly SampleActivity[] = [
  {
    id: 'act-1',
    kind: 'sticky',
    summary: 'Diya added a sticky note',
    timeAgo: '2m ago',
  },
  {
    id: 'act-2',
    kind: 'shape',
    summary: 'Aarav moved a shape',
    timeAgo: '5m ago',
  },
  {
    id: 'act-3',
    kind: 'text',
    summary: 'You changed the text',
    timeAgo: '8m ago',
  },
  {
    id: 'act-4',
    kind: 'member',
    summary: 'Rohan joined Study Group',
    timeAgo: '1h ago',
  },
  {
    id: 'act-5',
    kind: 'board',
    summary: 'New document created',
    timeAgo: '3h ago',
  },
];

export const SAMPLE_NOTIFICATIONS: readonly SampleNotification[] = [
  {
    id: 'n-1',
    title: 'Sample workspace invite',
    body: 'Diya invited you to collaborate on Design Lab (preview only).',
    timeAgo: '4m ago',
    unread: true,
  },
  {
    id: 'n-2',
    title: 'Sample board update',
    body: 'Aarav updated shapes in Project Alpha (illustrative activity).',
    timeAgo: '28m ago',
    unread: true,
  },
  {
    id: 'n-3',
    title: 'Phase 4 prerequisite',
    body: 'Live notifications activate once PostgreSQL & Socket.IO are connected.',
    timeAgo: '1d ago',
    unread: false,
  },
];
