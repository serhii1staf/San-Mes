/**
 * The long-press action menu shared by chat messages, comments and profile posts.
 *
 * Telegram's current design, from the mock the owner sent: the held item stays where it is, and a
 * frosted card opens right next to it, under it when there is room, above it when there is not.
 * The card has up to three icon-over-label actions in a row at the top, a hairline, and a plain list
 * of icon + label rows under it.
 *
 * The held item is never rebuilt. The previous menus rebuilt the message as a preview card and slid
 * a sheet up from the bottom. Rebuilding the content was most of the cost of opening them (link
 * previews, image grids, formatted text), and the copy never looked exactly like the original. An
 * item that cannot be seen whole where it is gets a snapshot of its own view instead, an image (see
 * "THE WHOLE ITEM, ALWAYS").
 *
 * Surfaces: glass with glass enabled (ours, or Apple's on older binaries), the theme's elevated
 * surface elsewhere. The card appears and disappears in place, scaling a little about its centre
 * and fading (see `cardStyle`). Apple's glass cannot take an alpha (expo/expo#41024), so with it the
 * card scales about its centre without fading.
 *
 * With `spotlightRadius`, the backdrop dims everything except a rounded cut-out around the held
 * item, so it is clear what the menu acts on.
 *
 * Optional press-drag-release: `zones` receives each action's window rect once the card has
 * settled, and `hovered` (written by the caller's gesture) highlights the action under the finger.
 */
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Keyboard,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { KeyboardController } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Reanimated, {
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useTheme } from '../../theme';
import { Text } from './Text';
import { GlassBg, useLiquidGlassActive } from './LiquidGlass';
import { useGlassSurfacesActive } from './SanGlassSurface';
import { ModalStatusBar } from './ModalStatusBar';
import { triggerHaptic } from '../../utils/haptics';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';

export type ActionMenuIcon =
  | { set: 'feather'; name: React.ComponentProps<typeof Feather>['name'] }
  | { set: 'mci'; name: React.ComponentProps<typeof MaterialCommunityIcons>['name'] };

export interface ActionMenuItem<Id extends string = string> {
  id: Id;
  icon: ActionMenuIcon;
  label: string;
  destructive?: boolean;
}

/** Window-space rect of one action, for a press-drag-release gesture to hit-test. */
export type ActionMenuZone = { id: string; top: number; bottom: number; left?: number; right?: number };

export interface ActionMenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ActionMenuHandle {
  /** Animate out, then call `onClose`, then `cb`. */
  dismiss: (cb?: () => void) => void;
}

interface ActionMenuProps<Id extends string> {
  /** Window rect of the held item. `null` centres the card. */
  anchor: ActionMenuAnchor | null;
  /**
   * Where the card goes across: lined up with the held item's left or right edge, or `'end'`, the
   * right side of the screen whatever the item (the chat: always under the thumb, see MessageContextMenu).
   */
  align?: 'left' | 'right' | 'end';
  /** Small caption at the top of the card (used by the report-reason step). */
  title?: string;
  /** Up to three actions shown as icon-over-label cells. */
  top?: ActionMenuItem<Id>[];
  items: ActionMenuItem<Id>[];
  /** Runs after the card has animated out (and after `onClose`). */
  onSelect: (id: Id) => void;
  /** Runs at the press itself, before the close animation. */
  onWillSelect?: (id: Id) => void;
  /** Runs when the close animation starts, whatever started it. */
  onClosing?: () => void;
  onClose: () => void;
  zones?: SharedValue<ActionMenuZone[]>;
  hovered?: SharedValue<string>;
  /**
   * Corner radius of the held item. When set (with an anchor), the backdrop dims everything except
   * a rounded cut-out around the item, so the item stays lit and the menu reads as acting on it.
   */
  spotlightRadius?: number;
  /**
   * Window-space band the held item can actually be seen in: below the screen's header, above its
   * composer or tab bar. The cut-out is clipped to it.
   *
   * Reported: holding a message that had scrolled partly under the header (or the input bar) lit up
   * the header's buttons through the hole, because the hole was cut at the item's full rect and the
   * header sits over that part of it. Clipped to the band, the chrome stays dimmed and the hole only
   * covers the part of the item that is on screen; a clipped edge is square, since it is not the
   * item's own edge. Omitted, the whole window counts.
   */
  spotlightBounds?: { top: number; bottom: number };
  /**
   * How much the caller scales the held item while the menu is open (the chat lifts a bubble to
   * 1.04). The cut-out grows by the same amount, so the lifted item's edges are not under the dim.
   */
  spotlightLift?: number;
  /**
   * The held item's view (a ref's current value, or a native tag). With it, an item that cannot be
   * seen whole where it is gets a SNAPSHOT instead (see "THE WHOLE ITEM, ALWAYS" below).
   */
  captureHeld?: () => unknown;
  /**
   * Progress of that snapshot: `planned` on mount when one will be taken (do not lift the item; the
   * keyboard may stay up until it is shown), `shown` once it covers the item (hide the item, dismiss
   * the keyboard), `failed` when it could not be taken (back to the lit cut-out), `gone` when the
   * close starts (show the item again). `still` on mount instead of `planned` for an item too tall
   * to snapshot (see "AN ITEM TALLER THAN THE WINDOW IS NOT SNAPSHOTTED"): it stays lit where it
   * is, not lifted.
   */
  onHeldPreview?: (state: 'planned' | 'shown' | 'failed' | 'gone' | 'still') => void;
  /**
   * For an item too tall to be shown whole (see "AN ITEM TALLER THAN THE WINDOW IS NOT SNAPSHOTTED"):
   * a light copy of it, drawn by the caller for the height it is given, which rises just above the
   * card while everything else dims. Without it such an item stays lit where it is. The copy takes
   * touches (it scrolls, so the whole item can be read); `close` is for a tap on it, which closes
   * the menu like a tap anywhere else off the card.
   */
  longPreview?: (maxHeight: number, close: () => void) => React.ReactNode;
  /**
   * How much of the bottom of the window is not the menu's, for a menu drawn inside a screen with
   * something under that screen: the minimized-session bar (BrowserBottomBand), which shortens every
   * screen above it and is drawn over the bottom of the window. Without this the card could be
   * placed partly under that bar. A menu drawn over the whole window (in a Modal) leaves it out.
   */
  bottomReserve?: number;
  /**
   * iOS: blur what is behind the menu, not only dim it (see "THE BACKDROP IS FROSTED ON IOS"). Needs
   * `captureHeld`, so that the held item can be shown above the blur; ignored on Android.
   */
  blurBackdrop?: boolean;
}

// ── THE WHOLE ITEM, ALWAYS ───────────────────────────────────────────────────────────────────────
//
// Asked for, as "very important": whatever is held must be captured whole and correctly, even when
// part of it is not on screen. The lit cut-out only lights what is visible where the item is, so a
// message taller than the space between the header and the composer showed a slice of itself with
// the card pinned over it, and one half under the header showed half. And when the keyboard was up,
// dismissing it moved the list while the cut-out stayed, so the hole and the bubble parted ways.
//
// So when the item is not wholly visible, does not leave room for the card beside it, or the
// keyboard is up, the menu takes a snapshot of the item's own view (react-native-view-shot: the
// whole view, the parts off screen included, at up to `MAX_SHOT_PIXELS`) and shows that: from
// exactly where the item was, it moves to the top of the free space, the card goes under it, and a
// snapshot taller than the space scrolls, starting at the part that was on screen. The live item is
// hidden meanwhile and comes back as the menu closes. Everything else keeps the cut-out, which costs
// nothing to show.
type ViewShot = typeof import('react-native-view-shot');
let viewShotMod: ViewShot | null | undefined;
/** Required on first use, not imported: the menu must not fail to load if a binary lacked it. */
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
/**
 * ── THE FIRST MENU OF A LAUNCH PAID FOR ITS OWN SETUP (Nov 2026) ─────────────────────────────────
 *
 * Reported: right after launch the first hold animates "fast, as if broken", the second is smooth.
 * Part of it was the bubble's first lift (useMessageGestures, "THE FIRST LIFT OF A CELL SNAPPED").
 * The rest was work only the first open does, in the frames the open animates: this module and the
 * menu's own (the app uses inline requires, so they are evaluated on first use), view-shot, and the
 * MaterialCommunityIcons font for the Pin row, which `@expo/vector-icons` loads on the first icon
 * that needs it and renders blank until then (the icon then pops in with an extra commit). The chat
 * calls this once it has settled, in idle time, so a hold finds all of it ready.
 */
let warmed = false;
export function warmActionMenu(): void {
  if (warmed) return;
  warmed = true;
  try {
    viewShot();
  } catch {}
  try {
    void MaterialCommunityIcons.loadFont?.().catch(() => {});
  } catch {}
}

/**
 * The keyboard's height now, 0 when it is down. React Native's `Keyboard.metrics()` alone is not
 * enough: on Android, in the chat's adjust-nothing window, it reported the keyboard visible with a
 * height of 0 (emulator, Nov 2026) while keyboard-controller, which the app runs at its root, had the
 * real 222 pt. So the menu never saw the keyboard there, took no snapshot, and could put the card
 * under it. The larger of the two.
 */
