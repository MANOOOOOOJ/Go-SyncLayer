import type { SampleCollaborator } from '../../data/sampleDashboardData';
import { Avatar, Card } from '../ui';

interface CollaboratorsPanelProps {
  collaborators: readonly SampleCollaborator[];
}

export function CollaboratorsPanel({ collaborators }: CollaboratorsPanelProps) {
  return (
    <Card radius="3xl" className="p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[15px] font-bold text-ink-primary">Online Collaborators</h2>
          <p className="text-[11px] text-ink-muted">Sample presence · Live in Phase 8</p>
        </div>
        <span
          title="Sample online indicator"
          aria-label="Sample online indicator"
          className="h-2.5 w-2.5 shrink-0 rounded-full bg-status-online"
        />
      </div>

      <ul className="mt-4 space-y-3.5">
        {collaborators.map((person) => {
          const isEditing = person.status === 'editing';
          return (
            <li key={person.id} className="flex items-center gap-3">
              <Avatar name={person.name} tone={person.tone} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink-primary">{person.name}</p>
                <p
                  className={
                    isEditing
                      ? 'flex items-center gap-1.5 text-xs font-medium text-[#10b981]'
                      : 'text-xs text-ink-muted'
                  }
                >
                  {isEditing && (
                    <span
                      aria-hidden="true"
                      className={
                        person.tone === 'pink'
                          ? 'h-1.5 w-1.5 rounded-full bg-accent-pink'
                          : 'h-1.5 w-1.5 rounded-full bg-accent-sky'
                      }
                    />
                  )}
                  <span>{isEditing ? 'Editing now' : 'Viewing'}</span>
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-card-tint px-2 py-0.5 text-[10px] font-semibold text-ink-secondary">
                {person.roleLabel}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
