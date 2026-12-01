/**
 * A liquid radial menu. Round buttons pour out of the spot that was held, along an arc, joined to it
 * by necks of the same colour that thin and snap as they separate (metaballs), and pour back in when
 * it closes. A press on a button shows its name; the action runs when it is released.
 *
 * The owner's reference was a GIF of an iOS prototype, of which one frame reached us: blue blobs
 * merging into each other around a held item. Used by what a profile shows (ProfilePostMenu.tsx).
 *
 * DRAWING. Everything is a view or an image, which the GPU draws and Reanimated moves on the UI
 * thread. A neck is one small white image (assets/menu/blob-neck.png: full height at both ends,
 * narrowing in the middle), tinted, laid from the centre's middle to the button's, and made thinner
 * as they part until it snaps. Its ends stay inside the two circles, which are drawn over it.
 *
 * The necks were SVG paths first (the two-circle metaball connector). On the Android emulator the
 * opening then spent most frames at 46-150 ms, "slow UI thread" and "slow bitmap uploads" in
 * gfxinfo: react-native-svg redraws its canvas on the CPU and uploads it as a texture on every frame
 * it changes. With no necks at all the same opening ran at 24-28 ms a frame.
 *
 * LAYOUT. Given the held item (`anchor`, as it is shown while the menu is open), the menu pours out of
 * the item's edge that faces the free space, under the finger's x: on the side that has room, the one
 * nearer the finger when both do, and partly over the item only when neither does. The arc stays beyond
 * that edge, so the buttons do not cover the item: near a side of the screen it turns toward the middle
 * only as far as that allows. Without an anchor the arc opens away from the finger: above it when there
 * is room, else below, turned toward the middle of the screen when the finger is near a side. When the
 * menu would not fit inside the safe area it is moved in, and the centre slides there from where it
 * started (the finger, or the item's edge under it) as it opens.
 *
 * NAMES. A button's name is shown above the buttons on screen, where a finger on one of them does not
 * cover it: beyond the arc when the arc opens upward, inside it when it opens downward.
 *
 * HOLD-AND-SLIDE. The menu can be driven by the finger that opened it, which never lifted
 * (src/components/profile/holdGesture.ts): `zones` receives the buttons' centres, and `hovered`, written
 * by that gesture on the UI thread, is the button under the finger, which grows and shows its name. The
 * grow runs on the UI thread; the name is React state, set once per change of button, never per frame.
 * `pick` runs a button the way a tap on it does, for the finger lifted over it.
 */
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { useT } from '../../i18n/store';
import { Text } from './Text';
import { triggerHaptic } from '../../utils/haptics';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';

type FeatherName = React.ComponentProps<typeof Feather>['name'];

export interface BlobMenuItem<Id extends string = string> {
  id: Id;
  icon: FeatherName;
  label: string;
  /** Drawn in red: delete, report, block. */
  destructive?: boolean;
}

export interface BlobMenuHandle {
  /** Pours the menu back in; `cb` runs once it has gone. */
  dismiss: (cb?: () => void) => void;
  /** Runs button `index` the way a tap on it does: for a finger lifted over it (see HOLD-AND-SLIDE). */
  pick: (index: number) => void;
}

export interface BlobMenuProps<Id extends string> {
  /** The held point, in window coordinates. */
  origin: { x: number; y: number };
  /**
   * The held item as it is shown while the menu is open (lifted, or moved into view), in window
   * coordinates. With it the menu pours out of the item's edge (see LAYOUT).
   */
  anchor?: { x: number; y: number; width: number; height: number };
  items: BlobMenuItem<Id>[];
  /**
   * How open the menu is, 0 to 1, for a caller that draws something which must open and close with it
   * (a dim of its own). The menu drives it.
   */
  openProgress?: SharedValue<number>;
  /** False when the caller draws its own dim. A tap off the buttons closes the menu either way. */
  dim?: boolean;
  /** The button under the finger that opened the menu, -1 for none (see HOLD-AND-SLIDE). */
  hovered?: SharedValue<number>;
  /** Receives the buttons' centres as [x, y, x, y, …] while the menu is open, and [] once it closes. */
  zones?: SharedValue<number[]>;
  /** At the press, before the menu closes (to decide what comes after it). */
  onWillSelect?: (id: Id) => void;
  /** Once the menu has gone, right after `onClose`. */
  onSelect: (id: Id) => void;
  /** When the close starts, whatever started it. */
  onClosing?: () => void;
  onClose: () => void;
}