function keyboardHeightNow(): number {
  let h = Keyboard.isVisible() ? Keyboard.metrics()?.height ?? 0 : 0;
  try {
    if (KeyboardController.isVisible()) h = Math.max(h, KeyboardController.state()?.height ?? 0);
  } catch {}
  return h;
}
const MAX_SHOT_PIXELS = 4_000_000;
// Longest side of the snapshot, in pixels: what every GPU can hold as one texture. Android before 9
// draws nothing for a bitmap past its texture limit (4096 on many of those devices); later ones tile.
const MAX_SHOT_SIDE = Platform.OS === 'android' && (Platform.Version as number) < 28 ? 4096 : 8192;
/**
 * How long the card waits for the snapshot, from the moment the snapshot starts, before it opens
 * without it (keyboard down; see the open effect).
 */
const CARD_WAIT_MS = 300;
// A snapshot that has not arrived and loaded by then is given up on, and the menu keeps the cut-out.
// Generous on purpose: the cut-out shows the item meanwhile, and a long message is slow to snapshot.
// Measured on the emulator for a 4,790 pt message (4 M px): 500 ms to draw and encode, 750 ms with
// the menu opening, about 1 s until the image is decoded and shown.
const SHOT_TIMEOUT_MS = 4000;
// For a snapshot taken only for the blur (`inPlace`): a bubble of at most `SHOT_DELAY_PIXELS`, which
// should be shown well within this; past it the item lifts in its cut-out without the blur.
const INPLACE_SHOT_TIMEOUT_MS = 400;
// iOS draws the snapshot on the main thread, which also runs the open animations, so a big one
// starts once the dim has faded in rather than stall it, and the card waits for it (see "THE CARD'S
// WAIT STARTS WHEN THE SNAPSHOT DOES"). A small one (most bubbles) is cheap enough to take at once,
// and so is any one with the keyboard up: the card and the keyboard both wait for it then (see the
// open effect), so a delay would only add to the wait. Android draws it on a worker thread
// (view-shot 4.0.3 runs the capture on an executor).
const SHOT_DELAY_MS = Platform.OS === 'ios' ? 320 : 0;
const SHOT_DELAY_PIXELS = 1_000_000;

/**
 * How the snapshot of `plan`'s item is taken: its scale (1 = full size) and the wait before it starts.
 * One taken only for the blur (`inPlace`) is never delayed: the card has not waited for it, and the
 * item is not lifted until it is shown. So it is capped at `SHOT_DELAY_PIXELS` instead, the size iOS
 * draws at once anyway; a photo bubble then comes out at about 2.5x instead of 3x, under a 1.04 lift.
 */
function shotGeometry(plan: PreviewPlan): { fit: number; delayMs: number } {
  const density = PixelRatio.get();
  const fullPixels = plan.width * plan.fullHeight * density * density;
  const fit = Math.min(
    1,
    Math.sqrt((plan.inPlace ? SHOT_DELAY_PIXELS : MAX_SHOT_PIXELS) / fullPixels),
    MAX_SHOT_SIDE / (plan.fullHeight * density),
    MAX_SHOT_SIDE / (plan.width * density),
  );
  const delayMs = !plan.keyboardUp && !plan.inPlace && fullPixels * fit * fit > SHOT_DELAY_PIXELS ? SHOT_DELAY_MS : 0;
  return { fit, delayMs };
}

type PreviewPlan = {
  left: number;
  width: number;
  /** The item's full height, and the height of the window it is shown in (smaller: it scrolls). */
  fullHeight: number;
  height: number;
  /**
   * The window's height as it first covers the item, and as it goes back on the close: what of the
   * item was on screen below the window's top edge. See "THE WINDOW GROWS OUT OF WHAT WAS ON SCREEN".
   */
  startHeight: number;
  top: number;
  /** Where the window's content starts, and the shift at which the snapshot covers the item. */
  scroll: number;
  startShift: number;
  menuTop: number;
  /** The keyboard was up: dismissing it moves the item, so the snapshot does not return to it. */
  keyboardUp: boolean;
  /**
   * Taken only so the item can sit above the blur (see "THE BACKDROP IS FROSTED ON IOS"): the item
   * is seen whole where it is, so the snapshot stays there, the card goes where it would for the
   * cut-out (`menuTop` is not used) and opens at once.
   */
  inPlace: boolean;
};

export const MENU_WIDTH = 254;
const TOP_ROW_H = 72;
const ROW_H = 46;
const LIST_PAD = 6;
const SEPARATOR_H = 1;
const TITLE_H = 34;
const GAP = 10;
const RADIUS = 24;
const IOS_RED = '#FF3B30';

const OPEN_SPRING = { damping: 19, stiffness: 300, mass: 0.75 };
// The snapshot moving from where the item was into its place: settles without overshoot. And back,
// as the menu closes: most of the way early, so it fades out over the item rather than beside it.
const PREVIEW_SPRING = { damping: 24, stiffness: 260, mass: 0.8 };
const PREVIEW_RETURN = { duration: 230, easing: Easing.out(Easing.cubic) };
// Unless the keyboard was dismissed, which moved the item: the snapshot has nothing to go back to,
// and faded with the card it stayed whole for the first 100 ms beside the item it copies, which
// showed both (emulator). So it fades at once instead.
const PREVIEW_FADE = { duration: 140, easing: Easing.out(Easing.quad) };
// ── THE CARD AND THE MESSAGE LEAVE TOGETHER (Nov 2026) ──────────────────────
//
// Reported: closing the menu of a held long message, "first the menu at the bottom disappears, and
// only then the message". The card had its own quick fades (labels 90 ms, surface 170 ms, both fast
// at first), while the dim, the long message's copy and the snapshot faded on a 230 ms ease-in that
// is still at 94 % at 90 ms: the card was gone while the message had hardly started.
//
// Now everything goes on one curve, fast at first: the dim, the copy and the snapshot on
// `CLOSE_TIMING`, the card's surface on the same, its labels a little ahead so they are never left
// crisp over a snapshot going back under the card (see "THE LABELS LEFT AFTER THE CARD HAD GONE").
const CLOSE_TIMING = { duration: 210, easing: Easing.out(Easing.quad) };
const CONTENT_OUT = { duration: 150, easing: Easing.out(Easing.quad) };
const SURFACE_OUT = CLOSE_TIMING;
// The held bubble's lift in the chat (`liftStyle` in useMessageGestures), so a snapshot lifts the
// same way the live bubble does in its cut-out.
const LIFT_SPRING = { damping: 15, stiffness: 260, mass: 0.7 };
// How much a long item's copy grows as it comes in: a little less than a bubble's 1.04, since the
// copy can be as wide as the screen allows.
const COPY_LIFT = 1.02;
// Gap between the held item and the edge of its cut-out in the dim.
const SPOT_PAD = 6;

// ── THE BACKDROP IS FROSTED ON IOS (Nov 2026) ──────────────────────────────────────────────────
//
// Asked: behind a held message, wherever it is, the blur of the banner position editor, instead of a
// dim the chat shows through. On iOS a blur view (UIVisualEffectView, through expo-blur) now goes
// under the dim, as in the chat list's peek menu (ChatPeekMenu). Its intensity is animated, not its
// alpha (an effect view under an alpha below 1 renders broken): in as the held item is shown above
// it, out with `c` on the close. The dim lightens to `FROST_DIM_*` while the blur comes in.
//
// The blur covers everything under it, so what is held has to be drawn above it: a long item's copy
// already is, and anything else as its snapshot. An item seen whole where it is had no snapshot (the
// cut-out showed the live item); with the blur it gets one where it is (`inPlace`). The card still
// opens at once, the item lifts once its snapshot is shown, and the blur comes in from then. If the
// snapshot fails, the menu keeps the lit cut-out and no blur.
//
// Not on Android: a live blur there (expo-blur's experimental method redraws and blurs the screen
// on every frame) made 37 % of an open's frames janky on the emulator.
const AnimatedBlur = Reanimated.createAnimatedComponent(ExpoBlurView);
const FROST_INTENSITY = 60;
const FROST_IN = { duration: 260, easing: Easing.out(Easing.quad) };
// The dim over the blur. ChatPeekMenu has 0.28 / 0.12 over its own; a touch more here, where the
// dim alone is 0.5 / 0.26, so the change from one to the other does not read as a flash.
const FROST_DIM_DARK = 0.3;
const FROST_DIM_LIGHT = 0.14;
const DIM_DARK = 0.5;
const DIM_LIGHT = 0.26;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function MenuIcon({ icon, color, size }: { icon: ActionMenuIcon; color: string; size: number }) {
  return icon.set === 'feather'
    ? <Feather name={icon.name} size={size} color={color} />
    : <MaterialCommunityIcons name={icon.name} size={size + 2} color={color} />;
}

