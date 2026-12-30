export function getBrowserStorage(
  windowLike: Pick<Window, 'localStorage'> | null = typeof window === 'undefined' ? null : window,
): Storage | undefined {
  try {
    return windowLike?.localStorage;
  } catch {
    return undefined;
  }
}
