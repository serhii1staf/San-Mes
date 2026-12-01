/**
 * The held item while its menu is open (ProfilePostMenu.tsx), drawn above the menu's dim: a copy of it
 * that lifts a little where the item is, or, when part of the item is under the pinned tabs or the tab
 * bar ("high or low"), moves whole into the band the page is seen in, and goes back as the menu closes.
 *
 * ── THE COPY ─────────────────────────────────────────────────────────────────────────────────────────
 *
 * A post card or a reply card is a snapshot of its own view (react-native-view-shot, as the chat's menu
 * takes one: ActionMenu.tsx, "THE WHOLE ITEM, ALWAYS"), drawn on `plate`, the colour behind the item on
 * the page (a post card has no background of its own, so its snapshot is transparent around the text).
 * A photo of «Медиа» is that same photo again (CachedImage, the cell's width, so the same cached
 * bitmap): the cell is nothing else, and it does not depend on a capture.
 *
 * Until the copy has loaded it is invisible, and the menu shows the live item in its lit cut-out. Once
 * loaded it is drawn exactly over the item, `onShown` runs a frame later, and only then does it lift and
 * move. A copy that is not loaded in time (`timeoutMs`) or cannot be taken is given up (`onFailed`): the
 * item then stays lit where it is, not lifted, and nothing moves.
 *
 * ── THE BAND ─────────────────────────────────────────────────────────────────────────────────────────
 *
 * A copy that moves is clipped to the band, so at its start it shows exactly what was on screen of the
 * item (the rest is under the tabs or the tab bar), comes out from under them as it moves, and goes back
 * under them on the close, ending exactly over what can be seen of the item. The menu keeps the live
 * item hidden meanwhile (`hiddenKey`, profileHoldStore.ts) and shows it again in the commit that removes
 * this copy, so there are never two of it on screen and never a frame with neither.
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Image, PixelRatio, Platform, StyleSheet, View } from 'react-native';
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { CachedImage } from '../ui/CachedImage';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';
import type { HeldLook, HoldRect } from '../../store/profileHoldStore';

type ViewShot = typeof import('react-native-view-shot');
let viewShotMod: ViewShot | null | undefined;
/** Required on first use, not imported: the menu must still open if a binary lacked the module. */
function viewShot(): ViewShot | null {
  if (viewShotMod === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      viewShotMod = require('react-native-view-shot') as ViewShot;
    } catch {
      viewShotMod = null;
    }
  }
  return viewShotMod;
}

// A post card is about 360 x 130-260 pt, 0.4-0.8 M pixels at 3x; this only scales down something larger
// (a tablet), as the chat's menu caps its snapshots.
const MAX_SHOT_PIXELS = 2_000_000;
// A copy that only lifts is worth little once the menu has been open for a while: past this it is
// given up and the item stays lit, unlifted. One that moves the item into view is worth waiting for.
const IN_PLACE_TIMEOUT_MS = 500;
const MOVED_TIMEOUT_MS = 1500;
// Into the band: no overshoot, so it does not swing past its place (the skill's "default settle").
const MOVE_SPRING = { duration: 400, dampingRatio: 1 };
// The lift: the chat's bubble lift (useMessageGestures, `liftStyle`), so both menus lift alike.
const LIFT_SPRING = { damping: 15, stiffness: 260, mass: 0.7 };
// Back, as the menu closes (BlobMenu's close is 250 ms): most of the way early, so it lands before the
// menu has gone.
const RETURN = { duration: 230, easing: Easing.bezier(0.23, 1, 0.32, 1) };

export interface HeldItemHandle {
  /** The menu is closing: back to the item, at its own size. */
  goBack: () => void;
}

interface HeldItemLayerProps {
  look: HeldLook;
  /** The item, where it was held. */
  rect: HoldRect;
  radius: number;
  band: { top: number; bottom: number };
  /** Where the copy's top is while the menu is open: `rect.y` when it stays, else inside the band. */
  top: number;
  /** How much it grows (1: not at all). */
  lift: number;
  reduceMotion: boolean;
  onShown: () => void;
  onFailed: () => void;
}

