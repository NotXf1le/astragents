import { useEffect, useState } from 'react';
import { subscribeWindowFocus } from './browser-lifecycle';

export function useAccountRefresh() {
  const [accountRefreshEpoch, setAccountRefreshEpoch] = useState(0);
  useEffect(() => {
    const refresh = () => setAccountRefreshEpoch((epoch) => epoch + 1);
    const refreshOnFocus = () => refresh();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = window.setInterval(refresh, 60_000);
    const unsubscribeFocus = subscribeWindowFocus(refreshOnFocus);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      unsubscribeFocus();
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  return accountRefreshEpoch;
}