const MAX_ITEMS = 6;
const R_CENTRE = 21;
const R_BUTTON = 25;
/** A button leaves the centre at this share of its size and grows on the way out. */
const GROW_FROM = 0.3;
/** Where the buttons' centres land, from the menu's centre. */
const RADIUS = 98;
/** The arc's span for 0-6 buttons, in degrees: about 62 pt between neighbours. */
const SPAN_DEG = [0, 0, 38, 76, 114, 150, 170];
/** How far the arc turns toward the middle of the screen when the finger is at a side. */
const TILT = (38 * Math.PI) / 180;
const EDGE = 10;
/** A neck snaps when the centres are this many times the two radii apart. */
const NECK_REACH = 1.6;
/** At the snap a neck is this share of the smaller circle's width; it fades over the last part. */
const NECK_THINNEST = 0.4;
const NECK_FADE = 0.14;
/** The neck image's own size (2:1, like the PNG); it is scaled to each neck. */
const NECK_W = 100;
const NECK_H = 50;
const NECK = require('../../../assets/menu/blob-neck.png');
const CAPTION_GAP = 16;
const CAPTION_HALF_W = 70;
const CAPTION_HALF_H = 15;
/** A name shown inside the arc sits halfway between the centre's edge and the buttons' inner edges. */
const CAPTION_INSIDE = (R_CENTRE + RADIUS - R_BUTTON) / 2;
/** Between the held item's edge and the centre's. */
const ITEM_GAP = 8;
/** How far short of the item's edge line the arc's last button stays, as an angle: the buttons clear the item. */
const ARC_CLEAR = (4 * Math.PI) / 180;
/** The button under a sliding finger grows by this much, in press-feedback time (100-150 ms, ease-out). */
const HOVER_SCALE = 1.15;
const HOVER_TIMING = { duration: 120, easing: Easing.bezier(0.23, 1, 0.32, 1) };
const DIM = 'rgba(0,0,0,0.42)';
const CENTRE_SPRING = { damping: 17, stiffness: 320, mass: 0.8 };
const BUTTON_SPRING = { damping: 13, stiffness: 230, mass: 0.9 };
const FIRST_DELAY_MS = 40;
const STAGGER_MS = 26;
const CLOSE_BUTTONS = { duration: 190, easing: Easing.in(Easing.cubic) };
const CLOSE_CENTRE = { duration: 170, easing: Easing.in(Easing.quad) };
const CLOSE_CENTRE_DELAY_MS = 80;

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; width: number; height: number };
interface Plan {
  centre: Pt;
  /** Where the centre comes from as the menu opens: the finger, or the held item's edge under it. */
  start: Pt;
  /** The buttons' centres, from the menu's centre, left to right on screen. */
  offsets: Pt[];
  /** Where the name of a pressed button is shown, from the menu's centre (see NAMES). */
  caption: Pt;
}

/** The position for a centre at `c` so that [c + lo, c + hi] fits in [min, max]; centred when it cannot. */
function fit(c: number, lo: number, hi: number, min: number, max: number): number {
  const a = min - lo;
  const b = max - hi;
  if (a > b) return (a + b) / 2;
  return Math.max(a, Math.min(b, c));
}

function spanFor(n: number): number {
  return ((SPAN_DEG[n] ?? SPAN_DEG[MAX_ITEMS]) * Math.PI) / 180;
}

/** An arc of `n` buttons opening toward `dir`: their places, the name's, and the box all of it needs, from the centre. */
function arc(n: number, span: number, dir: number, up: boolean) {
  const offsets: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0.5 : i / (n - 1);
    const a = up ? dir - span / 2 + span * f : dir + span / 2 - span * f;
    offsets.push({ x: RADIUS * Math.cos(a), y: RADIUS * Math.sin(a) });
  }
  const out = up ? RADIUS + R_BUTTON + CAPTION_GAP + CAPTION_HALF_H : CAPTION_INSIDE;
  const caption = { x: out * Math.cos(dir), y: out * Math.sin(dir) };
  let x0 = Math.min(-R_CENTRE, caption.x - CAPTION_HALF_W);
  let x1 = Math.max(R_CENTRE, caption.x + CAPTION_HALF_W);
  let y0 = Math.min(-R_CENTRE, caption.y - CAPTION_HALF_H);
  let y1 = Math.max(R_CENTRE, caption.y + CAPTION_HALF_H);
  for (const o of offsets) {
    x0 = Math.min(x0, o.x - R_BUTTON);
    x1 = Math.max(x1, o.x + R_BUTTON);
    y0 = Math.min(y0, o.y - R_BUTTON);
    y1 = Math.max(y1, o.y + R_BUTTON);
  }
  return { offsets, caption, x0, x1, y0, y1 };
}

