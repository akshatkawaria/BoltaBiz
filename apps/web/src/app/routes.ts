import { useEffect, useState } from 'react';
import type { MessageKey } from '../lib/i18n/messages';

export const ROUTES = ['dashboard', 'voice', 'stock', 'history', 'udhaar'] as const;
export type Route = (typeof ROUTES)[number];

export const ROUTE_LABELS: Record<Route, MessageKey> = {
  dashboard: 'nav.dashboard',
  voice: 'nav.voice',
  stock: 'nav.stock',
  history: 'nav.history',
  udhaar: 'nav.udhaar',
};

/** "#/history" → "history". Unknown or empty hashes go to the dashboard. */
export function parseRoute(hash: string): Route {
  const name = hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return (ROUTES as readonly string[]).includes(name ?? '') ? (name as Route) : 'dashboard';
}

export const hrefFor = (route: Route) => `#/${route}`;

/** Tiny hash router: no server configuration needed, works on any static host. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(route: Route): void {
  window.location.hash = hrefFor(route);
}
