import type { ReactNode } from 'react';

const windowFocusSubscribers = new Set<() => void>();

const notifyWindowFocus = () => windowFocusSubscribers.forEach((subscriber) => subscriber());

export function subscribeWindowFocus(subscriber: () => void): () => void {
  windowFocusSubscribers.add(subscriber);
  if (windowFocusSubscribers.size === 1) window.addEventListener('focus', notifyWindowFocus);
  return () => {
    windowFocusSubscribers.delete(subscriber);
    if (windowFocusSubscribers.size === 0) window.removeEventListener('focus', notifyWindowFocus);
  };
}

export function ResearchView({ children }: { children: ReactNode }) {
  return (
    <main className="utility-main research-main view-enter">
      <h1 className="sr-only">Research</h1>
      {children}
    </main>
  );
}