function planMenu(origin: Pt, n: number, W: number, H: number, insetTop: number, insetBottom: number): Plan {
  const span = spanFor(n);
  const side = Math.max(-1, Math.min(1, (W / 2 - origin.x) / (W / 2)));
  const build = (up: boolean) => {
    const dir = up ? -Math.PI / 2 + TILT * side : Math.PI / 2 - TILT * side;
    const a = arc(n, span, dir, up);
    const centre = {
      x: fit(origin.x, a.x0, a.x1, EDGE, W - EDGE),
      y: fit(origin.y, a.y0, a.y1, insetTop + EDGE, H - insetBottom - EDGE),
    };
    return { centre, offsets: a.offsets, caption: a.caption, moved: Math.abs(centre.x - origin.x) + Math.abs(centre.y - origin.y) };
  };
  const up = build(true);
  const down = build(false);
  // Above the finger unless that has to move the menu much further than opening below it.
  const best = up.moved <= down.moved + 40 ? up : down;
  return { centre: best.centre, start: origin, offsets: best.offsets, caption: best.caption };
}

/** Out of the held item's edge (see LAYOUT). `finger` is where it was held. */
function planAround(rect: Rect, finger: Pt, n: number, W: number, H: number, insetTop: number, insetBottom: number): Plan {
  const span = spanFor(n);
  const minY = insetTop + EDGE;
  const maxY = H - insetBottom - EDGE;
  // Under the finger, kept over the item, so the centre comes out of the item's own edge.
  const inset = Math.min(rect.width / 2, R_CENTRE + 6);
  const baseX = Math.max(rect.x + inset, Math.min(rect.x + rect.width - inset, finger.x));
  const side = Math.max(-1, Math.min(1, (W / 2 - baseX) / (W / 2)));
  // Toward the middle near a side, but never so far that the last button comes back past the edge.
  const tilt = Math.min(TILT, Math.max(0, Math.PI / 2 - span / 2 - ARC_CLEAR)) * side;
  const build = (up: boolean) => {
    const edgeY = up ? rect.y : rect.y + rect.height;
    const baseY = up ? edgeY - R_CENTRE - ITEM_GAP : edgeY + R_CENTRE + ITEM_GAP;
    const dir = up ? -Math.PI / 2 + tilt : Math.PI / 2 - tilt;
    const a = arc(n, span, dir, up);
    const centre = { x: fit(baseX, a.x0, a.x1, EDGE, W - EDGE), y: fit(baseY, a.y0, a.y1, minY, maxY) };
    return { centre, start: { x: baseX, y: edgeY }, offsets: a.offsets, caption: a.caption, moved: Math.abs(centre.y - baseY) };
  };
  const up = build(true);
  const down = build(false);
  const upFits = up.moved < 0.5;
  const downFits = down.moved < 0.5;
  // Neither side has room: the one that had to be moved less, which then lies partly over the item.
  let best = up.moved <= down.moved ? up : down;
  if (upFits !== downFits) {
    best = upFits ? up : down;
  } else if (upFits) {
    // Both have room: the one nearer the finger, so the slide onto a button is short.
    const dUp = Math.hypot(up.centre.x - finger.x, up.centre.y - finger.y);
    const dDown = Math.hypot(down.centre.x - finger.x, down.centre.y - finger.y);
    best = dUp <= dDown ? up : down;
  }
  return { centre: best.centre, start: best.start, offsets: best.offsets, caption: best.caption };
}

