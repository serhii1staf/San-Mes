/**
 * The live scroll position of a profile, for its tabs to render more of a list before the reader gets
 * to the end of what is rendered (see "MORE AS THE READER NEARS THE END" in ProfileContentTabs).
 *
 * `onScroll` is the `listener` of the screen's native-driver scroll event. React Native hands every
 * scroll event to JS whether or not anything listens (ScrollView always installs its own `onScroll`),
 * so keeping the position costs two assignments and a comparison per event. The callback is armed at
 * a point of the page and runs once, at the first event that reaches it, never on every frame. The
 * resting offset (scrollRest.ts) is not enough here: it only changes when a fling has ended, and a
 * long fling would reach the end of the rendered posts first.
 */
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

export interface ScrollReach {
  /** The offset and the viewport height of the last scroll event; 0 before the first. */
  offset(): number;
  viewport(): number;
  /** `onReach` once, at the first scroll event whose viewport ends at or below `y` (a page y). */
  arm(y: number, onReach: () => void): void;
  disarm(): void;
}

/** The store, and the `listener` for the ScrollView's native-driver `onScroll` event. */
export function createScrollReach(): { reach: ScrollReach; onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void } {
  let offset = 0;
  let viewport = 0;
  let armedAt = 0;
  let onReach: (() => void) | null = null;
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const ne = e.nativeEvent;
    offset = ne.contentOffset.y;
    viewport = ne.layoutMeasurement.height;
    if (onReach === null || offset + viewport < armedAt) return;
    const cb = onReach;
    onReach = null;
    cb();
  };
  const reach: ScrollReach = {
    offset: () => offset,
    viewport: () => viewport,
    arm: (y, cb) => {
      armedAt = y;
      onReach = cb;
    },
    disarm: () => {
      onReach = null;
    },
  };
  return { reach, onScroll };
}