export const HeldItemLayer = forwardRef<HeldItemHandle, HeldItemLayerProps>(function HeldItemLayer(
  { look, rect, radius, band, top, lift, reduceMotion, onShown, onFailed },
  ref,
) {
  const moves = Math.abs(top - rect.y) > 0.5;
  // Laid out at its place in the band and drawn shifted back to the item until it moves.
  const startShift = rect.y - top;
  const shift = useSharedValue(startShift);
  const scale = useSharedValue(1);
  const [uri, setUri] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // Shown, given up on, or the menu is closing: nothing that arrives later changes anything.
  const settled = useRef(false);
  const shown = useRef(false);
  const closing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onShownRef = useRef(onShown);
  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onShownRef.current = onShown;
    onFailedRef.current = onFailed;
  });

  const fail = useCallback(() => {
    if (settled.current) return;
    settled.current = true;
    if (timer.current) clearTimeout(timer.current);
    onFailedRef.current();
  }, []);

  // Once per menu, on mount: the snapshot, or the wait for the photo.
  useEffect(() => {
    let cancelled = false;
    const release = (u: string) => {
      try {
        viewShot()?.releaseCapture(u);
      } catch {}
    };
    if (look.kind === 'none') {
      fail();
      return;
    }
    timer.current = setTimeout(fail, moves ? MOVED_TIMEOUT_MS : IN_PLACE_TIMEOUT_MS);
    if (look.kind === 'shot') {
      try {
        const captureRef = viewShot()?.captureRef;
        const target = look.capture();
        if (!captureRef || target == null) throw new Error('nothing to capture');
        // Scaled only past the cap. view-shot takes the size in pixels on Android and in points on iOS.
        const density = PixelRatio.get();
        const fit = Math.min(1, Math.sqrt(MAX_SHOT_PIXELS / Math.max(1, rect.width * rect.height * density * density)));
        const unit = Platform.OS === 'android' ? density : 1;
        captureRef(target as number, {
          format: 'png',
          result: 'tmpfile',
          ...(fit < 1
            ? { width: Math.max(1, Math.round(rect.width * fit * unit)), height: Math.max(1, Math.round(rect.height * fit * unit)) }
            : null),
        }).then(
          (u) => {
            if (!cancelled && !settled.current) setUri(u);
            else release(u);
          },
          fail,
        );
      } catch {
        fail();
      }
    }
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
    // Once per menu: the item and the plan are fixed at mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    if (!uri) return;
    try {
      viewShot()?.releaseCapture(uri);
    } catch {}
  }, [uri]);

  // Drawn over the item first; it lifts and moves a frame later, when the menu has hidden the live item
  // (if it moves) and closed the cut-out under it.
  const onLoaded = useCallback(() => {
    if (settled.current || closing.current) return;
    settled.current = true;
    shown.current = true;
    if (timer.current) clearTimeout(timer.current);
    setReady(true);
    requestAnimationFrame(() => {
      if (closing.current) return;
      onShownRef.current();
      if (reduceMotion) {
        shift.set(0);
        return;
      }
      if (moves) shift.set(withSpring(0, MOVE_SPRING));
      if (lift !== 1) scale.set(withSpring(lift, LIFT_SPRING));
    });
  }, [reduceMotion, moves, lift, shift, scale]);

  const goBack = useCallback(() => {
    closing.current = true;
    settled.current = true;
    if (!shown.current) return;
    if (reduceMotion) {
      shift.set(startShift);
      scale.set(1);
      return;
    }
    shift.set(withTiming(startShift, RETURN));
    scale.set(withTiming(1, RETURN));
  }, [reduceMotion, startShift, shift, scale]);
  useImperativeHandle(ref, () => ({ goBack }), [goBack]);

  // First run on the JS thread: where it starts, without a synchronous read of the UI runtime
  // (src/utils/workletGuards.ts).
  const placeStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { transform: [{ translateY: startShift }, { scale: 1 }] };
    return { transform: [{ translateY: shift.get() }, { scale: scale.get() }] };
  });

  const size = { width: rect.width, height: rect.height };
  const copy = (
    <Reanimated.View
      pointerEvents="none"
      style={[styles.copy, { left: rect.x, top: moves ? top - band.top : top }, size, ready ? null : styles.waiting, placeStyle]}
    >
      <View style={[styles.plate, { borderRadius: radius }, look.kind === 'none' ? null : { backgroundColor: look.plate }]}>
        {look.kind === 'image' ? (
          <CachedImage uri={look.uri} style={size} resizeMode="cover" proxyWidth={look.proxyWidth} onLoad={onLoaded} onFailed={fail} />
        ) : uri ? (
          // `stretch`: the pixel size is rounded, so the aspect can differ from the view's by a fraction.
          <Image source={{ uri }} style={size} resizeMethod="none" resizeMode="stretch" fadeDuration={0} onLoad={onLoaded} onError={fail} />
        ) : null}
      </View>
    </Reanimated.View>
  );
  if (look.kind === 'none') return null;
  if (!moves) return copy;
  return (
    <View pointerEvents="none" style={[styles.band, { top: band.top, height: Math.max(0, band.bottom - band.top) }]}>
      {copy}
    </View>
  );
});

const styles = StyleSheet.create({
  copy: { position: 'absolute' },
  // Invisible until loaded, so nothing shows before it covers the item exactly.
  waiting: { opacity: 0 },
  plate: { flex: 1, overflow: 'hidden' },
  band: { position: 'absolute', left: 0, right: 0, overflow: 'hidden' },
});
