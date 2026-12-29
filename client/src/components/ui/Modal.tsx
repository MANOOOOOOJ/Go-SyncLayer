import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '../../utils/cn';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  badge?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  badge,
  children,
  footer,
  maxWidthClass = 'max-w-md',
}: ModalProps) {
  const titleId = useId();
  const descId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            aria-hidden="true"
            className="absolute inset-0 bg-[#111837]/25 backdrop-blur-[2px]"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descId : undefined}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className={cn(
              'relative z-10 w-full rounded-3xl border border-border-subtle bg-surface p-6 shadow-soft sm:p-7',
              maxWidthClass,
            )}
          >
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="absolute top-4 right-4 inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-nav-active/70 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-lavender"
            >
              <X className="h-4 w-4" />
            </button>

            {badge && <div className="mb-3">{badge}</div>}

            <h2 id={titleId} className="pr-8 text-xl font-extrabold tracking-[-0.02em] text-ink-primary">
              {title}
            </h2>

            {description && (
              <p id={descId} className="mt-2 text-sm leading-relaxed text-ink-secondary">
                {description}
              </p>
            )}

            {children && <div className="mt-4">{children}</div>}

            {footer && <div className="mt-6 flex flex-wrap justify-end gap-2.5">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