// ── THE HIGHLIGHT STAYS INSIDE THE CARD, ROUNDED, AND FADES (Nov 2026) ───────────────────────────
//
// Reported with glass on: the press effect on "Ответить", "Закрепить", "Переслать", "Перевести"
// went outside the card, and it should be rounder. A row lit its whole rect, the card's full width
// with square corners, and with glass the card does not clip (`styles.unclipped`). The last row
// ends `LIST_PAD` (6 pt) above the card's bottom edge, where that edge has already curved 8.1 pt in
// from the side, so at each bottom corner a sliver up to 8 pt wide and 18 pt tall was drawn past the
// glass (the row's corner point 6 pt outside the curve). On the flat surface the clip cut those
// corners off instead, which left a rectangle with two corners bitten round. The top cells were
// rounded, but they reach the bottom of their row, which in a menu of cells alone (a read-only
// comment, an entry without text in the San AI or music chat) is the card's bottom edge: flush with
// it, and 0.25 pt past its curve at the corners.
//
// Now each action's highlight is a view of its own behind the icon and label, `LIGHT_INSET` from the
// card's edges and rounded by `LIGHT_RADIUS`. The list and the top row are padded by 6 pt as well,
// so where a highlight meets a corner of the card its arc has the card's centre: concentric, 6 pt
// inside the outline all the way round. Checked numerically for every menu the app opens (cells
// alone, cells and rows, a title and rows; the first and the last of each): no highlight comes
// closer to the card's edge than 6.0 pt, or 5.7 pt if the outline is drawn with Apple's continuous
// corners rather than circular ones. The rows and cells keep their size, so the card's height does
// not change, and neither do the zones the slide hit-tests: they are measured from the rows and
// cells themselves (`registerRef`), and a row still spans the card's width.
//
// The highlight also fades instead of switching in one frame, on the UI thread: in over 100 ms
// (`LIGHT_IN`), out over 150 ms (`LIGHT_OUT`), both on a strong ease-out, for the slide (`hovered`)
// and for a tap alike, so on a slide the row left fades out while the next one fades in. Only its opacity animates, over a fixed colour, so there is
// no "off" colour to get wrong. That is where it went wrong while the highlight was a colour:
// Reanimated 4.1 converts 'transparent' to `undefined` (`names.transparent` in its Colors.ts), and a
// row that had been lit stayed lit (on Android, three rows at once after one slide across the card).
// The off colour was then an alpha-0 white, `rgba(255,255,255,0)`, and not alpha-0 black, which is 0
// and which RN on Android reads as no colour at all (`UndefinedColor`). A fade moved back onto the
// colour needs the same.
//
// Reduce Motion keeps the fade (`ReduceMotion.Never`): it changes how much of the highlight shows,
// not where anything is, and reduced it would switch in one frame again.
const LIGHT_INSET = 6;
const LIGHT_RADIUS = RADIUS - LIGHT_INSET;
const LIGHT_EASE = Easing.bezier(0.23, 1, 0.32, 1);
const LIGHT_IN = { duration: 100, easing: LIGHT_EASE, reduceMotion: ReduceMotion.Never };
const LIGHT_OUT = { duration: 150, easing: LIGHT_EASE, reduceMotion: ReduceMotion.Never };

/**
 * One action's highlight: its opacity, lit while the slide is over the action (`hovered`) or while
 * it is pressed, and the press handlers that drive it. See "THE HIGHLIGHT STAYS INSIDE THE CARD".
 */
function useActionLight(id: string, hovered: SharedValue<string> | undefined) {
  const hover = useSharedValue(0);
  const press = useSharedValue(0);
  // Every action sees `hovered` change; only the one the slide entered or left starts a fade.
  useAnimatedReaction(
    () => hovered !== undefined && hovered.get() === id,
    (on, was) => {
      if (on === (was ?? false)) return;
      hover.set(withTiming(on ? 1 : 0, on ? LIGHT_IN : LIGHT_OUT));
    },
  );
  // First run on the JS thread: the resting opacity, without a synchronous read of the UI runtime
  // (see `UI_RUNTIME_MAPPERS`). Nothing is lit while the card mounts.
  const style = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: Math.max(hover.get(), press.get()) };
  });
  const onPressIn = useCallback(() => press.set(withTiming(1, LIGHT_IN)), [press]);
  const onPressOut = useCallback(() => press.set(withTiming(0, LIGHT_OUT)), [press]);
  return { style, onPressIn, onPressOut };
}

const TopCell = memo(function TopCell<Id extends string>({
  item, color, hoverBg, hovered, onPress, registerRef, index,
}: {
  item: ActionMenuItem<Id>;
  color: string;
  hoverBg: string;
  hovered?: SharedValue<string>;
  onPress: (id: Id) => void;
  registerRef: (index: number, node: View | null) => void;
  index: number;
}) {
  const light = useActionLight(item.id, hovered);
  return (
    <Pressable
      ref={(n) => registerRef(index, n)}
      onPress={() => onPress(item.id)}
      onPressIn={light.onPressIn}
      onPressOut={light.onPressOut}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      style={styles.topCell}
    >
      <Reanimated.View pointerEvents="none" style={[styles.topLight, { backgroundColor: hoverBg }, light.style]} />
      <MenuIcon icon={item.icon} color={color} size={21} />
      <Text variant="caption" weight="medium" color={color} numberOfLines={1} style={styles.topLabel}>
        {item.label}
      </Text>
    </Pressable>
  );
}) as <Id extends string>(p: {
  item: ActionMenuItem<Id>;
  color: string;
  hoverBg: string;
  hovered?: SharedValue<string>;
  onPress: (id: Id) => void;
  registerRef: (index: number, node: View | null) => void;
  index: number;
}) => React.ReactElement;

const ListRow = memo(function ListRow<Id extends string>({
  item, color, hoverBg, hovered, onPress, registerRef, index,
}: {
  item: ActionMenuItem<Id>;
  color: string;
  hoverBg: string;
  hovered?: SharedValue<string>;
  onPress: (id: Id) => void;
  registerRef: (index: number, node: View | null) => void;
  index: number;
}) {
  const light = useActionLight(item.id, hovered);
  return (
    <Pressable
      ref={(n) => registerRef(index, n)}
      onPress={() => onPress(item.id)}
      onPressIn={light.onPressIn}
      onPressOut={light.onPressOut}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      style={styles.row}
    >
      <Reanimated.View pointerEvents="none" style={[styles.rowLight, { backgroundColor: hoverBg }, light.style]} />
      <View style={styles.rowIcon}>
        <MenuIcon icon={item.icon} color={color} size={20} />
      </View>
      <Text variant="body" color={color} numberOfLines={1} style={styles.rowLabel}>
        {item.label}
      </Text>
    </Pressable>
  );
}) as <Id extends string>(p: {
  item: ActionMenuItem<Id>;
  color: string;
  hoverBg: string;
  hovered?: SharedValue<string>;
  onPress: (id: Id) => void;
  registerRef: (index: number, node: View | null) => void;
  index: number;
}) => React.ReactElement;

const NO_ITEMS: never[] = [];

/** The lit cut-out: a rect, its top corners rounded by `rt` and its bottom ones by `rb` (0: square). */
type SpotHole = { x: number; w: number; y0: number; y1: number; rt: number; rb: number };

// The dim with the cut-out in it, as plain views: four bands around the cut-out, and at each
// rounded edge a strip that shows the dim outside the corner arcs (see `CornerStrip`).
//
// It was one SVG path (screen rect + hole, even-odd). On Android react-native-svg rasterises that in
// software into a bitmap the size of the screen and uploads it as a texture: traced on the emulator,
// the frame the menu opened in spent 71 ms drawing views and 66 ms uploading that 1080x1920 texture,
// and the same again when a snapshot replaced the cut-out. Views are drawn by the GPU as they are.
const SpotlightDim = memo(function SpotlightDim({ hole, color, W, H }: { hole: SpotHole; color: string; W: number; H: number }) {
  const { x, w, y0, y1, rt, rb } = hole;
  const bg = { backgroundColor: color };
  return (
    <>
      <View style={[styles.dimBand, bg, { left: -50, top: -50, width: W + 100, height: Math.max(0, y0 + 50) }]} />
      <View style={[styles.dimBand, bg, { left: -50, top: y1, width: W + 100, height: Math.max(0, H + 400 - y1) }]} />
      <View style={[styles.dimBand, bg, { left: -50, top: y0, width: Math.max(0, x + 50), height: y1 - y0 }]} />
      <View style={[styles.dimBand, bg, { left: x + w, top: y0, width: Math.max(0, W + 50 - x - w), height: y1 - y0 }]} />
      {rt > 0 ? <CornerStrip left={x} top={y0} width={w} radius={rt} edge="top" color={color} /> : null}
      {rb > 0 ? <CornerStrip left={x} top={y1 - rb} width={w} radius={rb} edge="bottom" color={color} /> : null}
    </>
  );
});

