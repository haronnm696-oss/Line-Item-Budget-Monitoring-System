import { useEffect } from 'react';

/**
 * A section that loads its own list tells its page how many rows it shows
 * (the project page's tab badges). `count` is null while the list loads:
 * nothing is reported then, so a reload keeps the last number on show.
 * `onCount` is optional and must be stable (a state setter).
 */
export function useReportCount(onCount, count) {
  useEffect(() => {
    if (onCount && count != null) onCount(count);
  }, [onCount, count]);
}
