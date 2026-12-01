/**
 * A liquid radial menu. Round buttons pour out of the spot that was held, along an arc, joined to it
 * by necks of the same colour that thin and snap as they separate (metaballs), and pour back in when
 * it closes. A press on a button shows its name above the arc; the action runs when it is released.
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
 * LAYOUT. The arc opens away from the finger: above it when there is room, else below, turned toward
 * the middle of the screen when the finger is near a side. When the menu would not fit inside the safe
 * area it is moved in, and the centre slides there from the finger as it opens.
 */
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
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
}

export interface BlobMenuProps<Id extends string> {
  /** The held point, in window coordinates. */
  origin: { x: number; y: number };
  items: BlobMenuItem<Id>[];
  /** At the press, before the menu closes (to decide what comes after it). */
  onWillSelect?: (id: Id) => void;
  /** Once the menu has gone, right after `onClose`. */
  onSelect: (id: Id) => void;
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
const DIM = 'rgba(0,0,0,0.42)';
const CENTRE_SPRING = { damping: 17, stiffness: 320, mass: 0.8 };
const BUTTON_SPRING = { damping: 13, stiffness: 230, mass: 0.9 };
const FIRST_DELAY_MS = 40;
const STAGGER_MS = 26;
const CLOSE_BUTTONS = { duration: 190, easing: Easing.in(Easing.cubic) };
const CLOSE_CENTRE = { duration: 170, easing: Easing.in(Easing.quad) };
const CLOSE_CENTRE_DELAY_MS = 80;

type Pt = { x: number; y: number };
interface Plan {
  centre: Pt;
  /** The buttons' centres, from the menu's centre, left to right on screen. */
  offsets: Pt[];
  /** Where the name of a pressed button is shown, from the menu's centre: beyond the arc's middle. */
  caption: Pt;
}

/** The position for a centre at `c` so that [c + lo, c + hi] fits in [min, max]; centred when it cannot. */
function fit(c: number, lo: number, hi: number, min: number, max: number): number {
  const a = min - lo;
  const b = max - hi;
  if (a > b) return (a + b) / 2;
  return Math.max(a, Math.min(b, c));
}

function planMenu(origin: Pt, n: number, W: number, H: number, insetTop: number, insetBottom: number): Plan {
  const span = ((SPAN_DEG[n] ?? SPAN_DEG[MAX_ITEMS]) * Math.PI) / 180;
  const side = Math.max(-1, Math.min(1, (W / 2 - origin.x) / (W / 2)));
  const build = (up: boolean) => {
    const dir = up ? -Math.PI / 2 + TILT * side : Math.PI / 2 - TILT * side;
    const offsets: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const f = n === 1 ? 0.5 : i / (n - 1);
      const a = up ? dir - span / 2 + span * f : dir + span / 2 - span * f;
      offsets.push({ x: RADIUS * Math.cos(a), y: RADIUS * Math.sin(a) });
    }
    const out = RADIUS + R_BUTTON + CAPTION_GAP + CAPTION_HALF_H;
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
    const centre = {
      x: fit(origin.x, x0, x1, EDGE, W - EDGE),
      y: fit(origin.y, y0, y1, insetTop + EDGE, H - insetBottom - EDGE),
    };
    return { centre, offsets, caption, moved: Math.abs(centre.x - origin.x) + Math.abs(centre.y - origin.y) };
  };
  const up = build(true);
  const down = build(false);
  // Above the finger unless that has to move the menu much further than opening below it.
  const best = up.moved <= down.moved + 40 ? up : down;
  return { centre: best.centre, offsets: best.offsets, caption: best.caption };
}

function clamp01(x: number): number {
  'worklet';
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function BlobMenuInner<Id extends string>(
  { origin, items, onWillSelect, onSelect, onClose }: BlobMenuProps<Id>,
  ref: React.Ref<BlobMenuHandle>,
) {
  const theme = useTheme();
  const t = useT();
  const { width: W, height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const shown = items.slice(0, MAX_ITEMS);
  const n = shown.length;
  const plan = useMemo(
    () => planMenu(origin, n, W, H, insets.top, insets.bottom),
    // The menu is planned once, where it was opened; a rotation while it is open moves it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [origin.x, origin.y, n, W, H, insets.top, insets.bottom],
  );
  const accent = theme.colors.accent.primary;
  const red = theme.isDark ? '#FF453A' : '#FF3B30';

  const open = useSharedValue(0);
  // One per button, a fixed number of hooks.
  const s0 = useSharedValue(0);
  const s1 = useSharedValue(0);
  const s2 = useSharedValue(0);
  const s3 = useSharedValue(0);
  const s4 = useSharedValue(0);
  const s5 = useSharedValue(0);
  const progress = useMemo(() => [s0, s1, s2, s3, s4, s5], [s0, s1, s2, s3, s4, s5]);

  const closing = useRef(false);
  const after = useRef<(() => void) | null>(null);
  const itemsRef = useRef(shown);
  const onSelectRef = useRef(onSelect);
  const onWillSelectRef = useRef(onWillSelect);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    itemsRef.current = shown;
    onSelectRef.current = onSelect;
    onWillSelectRef.current = onWillSelect;
    onCloseRef.current = onClose;
  });
  const [pressed, setPressed] = useState<number | null>(null);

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
      setPressed(null);
      for (let i = 0; i < MAX_ITEMS; i++) progress[i].value = withTiming(0, CLOSE_BUTTONS);
      // The centre goes once the buttons are mostly back in it, so they pour into it.
      open.value = withDelay(
        CLOSE_CENTRE_DELAY_MS,
        withTiming(0, CLOSE_CENTRE, () => {
          runOnJS(finish)();
        }),
      );
    },
    [open, progress, finish],
  );
  useImperativeHandle(ref, () => ({ dismiss }), [dismiss]);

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
  const pressIn = useCallback((i: number) => {
    if (closing.current) return;
    triggerHaptic('selection');
    setPressed(i);
  }, []);
  const pressOut = useCallback(() => setPressed(null), []);
  const close = useCallback(() => dismiss(), [dismiss]);

  const dimStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: clamp01(open.value) };
  });

  const caption = pressed !== null ? shown[pressed] : null;
  const closeLabel = t('common.close');

  return (
    <View style={StyleSheet.absoluteFill}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel={closeLabel}>
        <Reanimated.View style={[StyleSheet.absoluteFill, styles.dim, dimStyle]} />
      </Pressable>
      {/* Under the circles, which cover the necks' ends. */}
      {shown.map((it, i) => (
        <Neck
          key={it.id}
          index={i}
          s={progress[i]}
          open={open}
          origin={origin}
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
          open={open}
          origin={origin}
          plan={plan}
          color={it.destructive ? red : accent}
          onPick={pick}
          onIn={pressIn}
          onOut={pressOut}
        />
      ))}
      <Centre open={open} origin={origin} centre={plan.centre} color={accent} label={closeLabel} onPress={close} />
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

/** Where the centre is when the menu is `o` open: from the finger to its place. */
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
        { scale: GROW_FROM + (1 - GROW_FROM) * clamp01(k) },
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