// A strip as tall as the radius along the top or bottom edge of the cut-out. Inside it, a frame: a
// view with a border thicker than the radius and a corner radius of radius + border, so the inner
// edge of its border is the cut-out's own rounded edge. The strip clips the frame, and what is left
// is the dim outside the two corner arcs. One radius on all four corners of the frame: iOS draws a
// uniform border with Core Animation (for a view that clips), and anything else as a bitmap.
function CornerStrip({ left, top, width, radius, edge, color }: {
  left: number; top: number; width: number; radius: number; edge: 'top' | 'bottom'; color: string;
}) {
  const b = Math.ceil(radius) + 2;
  return (
    <View style={[styles.cornerStrip, { left, top, width, height: radius }]}>
      <View
        style={[
          styles.cornerFrame,
          {
            left: -b,
            top: edge === 'top' ? -b : -radius - b,
            width: width + b * 2,
            height: radius * 2 + b * 2,
            borderWidth: b,
            borderRadius: radius + b,
            borderColor: color,
          },
        ]}
      />
    </View>
  );
}

function ActionMenuInner<Id extends string>(
  {
    anchor, align = 'left', title, top, items, onSelect, onWillSelect, onClosing, onClose, zones, hovered,
    spotlightRadius, spotlightBounds, spotlightLift = 1, captureHeld, onHeldPreview, longPreview,
    bottomReserve = 0, blurBackdrop = false,
  }: ActionMenuProps<Id>,
  ref: React.ForwardedRef<ActionMenuHandle>,
) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: W, height: H } = useWindowDimensions();
  const glassActive = useLiquidGlassActive();
  // Our own glass (modules/san-glass) rather than Apple's: it can fade. See `cardStyle`.
  const ourGlass = useGlassSurfacesActive();
  const p = useSharedValue(0);
  const cp = useSharedValue(0);
  const c = useSharedValue(0);
  // The blur coming in (see "THE BACKDROP IS FROSTED ON IOS"); it goes out with `c`.
  const bp = useSharedValue(0);
  // The card leaving: its icons and labels, then its surface (see `contentStyle`).
  const contentOut = useSharedValue(0);
  // A long item's copy: 0 at the item, 1 in place above the card (see `copyStyle`).
  const copyP = useSharedValue(0);
  const surfaceOut = useSharedValue(0);
  const closing = useRef(false);
  const after = useRef<(() => void) | null>(null);
  const onClosingRef = useRef(onClosing);
  useEffect(() => {
    onClosingRef.current = onClosing;
  }, [onClosing]);

  // ── Geometry ──────────────────────────────────────────────────────────────
  // Memoized so a parent re-render (the chat re-renders on typing, new messages) does not rebuild
  // the zone measurement and restart its timer before it has fired.
  const topList = top ?? NO_ITEMS;
  const topCells = useMemo(() => topList.slice(0, 3), [topList]);
  const menuW = Math.min(MENU_WIDTH, W - 24);
  const menuH =
    (title ? TITLE_H : 0) +
    (topCells.length > 0 ? TOP_ROW_H : 0) +
    (topCells.length > 0 && items.length > 0 ? SEPARATOR_H : 0) +
    (items.length > 0 ? items.length * ROW_H + LIST_PAD * 2 : 0);
  const keyboardH = keyboardHeightNow();
  const minTop = insets.top + 8;
  // What the card must stay above: the safe area (and the keyboard), or the bar under the screen this
  // menu is drawn in (`bottomReserve`), whichever reaches higher. The keyboard covers that bar first.
  const bottomEdge = Math.max(insets.bottom, 10);
  const maxBottom = H - Math.max(bottomEdge + keyboardH, bottomReserve) - 8;
  // The band the held item can be seen in (see `spotlightBounds`).
  const bandTop = spotlightBounds?.top ?? minTop;
  const bandBottom = spotlightBounds?.bottom ?? maxBottom;
  // The keyboard is dismissed once a snapshot is up, so the free space is then the whole screen.
  const freeBottom = H - Math.max(bottomEdge, bottomReserve) - 8;
  // The most of an item a snapshot window can show above the card.
  const windowRoom = Math.max(80, freeBottom - minTop - GAP - menuH);

  // ── AN ITEM TALLER THAN THE WINDOW IS NOT SNAPSHOTTED (Nov 2026) ─────────────────────────────
  //
  // Reported, holding long messages: the card came first, over the message, then the message shrank
  // into its place above the card, and all of it took too long («какой-то другой вариант для очень
  // длинных сообщений, вместе с фотографиями»). The snapshot is the whole item, up to 4 M pixels.
  // Past `SHOT_DELAY_PIXELS` iOS waits `SHOT_DELAY_MS` before it starts, then draws it on the main
  // thread; a 4,790 pt message took about a second to be shown on the emulator (see
  // `SHOT_TIMEOUT_MS`). The card stops waiting after `CARD_WAIT_MS`, and the window then shows only
  // its own height of the item. So for an item taller than the window the snapshot cost the most
  // and could never show the item whole, which is what it exists for.
  //
  // Such an item now stays where it is: what of it is on screen stays lit in the cut-out, it does
  // not lift (scaled about its middle, the part on screen would slide), and the card goes beside
  // that part, or over its lower end when there is no room, with that end dimmed under the card
  // (see `spotHole`). The menu opens at once, the way it does for a short message. Not with the
  // keyboard up: dismissing it moves the item out from under its cut-out, which is what the
  // snapshot exists for (see "THE WHOLE ITEM, ALWAYS").
  const [longItem] = useState(
    () => !!anchor && keyboardH === 0 && anchor.height * spotlightLift > windowRoom,
  );
  // How much the item is scaled while the menu is open (a long one is not).
  const lift = longItem ? 1 : spotlightLift;
  // ── A LONG ITEM IS SHOWN AS A LIGHT COPY ABOVE THE CARD (Nov 2026) ────────────────────────────
  //
  // Reported: long messages "не выделяются так, как маленькие… оно просто затемняется и всё". Lit in
  // place, a message that fills the screen between the header and the composer leaves almost nothing
  // to dim, and it does not lift, so holding it looked like the screen merely darkening. With
  // `longPreview` the card sits at the bottom and the caller's copy of the item (its first lines,
  // drawn for the height left) rises right above it while everything else dims, the way a short
  // message is lifted beside its card. Nothing is snapshotted, and the copy is clipped to what fits,
  // so the cost is that of a few lines of text however long the item is.
  const [longCopy] = useState(() => longItem && !!longPreview && !!anchor);
  // See "THE BACKDROP IS FROSTED ON IOS". Without a way to show the held item above the blur, none.
  const [frostWanted] = useState(() => blurBackdrop && Platform.OS === 'ios' && (!anchor || !!captureHeld));

  // Decided once, on mount, from the item's rect: the parent hands a new anchor object on every
  // render, and the plan must not change under an open menu. See "THE WHOLE ITEM, ALWAYS".
  const [plan] = useState<PreviewPlan | null>(() => {
    if (!captureHeld || !anchor || anchor.width < 1 || anchor.height < 1 || longItem) return null;
    const whollyVisible = anchor.y >= bandTop - 1 && anchor.y + anchor.height <= bandBottom + 1;
    const fitsBeside = anchor.y + anchor.height + GAP + menuH <= maxBottom || anchor.y - GAP - menuH >= minTop;
    if (whollyVisible && fitsBeside && keyboardH === 0) {
      if (!frostWanted) return null;
      // Only for the blur: the snapshot stays exactly where the item is (`inPlace`).
      return {
        left: anchor.x,
        width: anchor.width,
        fullHeight: anchor.height,
        height: anchor.height,
        startHeight: anchor.height,
        top: anchor.y,
        scroll: 0,
        startShift: 0,
        menuTop: 0,
        keyboardUp: false,
        inPlace: true,
      };
    }
    // The snapshot lifts in its window the way a bubble lifts in its cut-out (see `previewLift`), so
    // the window is sized and placed for its lifted size: `pad` is what the lift adds at each end.
    const height = Math.min(anchor.height, windowRoom / lift);
    const pad = (height * (lift - 1)) / 2;
    const topY = clamp(anchor.y, minTop + pad, Math.max(minTop + pad, freeBottom - GAP - menuH - height - pad));
    const scroll = clamp(topY - anchor.y, 0, anchor.height - height);
    // What of the item could be seen below the window's top edge before the menu opened: down to
    // the band's bottom (the composer, the tab bar) or the item's own end. See `startHeight`.
    const seenBelow = Math.min(anchor.y + anchor.height, bandBottom) - (anchor.y + scroll);
    return {
      left: anchor.x,
      width: anchor.width,
      fullHeight: anchor.height,
      height,
      startHeight: clamp(seenBelow, Math.min(height, 40), anchor.height - scroll),
      top: topY,
      scroll,
      startShift: anchor.y + scroll - topY,
      menuTop: topY + height + pad + GAP,
      keyboardUp: keyboardH > 0,
      inPlace: false,
    };
  });
  // The blur, when what is held is drawn above it: as a snapshot, as a long item's copy, or there is
  // no item. A long item without a copy stays lit in its cut-out, so it gets none.
  const frost = frostWanted && (!anchor || longCopy || !!plan);

  let menuTop: number;
  // The lifted item grows about its centre, so the card keeps its gap from the grown edge.
  const liftPad = anchor ? (anchor.height * (lift - 1)) / 2 : 0;
  // Beside the part of the item that can be seen: for an item running on past the header or the
  // composer that is the band's edge, not the item's (an item seen whole is unchanged by this).
  const seenTop = anchor ? Math.max(anchor.y - liftPad, bandTop) : 0;
  const seenBottom = anchor ? Math.min(anchor.y + anchor.height + liftPad, bandBottom) : 0;
  if (plan && !plan.inPlace) {
    menuTop = plan.menuTop;
  } else if (longCopy) {
    // At the bottom, so the copy above it gets the most room (no keyboard: see `longItem`).
    menuTop = Math.max(minTop, maxBottom - menuH);
  } else if (!anchor) {
    menuTop = clamp((H - menuH) / 2, minTop, Math.max(minTop, maxBottom - menuH));
  } else if (seenBottom + GAP + menuH <= maxBottom) {
    menuTop = seenBottom + GAP;
  } else if (seenTop - GAP - menuH >= minTop) {
    menuTop = seenTop - GAP - menuH;
  } else {
    // Taller than the free space on either side and no snapshot to show instead: pin to the bottom.
    menuTop = Math.max(minTop, maxBottom - menuH);
  }
  const rawLeft = align === 'end'
    ? W - menuW - 12
    : !anchor ? (W - menuW) / 2 : align === 'right' ? anchor.x + anchor.width - menuW : anchor.x;
  const menuLeft = clamp(rawLeft, 12, W - menuW - 12);
  // The long item's copy: all the room above the card, at the item's own left edge and width. It
  // starts over the top of what was on screen of the item, so it rises out of it.
  const copyH = longCopy ? Math.max(80, menuTop - GAP - minTop) : 0;
  const copyTop = longCopy ? menuTop - GAP - copyH : 0;
  const copyStartDY = longCopy && anchor ? Math.max(0, Math.max(anchor.y, bandTop) - copyTop) : 0;

  // ── Open / close ─────────────────────────────────────────────────────────
  // `p` is the dim, `cp` the card. They open together, except when a snapshot is taken: then the card
  // opens with the snapshot (it rises into place as the card grows under it), or after
  // `CARD_WAIT_MS` without it, rather than open over the item first and be crossed by it.
  // With the keyboard up it waits for the snapshot (or its failure) however long that takes: its
  // place is where the keyboard is until the snapshot is shown and the keyboard goes, and opened
  // early only its top row showed above the keyboard (a long message, emulator, about 0.8 s).
  // A snapshot taken only for the blur (`inPlace`) is not waited for: the item does not move, so the
  // card cannot be crossed by it.
  const [cardOpen, setCardOpen] = useState(!plan || plan.inPlace);
  const cardStarted = useRef(!plan || plan.inPlace);
  // ── THE CARD'S WAIT STARTS WHEN THE SNAPSHOT DOES (Nov 2026) ─────────────────────────────────
  //
  // On iOS a big snapshot starts `SHOT_DELAY_MS` (320) after the open, so that its main-thread draw
  // does not land on the open animation, but the card stopped waiting at `CARD_WAIT_MS` (300) from
  // the open. So for every such item the card opened 20 ms before the snapshot was even begun, and
  // the draw then stalled the card's own spring halfway: the long-message hold that felt jerky on
  // iPhone. The wait now counts from the start of the snapshot, so the card opens with it, as it
  // does on Android, or `CARD_WAIT_MS` after it started without it. Android has no delay and is
  // unchanged.
  const [shotDelayMs] = useState(() => (plan ? shotGeometry(plan).delayMs : 0));
  const startCard = useCallback(() => {
    // Not once the close has begun: a card that never opened stays shut rather than flash open.
    if (cardStarted.current || closing.current) return;
    cardStarted.current = true;
    setCardOpen(true);
  }, []);
  // ── THE OPEN STARTS ON THE FRAME AFTER THE MOUNT (Nov 2026) ─────────────────────────────────
  //
  // These springs used to start in the mount effect. The animation's clock starts when the UI thread
  // first steps it, and in that same frame the UI thread is still creating, laying out and drawing the
  // overlay this commit produced (about fifty views), so the spring's first step covered that whole
  // frame. Reanimated caps a step at 64 ms, which puts the card at about 80 % opacity and 93 % size in
  // the first frame anyone sees: the open read as a pop, worst on the first open of a launch, which
  // also evaluates and lays out everything for the first time. One frame later the overlay is on
  // screen and the spring runs from its start. The chat starts the held bubble's lift on the same
  // frame (`heldIdSV` in app/chat/[id].tsx), so the two stay together.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      p.value = withSpring(1, OPEN_SPRING);
      // Nothing to wait for when no snapshot is taken: a long item's copy is above the blur from
      // the start, and a card with no item has nothing to show through it.
      if (frost && !plan) bp.value = withTiming(1, FROST_IN);
      if (longCopy) copyP.value = withSpring(1, PREVIEW_SPRING);
    });
    if (!plan || plan.keyboardUp || plan.inPlace) return () => cancelAnimationFrame(raf);
    const t = setTimeout(startCard, shotDelayMs + CARD_WAIT_MS);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [p, bp, copyP, longCopy, frost, plan, startCard, shotDelayMs]);
  // After the commit that mounts it: a glass card waiting for the snapshot is not mounted (see below),
  // and a spring started before the mount would spend its first frames on nothing. A frame later still,
  // for the reason above.
  useEffect(() => {
    if (!cardOpen) return;
    const raf = requestAnimationFrame(() => {
      if (!closing.current) cp.value = withSpring(1, OPEN_SPRING);
    });
    return () => cancelAnimationFrame(raf);
  }, [cardOpen, cp]);

  const finish = useCallback(() => {
    const fn = after.current;
    after.current = null;
    onClose();
    fn?.();
  }, [onClose]);

  // ── The snapshot (see "THE WHOLE ITEM, ALWAYS") ─────────────────────────────
  const [shot, setShot] = useState<string | null>(null);
  const [shotShown, setShotShown] = useState(false);
  // The snapshot was given up on: the live item lifts in its cut-out instead (see `spotHole`).
  const [shotFailed, setShotFailed] = useState(false);
  const shotSettled = useRef(false);
  const onHeldPreviewRef = useRef(onHeldPreview);
  useEffect(() => {
    onHeldPreviewRef.current = onHeldPreview;
  }, [onHeldPreview]);
  const captureHeldRef = useRef(captureHeld);
  const shift = useSharedValue(plan ? plan.startShift : 0);
  // ── THE WINDOW GROWS OUT OF WHAT WAS ON SCREEN (Nov 2026) ──────────────────
  //
  // Reported: a long message, or one partly behind the composer, "пытается уменьшиться, чтобы
  // поместиться в этот контейнер", and after the close something seems left behind. The window the
  // snapshot is shown in had its final height from its first frame. Its first frame is drawn exactly
  // over the item, so whatever of the item had been on screen below that height vanished at once (the
  // live item is hidden under it), and for an item running on under the composer the window instead
  // stuck out over the composer's buttons, then rose. The close did the same backwards.
  //
  // Now the window starts at what was on screen below its top edge (`startHeight`) and grows, or
  // shrinks, to its height while it moves into place, on the same spring; the close returns it to that
  // height while it goes back. So it never covers what the item did not, at either end.
  const windowH = useSharedValue(plan ? plan.startHeight : 0);
  // ── THE SNAPSHOT LIFTS TOO (Nov 2026) ───────────────────────────────────────────────────────────
  //
  // Reported: the open "иногда плавно приближает" what is held and "иногда очень резко без
  // анимации". Both were right, for different items: a bubble seen whole lifts in its cut-out (the
  // chat scales it by `spotlightLift`), a snapshot only moved. Now the snapshot scales by the same
  // amount, on the bubble's spring, while it moves into place, and back to 1 while it goes back, so
  // it still lands exactly on the bubble. Its window is sized for the lifted size (see `pad`).
  const previewLift = useSharedValue(1);
  const fade = useSharedValue(1);
  const shotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewScroll = useRef<ScrollView>(null);
  const shownRef = useRef(false);

  useEffect(() => {
    if (!plan) {
      // Before the screen's own effect lifts the item (effects run child first), as `planned` is.
      if (longItem) onHeldPreviewRef.current?.('still');
      return;
    }
    onHeldPreviewRef.current?.('planned');
    let cancelled = false;
    const fail = () => {
      if (cancelled || shotSettled.current) return;
      shotSettled.current = true;
      setShotFailed(true);
      onHeldPreviewRef.current?.('failed');
      startCard();
    };
    // Released at once when it is no longer wanted; the one shown is released on unmount.
    const release = (uri: string) => {
      try {
        viewShot()?.releaseCapture(uri);
      } catch {}
    };
    // Scaled down only past the caps. view-shot takes the size in pixels on Android and in points on
    // iOS (rendered at the screen's scale), and without one captures the view at its own size.
    const density = PixelRatio.get();
    const { fit, delayMs } = shotGeometry(plan);
    const unit = Platform.OS === 'android' ? density : 1;
    const take = () => {
      if (cancelled || shotSettled.current) return;
      try {
        const target = captureHeldRef.current?.();
        const captureRef = viewShot()?.captureRef;
        if (!target || !captureRef) throw new Error('nothing to capture');
        captureRef(target as number, {
          format: 'png',
          result: 'tmpfile',
          ...(fit < 1
            ? { width: Math.max(1, Math.round(plan.width * fit * unit)), height: Math.max(1, Math.round(plan.fullHeight * fit * unit)) }
            : null),
        }).then((uri) => {
          if (!cancelled && !shotSettled.current) setShot(uri);
          else release(uri);
        }, fail);
      } catch {
        fail();
      }
    };
    // One taken for the blur alone is given up on early: the item waits for it to lift, and without
    // it the menu is what it was before the blur, the item lifting in its cut-out.
    shotTimer.current = setTimeout(fail, plan.inPlace ? INPLACE_SHOT_TIMEOUT_MS : delayMs + SHOT_TIMEOUT_MS);
    const delay = delayMs > 0 ? setTimeout(take, delayMs) : null;
    if (!delay) take();
    return () => {
      cancelled = true;
      if (shotTimer.current) clearTimeout(shotTimer.current);
      if (delay) clearTimeout(delay);
    };
    // Once per menu: the plan is fixed at mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The snapshot is drawn over the item first; the item is hidden a frame later, so there is never a
  // frame with neither on screen. Then it moves into its place.
  const onShotLoaded = useCallback(() => {
    if (shotSettled.current || closing.current) return;
    shotSettled.current = true;
    shownRef.current = true;
    if (shotTimer.current) clearTimeout(shotTimer.current);
    setShotShown(true);
    requestAnimationFrame(() => {
      onHeldPreviewRef.current?.('shown');
      shift.value = withSpring(0, PREVIEW_SPRING);
      if (plan) windowH.value = withSpring(plan.height, PREVIEW_SPRING);
      if (lift !== 1) previewLift.value = withSpring(lift, LIFT_SPRING);
      // The item is above the blur now (see "THE BACKDROP IS FROSTED ON IOS").
      if (frost) bp.value = withTiming(1, FROST_IN);
      startCard();
    });
  }, [shift, windowH, previewLift, lift, plan, startCard, frost, bp]);
  const onShotError = useCallback(() => {
    if (shotSettled.current) return;
    shotSettled.current = true;
    if (shotTimer.current) clearTimeout(shotTimer.current);
    setShotFailed(true);
    onHeldPreviewRef.current?.('failed');
    startCard();
  }, [startCard]);

  useEffect(() => () => {
    if (!shot) return;
    try {
      viewShot()?.releaseCapture(shot);
    } catch {}
  }, [shot]);

  // iOS: the status bar fades out while the menu is open and back in as it starts to close (asked:
  // the clock and battery should go and come back smoothly). See ModalStatusBar.
  const [statusBarBack, setStatusBarBack] = useState(false);

  const dismiss = useCallback(
    (cb?: () => void) => {
      if (closing.current) return;
      closing.current = true;
      after.current = cb ?? null;
      onClosingRef.current?.();
      setStatusBarBack(true);
      // The live item comes back at once, and the snapshot fades with the card while it goes back
      // over it, scrolled back to the part that was on screen. Unless the keyboard was dismissed:
      // that moved the item, so the snapshot fades where it is, quickly (`PREVIEW_FADE`).
      if (plan) {
        shotSettled.current = true;
        onHeldPreviewRef.current?.('gone');
        if (shownRef.current && !plan.keyboardUp) {
          shift.value = withTiming(plan.startShift, PREVIEW_RETURN);
          windowH.value = withTiming(plan.startHeight, PREVIEW_RETURN);
          previewLift.value = withTiming(1, PREVIEW_RETURN);
          if (plan.height < plan.fullHeight) previewScroll.current?.scrollTo({ y: plan.scroll, animated: true });
        } else if (shownRef.current) {
          fade.value = withTiming(0, PREVIEW_FADE);
        }
      }
      // A long item's copy goes back down to the item while it fades (see `copyStyle`).
      if (longCopy) copyP.value = withTiming(0, PREVIEW_RETURN);
      contentOut.value = withTiming(1, CONTENT_OUT);
      surfaceOut.value = withTiming(1, SURFACE_OUT);
      c.value = withTiming(1, CLOSE_TIMING, () => {
        runOnJS(finish)();
      });
    },
    [c, contentOut, surfaceOut, fade, finish, plan, shift, windowH, previewLift, longCopy, copyP],
  );
  useImperativeHandle(ref, () => ({ dismiss }), [dismiss]);
  // A tap on a long item's copy (see `longPreview`): the copy scrolls, so it takes touches itself.
  const closeFromCopy = useCallback(() => dismiss(), [dismiss]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss();
      return true;
    });
    return () => sub.remove();
  }, [dismiss]);

  const onSelectRef = useRef(onSelect);
  const onWillSelectRef = useRef(onWillSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
    onWillSelectRef.current = onWillSelect;
  }, [onSelect, onWillSelect]);
  const select = useCallback((id: Id) => {
    if (closing.current) return;
    triggerHaptic('selection');
    onWillSelectRef.current?.(id);
    dismiss(() => onSelectRef.current(id));
  }, [dismiss]);

  // ── Drag zones ───────────────────────────────────────────────────────────
  const nodes = useRef<(View | null)[]>([]);
  const registerRef = useCallback((index: number, node: View | null) => {
    nodes.current[index] = node;
  }, []);
  const ids = useMemo(() => [...topCells.map((a) => a.id), ...items.map((a) => a.id)], [topCells, items]);
  const measureZones = useCallback(() => {
    if (!zones) return;
    const out: (ActionMenuZone | undefined)[] = new Array(ids.length);
    let remaining = ids.length;
    if (remaining === 0) {
      zones.value = [];
      return;
    }
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) zones.value = out.filter(Boolean) as ActionMenuZone[];
    };
    ids.forEach((id, i) => {
      const node = nodes.current[i];
      if (!node) {
        done();
        return;
      }
      // The page position from `measure`, not `measureInWindow`. The gesture reports the finger
      // relative to the root view, and so does `measure`. `measureInWindow` adds the root's offset in
      // the window, which RN on Android takes from `getWindowVisibleDisplayFrame`, so it is minus the
      // status bar even edge to edge: every zone sat 24 dp above its row, and letting go on "Ответить"
      // pinned the message. On iOS the root is at the window's origin and the two agree.
      node.measure((_x, _y, w, h, x, y) => {
        out[i] = i < topCells.length ? { id, top: y, bottom: y + h, left: x, right: x + w } : { id, top: y, bottom: y + h };
        done();
      });
    });
  }, [zones, ids, topCells.length]);
  // The card animates in by scale, so the rects are only final once the spring has settled.
  useEffect(() => {
    if (!zones || !cardOpen) return;
    const t = setTimeout(measureZones, 380);
    return () => clearTimeout(t);
  }, [zones, measureZones, cardOpen]);
  useEffect(
    () => () => {
      if (zones) zones.value = [];
      if (hovered) hovered.value = '';
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── Styles ───────────────────────────────────────────────────────────────
  // ── IN PLACE, NOT OUT OF A CORNER (Nov 2026) ───────────────────────────────
  //
  // Asked: the card "появляется с левой стороны или справа", and it should instead appear out of
  // nothing and disappear into nothing. It grew out of the corner nearest the held item (origin
  // `top left` / `top right`, from 60 % or 35 % of its size), which reads as flying in from a side.
  //
  // Now it scales about its own centre and only a little (88 % to 100 %), and fades in and out, so it
  // materialises where it will stay. The exception is Apple's system glass: an alpha on it or on an
  // ancestor switches the glass off (expo/expo#41024), so with that glass the card still opens and
  // closes by scale alone, but about its centre too. Our own glass takes an alpha fine (see
  // `OurGlassDissolve` in LiquidGlass.tsx), so with it the card fades like the flat one.
  const surfaceGlass = glassActive;
  const canFade = !glassActive || ourGlass;
  // ── THE FIRST STYLE RUNS DO NOT WAIT FOR THE UI THREAD ─────────────────────────────────────────
  //
  // Each of these styles is also run once on the JS thread when the menu mounts, and in Reanimated
  // 4.1 every `.value` read there is a synchronous call into the UI runtime. With the hover cells that
  // was about thirty round trips on every open, made while the UI thread is busy with the hold. On
  // that run they now return their resting values (what the shared values hold at mount), and the
  // mapper on the UI thread applies the live ones, as the bubbles do (useMessageGestures).
  const cardStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) {
      return canFade ? { opacity: 0, transform: [{ scale: 0.88 }] } : { opacity: 1, transform: [{ scale: 0.3 }] };
    }
    const open = cp.value;
    const shut = c.value;
    if (canFade) {
      return {
        opacity: interpolate(open, [0, 0.55], [0, 1], Extrapolation.CLAMP) * (1 - surfaceOut.value),
        transform: [{ scale: interpolate(open, [0, 1], [0.88, 1]) * (1 - 0.1 * shut) }],
      };
    }
    return {
      opacity: 1,
      transform: [{ scale: interpolate(open, [0, 1], [0.3, 1]) * (1 - 0.95 * shut) }],
    };
  });
  // ── THE LABELS LEFT AFTER THE CARD HAD GONE (Nov 2026) ──────────────────────
  //
  // Reported twice, the second time with a recording: after the menu closes "остаются артефакты,
  // ... вот это вот сама менюшка". Frame by frame (iPhone, 48 fps), holding a long message: as the
  // close began, the message came back under and over the card (the live bubble at once, the snapshot
  // growing back over it), its text showed through the card's translucent surface, and the card's
  // icons and labels ("Ответить", "Закрепить", "Переслать", "Перевести") stayed crisp on top of it
  // well into the close. The card faded on `CLOSE_TIMING`, which accelerates: it still has 92 % of its
  // alpha at 100 ms. White text at that alpha reads as text; the glass over a bright message no longer
  // reads as a surface.
  //
  // So the card's alpha no longer follows the close. The content goes first (`CONTENT_OUT`, 90 ms,
  // from the first frame), the surface right behind it (`SURFACE_OUT`, 170 ms), and only the shrink,
  // the dim and the snapshot keep `CLOSE_TIMING`. On the open the content comes in just behind the
  // surface. The content's alpha applies whatever the surface is, Apple's glass included (the content
  // is the glass's sibling); Apple's glass itself still takes no alpha and only shrinks.
  const contentStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: interpolate(cp.value, [0.2, 0.75], [0, 1], Extrapolation.CLAMP) * (1 - contentOut.value) };
  });
  // Over the blur the dim lightens as the blur comes in, to `FROST_DIM_*` (see "THE BACKDROP IS
  // FROSTED ON IOS"). Only the spotlight's dim: a card with no item has a light one already.
  const dimRelief = frost && !!anchor && spotlightRadius !== undefined
    ? 1 - (theme.isDark ? FROST_DIM_DARK / DIM_DARK : FROST_DIM_LIGHT / DIM_LIGHT)
    : 0;
  const dimStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: Math.min(1, Math.max(0, p.value)) * (1 - c.value) * (1 - dimRelief * Math.min(1, bp.value)) };
  });
  const blurProps = useAnimatedProps(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { intensity: 0 };
    return { intensity: Math.min(1, Math.max(0, bp.value)) * (1 - c.value) * FROST_INTENSITY };
  });

  // ── The held item stays lit ──────────────────────────────────────────────
  // Everything is dimmed except a rounded cut-out around the held item, so it is obvious what the
  // menu acts on. Drawn once (see `SpotlightDim`); only its opacity animates. `'all'`: dim it all.
  const boundsTop = spotlightBounds?.top;
  const boundsBottom = spotlightBounds?.bottom;
  const spotHole = useMemo((): SpotHole | 'all' | null => {
    if (!anchor || spotlightRadius === undefined) return null;
    // ── NO RING AROUND THE HELD ITEM UNDER THE BLUR (Nov 2026) ───────────────────────────────────
    //
    // Reported three times, the same thing seen three ways: the dim "вспышкой затягивает", then
    // "движется к контейнеру", then "вокруг сообщения есть какая-то полоска… два затемнения". The
    // cut-out is the item plus `SPOT_PAD` and the lift's growth on every side. Under the iPhone
    // blur (8f20c9a) every hold takes a snapshot only so the item can be drawn above the blur
    // (`inPlace`), and that snapshot covers the item and nothing more. So the ring between the
    // item's edge and the cut-out's edge showed the chat behind, blurred and not dimmed: a band
    // around the message. The ring was then taken away in one frame (the flash), on a fade (#361,
    // "moving"), or kept (#362, the band).
    //
    // With such a snapshot the cut-out is now the item itself: no pad, no growth (the live item
    // does not lift, the snapshot lifts above the dim). Nothing of the chat shows around it, and
    // once the snapshot covers it the cut-out closes with nothing visible changing. A snapshot that
    // fails falls back to the lit ring around the live, lifted item (`shotFailed`), as on Android.
    const tight = !!plan && plan.inPlace && !shotFailed;
    // A long item's copy is above the dim from the start; a shown snapshot covers the item.
    if (longCopy || (shotShown && !!plan && (!plan.inPlace || tight))) return 'all';
    const pad = tight ? 0 : SPOT_PAD;
    // The lifted item grows about its centre; the hole grows with it.
    const growX = tight ? 0 : (anchor.width * (lift - 1)) / 2;
    const growY = tight ? 0 : (anchor.height * (lift - 1)) / 2;
    const x = anchor.x - pad - growX;
    const w = anchor.width + (pad + growX) * 2;
    const rawTop = anchor.y - pad - growY;
    const rawBottom = anchor.y + anchor.height + pad + growY;
    // Clip to the band the item is visible in; see `spotlightBounds`.
    const y0 = Math.max(rawTop, boundsTop ?? -Infinity);
    let y1 = Math.min(rawBottom, boundsBottom ?? Infinity);
    // A card pinned over the item's lower end (no room beside it, no snapshot): that end is dimmed
    // with the rest, so the card lies over the dim as it does everywhere else. Lit, the text showed
    // through the card's surface between its labels (emulator, a long message).
    if (!plan && menuTop < y1 && menuTop + menuH > y0) y1 = Math.min(y1, menuTop - GAP + SPOT_PAD);
    // Next to nothing of it is on screen: dim everything rather than cut a sliver.
    if (y1 - y0 < 8) return 'all';
    const r = Math.max(0, Math.min(spotlightRadius + pad, w / 2, (y1 - y0) / 2));
    // A clipped edge is the header's or the composer's edge, not the item's: square it.
    return { x, w, y0, y1, rt: y0 > rawTop ? 0 : r, rb: y1 < rawBottom ? 0 : r };
  }, [anchor, spotlightRadius, lift, longCopy, shotShown, shotFailed, boundsTop, boundsBottom, plan, menuTop, menuH]);

  // ── A LONG ITEM'S COPY MOVES LIKE A SHORT ONE LIFTS (Nov 2026) ────────────────────────────────
  //
  // Reported: holding a short message the animation is smooth, a long one "очень быстрая", it pops
  // in and out. The copy rode the dim's spring (`p`) and was fully opaque at 45 % of it, about 90 ms,
  // and on the close it only faded on `CLOSE_TIMING`, in place. A short message instead lifts on
  // `LIFT_SPRING` and settles back where it was; a snapshot moves on `PREVIEW_SPRING` and goes back
  // over the item on `PREVIEW_RETURN`. The copy now has its own value, `copyP`, on those same two:
  // it rises from the item into place and grows to the lift while it comes in over most of the
  // spring, and on the close it goes back down to the item while it fades, so it lands where the
  // message is.
  const copyStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) {
      return { opacity: 0, transform: [{ translateY: copyStartDY }, { scale: 1 }] };
    }
    const k = copyP.value;
    return {
      opacity: interpolate(k, [0, 0.7], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateY: (1 - k) * copyStartDY }, { scale: 1 + (COPY_LIFT - 1) * Math.min(1, Math.max(0, k)) }],
    };
  });

  // Never taller than the item below the window's scroll position: the window would then show past
  // the item's end, and its scroll view would clamp the offset and shift the content.
  const windowMax = plan ? plan.fullHeight - plan.scroll : 0;
  const previewStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) {
      return {
        opacity: 1,
        height: Math.max(1, Math.min(plan ? plan.startHeight : 0, windowMax)),
        transform: [{ translateY: plan ? plan.startShift : 0 }, { scale: 1 }],
      };
    }
    return {
      opacity: Math.min(fade.value, 1 - c.value),
      height: Math.max(1, Math.min(windowH.value, windowMax)),
      transform: [{ translateY: shift.value }, { scale: previewLift.value }],
    };
  });

  const isDark = theme.isDark;
  const textColor = theme.colors.text.primary;
  // The highlight's tint (see "THE HIGHLIGHT STAYS INSIDE THE CARD"), a little stronger on light
  // glass than on the flat white. On white, 6 % black takes 15 levels off (of 255). Our light frosted
  // glass is a 63 % white over the dimmed chat behind it, about 195 to 240 for a chat of 100 to 220,
  // where 6 % takes only 12 to 14 off and 8 % takes 16 to 19. In the dark theme 10 % white adds about
  // 22 to the elevated surface and 21 to 24 to dark glass, so it is the same on both.
  const hoverBg = isDark ? 'rgba(255,255,255,0.10)' : surfaceGlass ? 'rgba(0,0,0,0.08)' : 'rgba(0,0,0,0.06)';
  const hairline = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.10)';
  const isIOS = Platform.OS === 'ios';
  // Flat, not a blur view: the card fades, and a UIVisualEffectView under an alpha below 1 renders
  // broken until the alpha is back at 1. The theme's own elevated surface keeps the menu in the theme.
  const flatSurface = isDark ? theme.colors.background.elevated : '#FFFFFF';

  const dimColor = spotHole
    ? `rgba(0,0,0,${isDark ? DIM_DARK : DIM_LIGHT})`
    : isIOS ? 'rgba(0,0,0,0.10)' : 'rgba(0,0,0,0.32)';

  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <ModalStatusBar hidden={!statusBarBack} />
      {/* Under everything, the dim included (see "THE BACKDROP IS FROSTED ON IOS"). */}
      {frost ? (
        <AnimatedBlur
          pointerEvents="none"
          animatedProps={blurProps}
          intensity={0}
          tint={isDark ? 'dark' : 'light'}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dimClip, dimStyle]}>
        {spotHole && spotHole !== 'all' ? (
          <SpotlightDim hole={spotHole} color={dimColor} W={W} H={H} />
        ) : (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: dimColor }]} />
        )}
      </Reanimated.View>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => dismiss()} accessibilityRole="button" accessibilityLabel="Close" />

      {/* A long item's copy (see `longCopy`). It scrolls, so the whole item can be read; a tap on it
          closes the menu like a tap anywhere else off the card (`closeFromCopy`). The empty room
          around a short copy passes touches through to the backdrop. */}
      {longCopy && anchor && longPreview ? (
        <Reanimated.View
          pointerEvents="box-none"
          style={[styles.longCopy, { top: copyTop, left: anchor.x, width: anchor.width, height: copyH }, copyStyle]}
        >
          {longPreview(copyH, closeFromCopy)}
        </Reanimated.View>
      ) : null}

      {/* A card waiting for the snapshot (`cp` at 0) is invisible by its alpha. Apple's glass has none
          to spare (it never fades, see above) and would sit there small, so it mounts as it opens. */}
      {cardOpen || canFade ? (
        <Reanimated.View
          style={[
            styles.card,
            { top: menuTop, left: menuLeft, width: menuW, height: menuH, transformOrigin: 'center' },
            surfaceGlass ? null : styles.cardShadow,
            cardStyle,
          ]}
        >
          <View style={[styles.cardClip, surfaceGlass ? styles.unclipped : null]}>
            {surfaceGlass ? (
              <GlassBg borderRadius={RADIUS} glassStyle="regular" interactive={false} colorScheme={isDark ? 'dark' : 'light'} />
            ) : (
              <View style={[StyleSheet.absoluteFill, { backgroundColor: flatSurface }]} />
            )}

            {/* The content fades on its own, ahead of the card on the close (see `contentStyle`). A
                sibling of the glass, never its ancestor, so its alpha cannot switch the glass off. */}
            <Reanimated.View style={[styles.cardContent, contentStyle]}>
            {title ? (
              <View style={styles.title}>
                <Text variant="caption" weight="semibold" color={theme.colors.text.secondary} numberOfLines={1}>{title}</Text>
              </View>
            ) : null}

            {topCells.length > 0 ? (
              <View style={styles.topRow}>
                {topCells.map((item, i) => (
                  <TopCell
                    key={item.id}
                    item={item}
                    index={i}
                    color={item.destructive ? IOS_RED : textColor}
                    hoverBg={hoverBg}
                    hovered={hovered}
                    onPress={select}
                    registerRef={registerRef}
                  />
                ))}
              </View>
            ) : null}
            {topCells.length > 0 && items.length > 0 ? <View style={[styles.separator, { backgroundColor: hairline }]} /> : null}
            {items.length > 0 ? (
              <View style={styles.list}>
                {items.map((item, i) => (
                  <ListRow
                    key={item.id}
                    item={item}
                    index={topCells.length + i}
                    color={item.destructive ? IOS_RED : textColor}
                    hoverBg={hoverBg}
                    hovered={hovered}
                    onPress={select}
                    registerRef={registerRef}
                  />
                ))}
              </View>
            ) : null}
            </Reanimated.View>
          </View>
        </Reanimated.View>
      ) : null}

      {/* Above the card: on its way into place the snapshot rises over the card's corner. */}
      {plan && shot ? (
        <Reanimated.View
          style={[styles.preview, { left: plan.left, top: plan.top, width: plan.width }, previewStyle]}
        >
          {/* Invisible until the image has loaded, so nothing shows before it covers the item. A
              window that scrolls cuts the item across: its corners are rounded like the item's. */}
          <View
            style={[
              styles.previewInner,
              // Clipped whenever the window is ever shorter than the item (at rest, or while it grows
              // out of what was on screen); rounded only when it stays shorter at rest.
              Math.min(plan.height, plan.startHeight) < plan.fullHeight
                ? { borderRadius: plan.height < plan.fullHeight ? spotlightRadius ?? 0 : 0, overflow: 'hidden' }
                : null,
              shotShown ? null : styles.previewLoading,
            ]}
          >
            <ScrollView
              ref={previewScroll}
              scrollEnabled={plan.height < plan.fullHeight}
              contentOffset={{ x: 0, y: plan.scroll }}
              showsVerticalScrollIndicator={plan.height < plan.fullHeight}
              bounces={false}
              overScrollMode="never"
            >
              {/* `none`: Android (Fresco) otherwise decodes a local file at most 2048 px on its long
                  side, and the text of a long message came out as blocks; the caps above keep the
                  full decode small. `stretch`: the pixel size is rounded, so the aspect can differ
                  from the view's by a fraction, and nothing is cropped for it. */}
              <Image
                source={{ uri: shot }}
                style={{ width: plan.width, height: plan.fullHeight }}
                resizeMethod="none"
                resizeMode="stretch"
                fadeDuration={0}
                onLoad={onShotLoaded}
                onError={onShotError}
                accessibilityIgnoresInvertColors
              />
            </ScrollView>
          </View>
        </Reanimated.View>
      ) : null}
    </View>
  );
}

