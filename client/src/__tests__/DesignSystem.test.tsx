import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Accordion, AvatarGroup, Badge, Button, WorkspaceCover } from '../components/ui';

describe('SyncLayer Design System Components', () => {
  it('renders Button and fires click handler', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Create Workspace</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Create Workspace' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders Badge with optional status dot', () => {
    render(
      <Badge tone="mint" withDot>
        Online
      </Badge>,
    );
    expect(screen.getByText('Online')).toBeInTheDocument();
  });

  it('renders AvatarGroup overflow counter accurately', () => {
    render(
      <AvatarGroup
        max={3}
        members={[
          { id: '1', name: 'Aarav Patel' },
          { id: '2', name: 'Diya Sharma' },
          { id: '3', name: 'Rohan Mehta' },
          { id: '4', name: 'Maya Nair' },
          { id: '5', name: 'Kabir Das' },
        ]}
      />,
    );
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('toggles Accordion FAQ items accessibly', () => {
    render(
      <Accordion
        items={[
          { id: 'a', question: 'Question A?', answer: 'Answer A' },
          { id: 'b', question: 'Question B?', answer: 'Answer B' },
        ]}
        defaultOpenId="a"
      />,
    );

    const btnA = screen.getByRole('button', { name: 'Question A?' });
    const btnB = screen.getByRole('button', { name: 'Question B?' });

    expect(btnA).toHaveAttribute('aria-expanded', 'true');
    expect(btnB).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(btnB);
    expect(btnB).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Answer B')).toBeInTheDocument();
  });

  it('renders WorkspaceCover privacy badge label', () => {
    render(
      <WorkspaceCover
        coverKey="alpha-sky"
        visibility="PRIVATE"
        alt="Project Alpha cover"
      />,
    );
    expect(screen.getByRole('img', { name: 'Private workspace' })).toBeInTheDocument();
  });
});