function clamp01(x: number): number {
  'worklet';
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function BlobMenuInner<Id extends string>(
  {
    origin, anchor, items, openProgress, dim = true, hovered, zones, onWillSelect, onSelect, onClosing, onClose,
  }: BlobMenuProps<Id>,
  ref: React.Ref<BlobMenuHandle>,
) {
  const theme = useTheme();
  const t = useT();
  const { width: W, height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const shown = items.slice(0, MAX_ITEMS);
  const n = shown.length;
  const plan = useMemo(
    () => (anchor
      ? planAround(anchor, origin, n, W, H, insets.top, insets.bottom)
      : planMenu(origin, n, W, H, insets.top, insets.bottom)),
    // The menu is planned once, where it was opened; a rotation while it is open moves it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [origin.x, origin.y, anchor?.x, anchor?.y, anchor?.width, anchor?.height, n, W, H, insets.top, insets.bottom],
  );
  const accent = theme.colors.accent.primary;
  const red = theme.isDark ? '#FF453A' : '#FF3B30';

  const ownOpen = useSharedValue(0);
  const open = openProgress ?? ownOpen;
  // One per button, a fixed number of hooks.
  const s0 = useSharedValue(0);
  const s1 = useSharedValue(0);
  const s2 = useSharedValue(0);
  const s3 = useSharedValue(0);
  const s4 = useSharedValue(0);
  const s5 = useSharedValue(0);
  const progress = useMemo(() => [s0, s1, s2, s3, s4, s5], [s0, s1, s2, s3, s4, s5]);
  // The hovered button's growth, one per button too (see HOLD-AND-SLIDE).
  const g0 = useSharedValue(1);
  const g1 = useSharedValue(1);
  const g2 = useSharedValue(1);
  const g3 = useSharedValue(1);
  const g4 = useSharedValue(1);
  const g5 = useSharedValue(1);
  const grows = useMemo(() => [g0, g1, g2, g3, g4, g5], [g0, g1, g2, g3, g4, g5]);
  const ownHovered = useSharedValue(-1);
  const hover = hovered ?? ownHovered;

  const closing = useRef(false);
  const after = useRef<(() => void) | null>(null);
  const itemsRef = useRef(shown);
  const onSelectRef = useRef(onSelect);
  const onWillSelectRef = useRef(onWillSelect);
  const onCloseRef = useRef(onClose);
  const onClosingRef = useRef(onClosing);
  useEffect(() => {
    itemsRef.current = shown;
    onSelectRef.current = onSelect;
    onWillSelectRef.current = onWillSelect;
    onCloseRef.current = onClose;
    onClosingRef.current = onClosing;
  });
  // The button whose name is shown: pressed, or under the sliding finger.
  const [lit, setLit] = useState<number | null>(null);

  // Where the buttons will be once poured out, for the sliding finger. They are hit-tested where they
  // are going: a finger fast enough to reach one before it has arrived is heading for it anyway.
  useEffect(() => {
    if (!zones) return;
    const flat: number[] = [];
    for (const o of plan.offsets) flat.push(plan.centre.x + o.x, plan.centre.y + o.y);
    zones.set(flat);
    return () => zones.set([]);
  }, [zones, plan]);

  // A change of hovered button: the old one shrinks back and the new one grows, on the UI thread, and
  // its name is set once on the JS thread. Nothing runs while the finger stays on one button.
  const hoverScale = reduceMotion ? 1 : HOVER_SCALE;
  const onHover = useCallback((i: number) => {
    if (closing.current) return;
    setLit(i >= 0 ? i : null);
  }, []);
  useAnimatedReaction(
    () => hover.get(),
    (now, prev) => {
      if (prev === null || now === prev) return;
      if (prev >= 0 && prev < MAX_ITEMS) grows[prev].set(withTiming(1, HOVER_TIMING));
      if (now >= 0 && now < MAX_ITEMS) grows[now].set(withTiming(hoverScale, HOVER_TIMING));
      scheduleOnRN(onHover, now);
    },
    [hoverScale, onHover, grows],
  );

  // A frame after the mount, so the springs do not spend their first frames on the mount itself.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (closing.current) return;
      open.value = withSpring(1, CENTRE_SPRING);
      for (let i = 0; i < n; i++) {
        progress[i].value = withDelay(FIRST_DELAY_MS + i * STAGGER_MS, withSpring(1, BUTTON_SPRING));
      }
    });
    return () => cancelAnimationFrame(raf);
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = useCallback(() => {
    const fn = after.current;
    after.current = null;
    onCloseRef.current();
    fn?.();
  }, []);

  const dismiss = useCallback(
    (cb?: () => void) => {
      if (closing.current) return;
      closing.current = true;
      after.current = cb ?? null;
      // A finger still down chooses nothing from a menu that is going.
      zones?.set([]);
      onClosingRef.current?.();
      setLit(null);
      for (let i = 0; i < MAX_ITEMS; i++) progress[i].value = withTiming(0, CLOSE_BUTTONS);
      // The centre goes once the buttons are mostly back in it, so they pour into it.
      open.value = withDelay(
        CLOSE_CENTRE_DELAY_MS,
        withTiming(0, CLOSE_CENTRE, () => {
          runOnJS(finish)();
        }),
      );
    },
    [open, progress, finish, zones],
  );

  const pick = useCallback(
    (i: number) => {
      if (closing.current) return;
      const item = itemsRef.current[i];
      if (!item) return;
      triggerHaptic('light');
      onWillSelectRef.current?.(item.id);
      dismiss(() => onSelectRef.current(item.id));
    },
    [dismiss],
  );
  useImperativeHandle(ref, () => ({ dismiss, pick }), [dismiss, pick]);
  const pressIn = useCallback((i: number) => {
    if (closing.current) return;
    triggerHaptic('selection');
    setLit(i);
  }, []);
  const pressOut = useCallback(() => setLit(null), []);
  const close = useCallback(() => dismiss(), [dismiss]);

  const dimStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: clamp01(open.value) };
  });

  const caption = lit !== null ? shown[lit] : null;
  const closeLabel = t('common.close');

  return (
    <View style={StyleSheet.absoluteFill}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel={closeLabel}>
        {dim ? <Reanimated.View style={[StyleSheet.absoluteFill, styles.dim, dimStyle]} /> : null}
      </Pressable>
      {/* Under the circles, which cover the necks' ends. */}
      {shown.map((it, i) => (
        <Neck
          key={it.id}
          index={i}
          s={progress[i]}
          open={open}
          origin={plan.start}
          plan={plan}
          color={it.destructive ? red : accent}
        />
      ))}
      {/* Under the centre: on the way back the buttons pour into it. */}
      {shown.map((it, i) => (
        <Button
          key={it.id}
          index={i}
          item={it}
          s={progress[i]}
          grow={grows[i]}
          open={open}
          origin={plan.start}
          plan={plan}
          color={it.destructive ? red : accent}
          onPick={pick}
          onIn={pressIn}
          onOut={pressOut}
        />
      ))}
      <Centre open={open} origin={plan.start} centre={plan.centre} color={accent} label={closeLabel} onPress={close} />
      {caption ? (
        <View
          pointerEvents="none"
          style={[
            styles.captionWrap,
            { left: plan.centre.x + plan.caption.x - CAPTION_HALF_W, top: plan.centre.y + plan.caption.y - CAPTION_HALF_H },
          ]}
        >
          <View style={[styles.caption, { backgroundColor: caption.destructive ? red : accent }]}>
            <Text variant="caption" weight="semibold" color="#FFFFFF" numberOfLines={1} style={styles.captionText}>
              {caption.label}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export const BlobMenu = forwardRef(BlobMenuInner) as <Id extends string>(
  props: BlobMenuProps<Id> & { ref?: React.Ref<BlobMenuHandle> },
) => React.ReactElement;

/** Where the centre is when the menu is `o` open: from where it started (`Plan.start`) to its place. */
function centreAt(origin: Pt, centre: Pt, o: number): Pt {
  'worklet';
  const k = clamp01(o);
  return { x: origin.x + (centre.x - origin.x) * k, y: origin.y + (centre.y - origin.y) * k };
}

const Neck = memo(function Neck({
  index,
  s,
  open,
  origin,
  plan,
  color,
}: {
  index: number;
  s: SharedValue<number>;
  open: SharedValue<number>;
  origin: Pt;
  plan: Plan;
  color: string;
}) {
  const off = plan.offsets[index];
  const centre = plan.centre;
  const style = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    const o = open.value;
    const k = s.value;
    const c = centreAt(origin, centre, o);
    const r1 = R_CENTRE * Math.max(0, o);
    const r2 = R_BUTTON * (GROW_FROM + (1 - GROW_FROM) * clamp01(k));
    const dx = off.x * k;
    const dy = off.y * k;
    const d = Math.sqrt(dx * dx + dy * dy);
    const touch = r1 + r2;
    const reach = touch * NECK_REACH;
    // None while the button is still inside the centre, or once it has come free.
    if (r1 < 0.5 || d <= Math.abs(r1 - r2) + 1 || d >= reach) return { opacity: 0 };
    // As wide as the smaller circle while they overlap, then thinner as they part.
    const apart = d <= touch ? 0 : (d - touch) / (reach - touch);
    const thick = 2 * Math.min(r1, r2) * (1 - (1 - NECK_THINNEST) * apart);
    return {
      opacity: clamp01((reach - d) / (reach * NECK_FADE)),
      transform: [
        // From the centre's middle to the button's: its ends are under the two circles.
        { translateX: c.x + dx / 2 - NECK_W / 2 },
        { translateY: c.y + dy / 2 - NECK_H / 2 },
        { rotate: `${Math.atan2(dy, dx)}rad` },
        { scaleX: d / NECK_W },
        { scaleY: thick / NECK_H },
      ],
    };
  });
  return (
    <Reanimated.Image
      source={NECK}
      resizeMode="stretch"
      fadeDuration={0}
      style={[styles.abs, styles.neck, { tintColor: color }, style]}
    />
  );
});

const Button = memo(function Button({
  index,
  item,
  s,
  grow,
  open,
  origin,
  plan,
  color,
  onPick,
  onIn,
  onOut,
}: {
  index: number;
  item: BlobMenuItem;
  s: SharedValue<number>;
  /** 1, or more while the sliding finger is on this button. */
  grow: SharedValue<number>;
  open: SharedValue<number>;
  origin: Pt;
  plan: Plan;
  color: string;
  onPick: (i: number) => void;
  onIn: (i: number) => void;
  onOut: () => void;
}) {
  const off = plan.offsets[index];
  const centre = plan.centre;
  const place = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) {
      return { opacity: 0, transform: [{ translateX: origin.x - R_BUTTON }, { translateY: origin.y - R_BUTTON }, { scale: 0 }] };
    }
    const k = s.value;
    const c = centreAt(origin, centre, open.value);
    return {
      opacity: k > 0.01 ? 1 : 0,
      transform: [
        { translateX: c.x + off.x * k - R_BUTTON },
        { translateY: c.y + off.y * k - R_BUTTON },
        { scale: (GROW_FROM + (1 - GROW_FROM) * clamp01(k)) * grow.get() },
      ],
    };
  });
  // The icon comes in once the button is out of the centre.
  const iconStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    const v = clamp01((s.value - 0.5) / 0.35);
    return { opacity: v, transform: [{ scale: 0.7 + 0.3 * v }] };
  });
  return (
    <Reanimated.View style={[styles.abs, styles.button, place]}>
      <Pressable
        onPress={() => onPick(index)}
        onPressIn={() => onIn(index)}
        onPressOut={onOut}
        accessibilityRole="button"
        accessibilityLabel={item.label}
        style={({ pressed }) => [styles.buttonFace, { backgroundColor: color }, pressed ? styles.buttonPressed : null]}
      >
        <Reanimated.View style={iconStyle}>
          <Feather name={item.icon} size={21} color="#FFFFFF" />
        </Reanimated.View>
      </Pressable>
    </Reanimated.View>
  );
});

