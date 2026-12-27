import { Accordion, SectionHeading, type AccordionItemData } from '../ui';

const FAQ_ITEMS: readonly AccordionItemData[] = [
  {
    id: 'what-is-synclayer',
    question: 'What is Go-SyncLayer (SyncLayer)?',
    answer:
      'Go-SyncLayer is a full-stack real-time collaborative workspace and whiteboard platform built with React, Konva, Node.js, Express, Socket.IO, PostgreSQL, and Prisma.',
  },
  {
    id: 'real-time-sync',
    question: 'How will real-time synchronization work?',
    answer:
      'Collaborators join workspace-specific Socket.IO rooms. Live cursor updates and stroke previews stream ephemerally at throttled rates, while committed canvas operations are validated with Zod, assigned monotonic revisions, and persisted in batched PostgreSQL transactions.',
  },
  {
    id: 'current-phase',
    question: 'Which features are live right now in Phase 2?',
    answer:
      'Phase 2 delivers the SyncLayer design system, reusable UI components, responsive marketing landing page, and Express health-check shell. Authentication, PostgreSQL migrations, workspace CRUD, and live whiteboard collaboration roll out sequentially in Phases 3–9.',
  },
  {
    id: 'permissions',
    question: 'What workspace roles and permissions are supported?',
    answer:
      'Each workspace supports OWNER (full management and invitations), EDITOR (create, move, edit, and delete canvas objects), and VIEWER (read-only canvas access plus presence visibility). Public workspaces allow read-only browsing without edits.',
  },
  {
    id: 'canvas-library',
    question: 'Why did SyncLayer choose Konva.js instead of a pre-built whiteboard widget?',
    answer:
      'Konva.js and react-konva are MIT-licensed with no mandatory watermark, integrate cleanly with React 19, and give complete ownership over layered rendering, structured object JSON, undo/redo stacks, and Socket.IO delta sync.',
  },
  {
    id: 'self-host',
    question: 'Can I run Go-SyncLayer locally or self-host it?',
    answer:
      'Yes. The repository uses npm workspaces (`shared`, `server`, `client`), Node.js 24 LTS (`.nvmrc`), and a documented `.env.example`. Once PostgreSQL is connected in Phase 4, both frontend and backend can be deployed independently.',
  },
];

export function FaqSection() {
  return (
    <section id="faq" className="mx-auto max-w-3xl scroll-mt-20 px-4 py-14 sm:px-6 sm:py-20">
      <SectionHeading
        eyebrow="FAQ"
        eyebrowTone="sky"
        title="Frequently asked questions"
        subtitle="Straight answers about the architecture, collaboration model, and current rollout phase."
      />
      <Accordion items={FAQ_ITEMS} defaultOpenId="what-is-synclayer" className="mt-10" />
    </section>
  );
}