export const ActionMenu = forwardRef(ActionMenuInner) as <Id extends string>(
  props: ActionMenuProps<Id> & { ref?: React.Ref<ActionMenuHandle> },
) => React.ReactElement;

const styles = StyleSheet.create({
  card: { position: 'absolute', borderRadius: RADIUS },
  // The bands reach past the screen's edges; clipped, as the SVG they replace was.
  dimClip: { overflow: 'hidden' },
  dimBand: { position: 'absolute' },
  cornerStrip: { position: 'absolute', overflow: 'hidden' },
  cornerFrame: { position: 'absolute', overflow: 'hidden' },
  preview: { position: 'absolute' },
  previewInner: { flex: 1 },
  // A copy shorter than its room sits on the card, not at the top of the screen.
  longCopy: { position: 'absolute', justifyContent: 'flex-end' },
  previewLoading: { opacity: 0 },
  // Shadow on the outer view, clipping on the inner one: iOS drops a layer's shadow when the same
  // layer clips its bounds.
  cardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.22,
    shadowRadius: 26,
    elevation: 14,
  },
  cardClip: { flex: 1, borderRadius: RADIUS, overflow: 'hidden' },
  unclipped: { overflow: 'visible' },
  // The title, the top row and the list, in the same column they were in before they had their own
  // alpha (see `contentStyle`).
  cardContent: { flex: 1 },
  title: { height: TITLE_H, justifyContent: 'flex-end', paddingHorizontal: 18, paddingBottom: 4 },
  topRow: { height: TOP_ROW_H, flexDirection: 'row', paddingHorizontal: 6, paddingTop: 6 },
  topCell: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 5, paddingBottom: 4 },
  // The cell's highlight (see "THE HIGHLIGHT STAYS INSIDE THE CARD"): the cell's width, which the
  // row's padding keeps 6 pt from the card's sides and top, and `LIGHT_INSET` short of the row's
  // bottom, which in a menu of cells alone is the card's bottom edge. 60 pt tall, out of flow, so the
  // icon and label are laid out as before.
  topLight: { position: 'absolute', left: 0, right: 0, top: 0, bottom: LIGHT_INSET, borderRadius: LIGHT_RADIUS },
  topLabel: { fontSize: 12.5 },
  separator: { height: SEPARATOR_H, marginHorizontal: 16 },
  list: { paddingVertical: LIST_PAD },
  row: { height: ROW_H, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18 },
  // The row's highlight: the row's height, which the list's padding keeps 6 pt from the card's top
  // and bottom edges at the first and last row, and `LIGHT_INSET` in from the card's sides.
  rowLight: { position: 'absolute', left: LIGHT_INSET, right: LIGHT_INSET, top: 0, bottom: 0, borderRadius: LIGHT_RADIUS },
  rowIcon: { width: 24, alignItems: 'center', marginRight: 14 },
  rowLabel: { flex: 1, fontSize: 16.5 },
});
