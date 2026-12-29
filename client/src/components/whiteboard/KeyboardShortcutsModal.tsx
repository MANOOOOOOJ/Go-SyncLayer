import { Badge, Modal } from '../ui';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ keys: string; desc: string }>;
}> = [
  {
    title: 'Tools',
    items: [
      { keys: 'V', desc: 'Select & transform' },
      { keys: 'P / H', desc: 'Pan canvas' },
      { keys: 'F', desc: 'Freehand drawing' },
      { keys: 'E', desc: 'Object eraser' },
      { keys: 'R', desc: 'Rectangle' },
      { keys: 'O', desc: 'Circle / Ellipse' },
      { keys: 'L', desc: 'Line' },
      { keys: 'A', desc: 'Arrow' },
      { keys: 'T', desc: 'Text' },
      { keys: 'N', desc: 'Sticky note' },
    ],
  },
  {
    title: 'Selection & Editing',
    items: [
      { keys: 'Shift + Click', desc: 'Toggle object or group' },
      { keys: 'Ctrl/Cmd + A', desc: 'Select all objects' },
      { keys: 'Ctrl/Cmd + G', desc: 'Group selection' },
      { keys: 'Ctrl/Cmd + Shift + G', desc: 'Ungroup selection' },
      { keys: 'Ctrl/Cmd + C', desc: 'Copy selection' },
      { keys: 'Ctrl/Cmd + V', desc: 'Paste with offset' },
      { keys: 'Ctrl/Cmd + D', desc: 'Duplicate selection' },
      { keys: 'Delete / Backspace', desc: 'Delete selection' },
      { keys: 'Escape', desc: 'Deselect / cancel tool' },
    ],
  },
  {
    title: 'History & Viewport',
    items: [
      { keys: 'Ctrl/Cmd + Z', desc: 'Undo' },
      { keys: 'Ctrl/Cmd + Shift + Z', desc: 'Redo (or Ctrl + Y)' },
      { keys: 'Space + Drag', desc: 'Temporary pan' },
      { keys: '+ / -', desc: 'Zoom in / out' },
      { keys: '0', desc: 'Reset zoom to 100%' },
      { keys: 'Shift + P', desc: 'Toggle presentation mode' },
      { keys: '?', desc: 'Toggle this shortcuts panel' },
    ],
  },
];

export function KeyboardShortcutsModal({ open, onClose }: KeyboardShortcutsModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidthClass="max-w-2xl"
      badge={<Badge tone="lavender">Keyboard Reference</Badge>}
      title="Keyboard shortcuts"
      description="Shortcuts pause automatically whenever you type inside inputs, textareas, or inline note editors."
    >
      <div className="grid max-h-[65vh] gap-5 overflow-y-auto pr-1 sm:grid-cols-2">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title} className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-ink-muted">
              {group.title}
            </h3>
            <ul className="space-y-1.5">
              {group.items.map((item) => (
                <li
                  key={item.keys}
                  className="flex items-center justify-between gap-2 rounded-xl bg-canvas/70 px-3 py-1.5 text-xs"
                >
                  <span className="text-ink-secondary">{item.desc}</span>
                  <kbd className="shrink-0 rounded-md border border-border-subtle bg-surface px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-primary shadow-pill">
                    {item.keys}
                  </kbd>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
