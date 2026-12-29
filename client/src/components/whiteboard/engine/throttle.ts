export interface ThrottledEmitter<T> {
  /** Sends at most once per `intervalMs`, coalescing intermediate updates with trailing flush. */
  schedule: (value: T) => void;
  /** Sends immediately (used for `start` / `end` / `cancel`) and cancels pending trailing frame. */
  flushImmediate: (value: T) => void;
  /** Cancels any pending trailing emission without invoking `send`. */
  cancel: () => void;
}

export function createThrottledEmitter<T>(
  send: (value: T) => void,
  intervalMs: number,
): ThrottledEmitter<T> {
  let lastSentAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T | null = null;
  let hasPending = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    schedule(value: T) {
      const now = Date.now();
      const elapsed = now - lastSentAt;
      if (elapsed >= intervalMs && timer === null) {
        lastSentAt = now;
        send(value);
        return;
      }
      pending = value;
      hasPending = true;
      if (timer !== null) return;
      const delay = Math.max(0, intervalMs - elapsed);
      timer = setTimeout(() => {
        timer = null;
        if (!hasPending) return;
        const latest = pending as T;
        pending = null;
        hasPending = false;
        lastSentAt = Date.now();
        send(latest);
      }, delay);
    },

    flushImmediate(value: T) {
      clearTimer();
      pending = null;
      hasPending = false;
      lastSentAt = Date.now();
      send(value);
    },

    cancel() {
      clearTimer();
      pending = null;
      hasPending = false;
    },
  };
}
