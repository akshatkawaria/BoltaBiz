import { useEffect, useState } from 'react';
import type { MessageKey } from '../lib/i18n/messages';

export const ROUTES = [
  'dashboard',
  'assistant',
  'voice',
  'stock',
  'audit',
  'history',
  'udhaar',
  'setup',
] as const;
export type Route = (typeof ROUTES)[number];

export const ROUTE_LABELS: Record<Route, MessageKey> = {
  dashboard: 'nav.dashboard',
  assistant: 'nav.assistant',
  voice: 'nav.voice',
  stock: 'nav.stock',
  audit: 'nav.audit',
  history: 'nav.history',
  udhaar: 'nav.udhaar',
  setup: 'nav.setup',
};

/** The phone tab bar has room for six; Setup and the assistant are reached from the header. */
export const MOBILE_TAB_ROUTES = ROUTES.filter((r) => r !== 'setup' && r !== 'assistant');

/** "#/history" → "history". Unknown or empty hashes go to the dashboard. */
export function parseRoute(hash: string): Route {
  const name = hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return (ROUTES as readonly string[]).includes(name ?? '') ? (name as Route) : 'dashboard';
}

export const hrefFor = (route: Route, param?: string) =>
  param ? `#/${route}/${encodeURIComponent(param)}` : `#/${route}`;

/** "#/audit/abc123" → "abc123"; null when there is no second segment. */
export function parseParam(hash: string): string | null {
  const second = hash.replace(/^#\/?/, '').split('?')[0]?.split('/')[1];
  return second ? decodeURIComponent(second) : null;
}

export function useRouteParam(): string | null {
  const [param, setParam] = useState<string | null>(() => parseParam(window.location.hash));
  useEffect(() => {
    const onChange = () => setParam(parseParam(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return param;
}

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

export function navigate(route: Route, param?: string): void {
  window.location.hash = hrefFor(route, param);
}