const Centre = memo(function Centre({
  open,
  origin,
  centre,
  color,
  label,
  onPress,
}: {
  open: SharedValue<number>;
  origin: Pt;
  centre: Pt;
  color: string;
  label: string;
  onPress: () => void;
}) {
  const place = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) {
      return { opacity: 0, transform: [{ translateX: origin.x - R_CENTRE }, { translateY: origin.y - R_CENTRE }, { scale: 0 }] };
    }
    const o = open.value;
    const c = centreAt(origin, centre, o);
    return {
      opacity: o > 0.01 ? 1 : 0,
      transform: [{ translateX: c.x - R_CENTRE }, { translateY: c.y - R_CENTRE }, { scale: Math.max(0, o) }],
    };
  });
  const iconStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: clamp01((open.value - 0.6) / 0.4) };
  });
  return (
    <Reanimated.View style={[styles.abs, styles.centre, { backgroundColor: color }, place]}>
      <Pressable onPress={onPress} hitSlop={10} style={styles.fill} accessibilityRole="button" accessibilityLabel={label}>
        <Reanimated.View style={iconStyle}>
          <Feather name="x" size={18} color="#FFFFFF" />
        </Reanimated.View>
      </Pressable>
    </Reanimated.View>
  );
});

const styles = StyleSheet.create({
  abs: { position: 'absolute', left: 0, top: 0 },
  neck: { width: NECK_W, height: NECK_H },
  dim: { backgroundColor: DIM },
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  button: { width: R_BUTTON * 2, height: R_BUTTON * 2 },
  buttonFace: { flex: 1, borderRadius: R_BUTTON, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { transform: [{ scale: 0.9 }] },
  centre: { width: R_CENTRE * 2, height: R_CENTRE * 2, borderRadius: R_CENTRE },
  captionWrap: { position: 'absolute', width: CAPTION_HALF_W * 2, height: CAPTION_HALF_H * 2, alignItems: 'center', justifyContent: 'center' },
  caption: { paddingHorizontal: 12, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', maxWidth: CAPTION_HALF_W * 2 },
  captionText: { fontSize: 13, lineHeight: 17 },
});
