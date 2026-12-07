import { useEffect, useRef, useState } from 'react';
import type { ToastMessage } from './app-contracts';
import { ERROR_TOAST_TIMEOUT_MS } from './ui-primitives';

export function useToast() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const dismissToast = () => {
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current);
    toastTimer.current = undefined;
    setToast(null);
  };
  const showToast = (nextToast: ToastMessage) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(nextToast);
    toastTimer.current = window.setTimeout(
      dismissToast,
      nextToast.tone === 'error'
        ? ERROR_TOAST_TIMEOUT_MS
        : nextToast.actionLabel ? 5000 : 2400,
    );
  };

  useEffect(() => () => { if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current); }, []);
  return { toast, showToast, dismissToast };
}
