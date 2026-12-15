/** Only these local pages can be used as a sign-in destination. */
export const ISOMETRIC_PATH = '/isometric';

export function officeView(path: string | null): '/' | '/lite' | typeof ISOMETRIC_PATH {
  if (path === ISOMETRIC_PATH) return ISOMETRIC_PATH;
  return path === '/lite' || path === '/lite.html' ? '/lite' : '/';
}

export function officeLoginUrl(path: string): string {
  const view = officeView(path);
  return view === '/' ? '/login' : '/login?next=' + view;
}
