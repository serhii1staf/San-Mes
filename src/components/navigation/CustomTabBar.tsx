import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Pressable, StyleSheet, Platform, LayoutChangeEvent, Text as RNText, Image } from 'react-native';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { router } from 'expo-router';
// React Navigation's useFocusEffect, not expo-router's, which renders the bar a second time after it
// mounts. See src/hooks/useChatKeyboardMode.ts.
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Feather, FontAwesome5, Ionicons } from '@expo/vector-icons';
import {
  Gesture,
  GestureDetector,
} from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedProps,
  withSpring,
  withTiming,
  withDelay,
  withRepeat,
  cancelAnimation,
  Easing,
  runOnJS,
  SharedValue,
  interpolate,
  Extrapolation,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useUpdates } from 'expo-updates';
import { useTheme } from '../../theme';
import { bottomScrimColors, BOTTOM_CHROME_SCRIM_HEIGHT, SCRIM_LOCATIONS } from '../../theme/scrim';
import { BOTTOM_CHROME_SPRING } from '../../theme/motion';
import { triggerHaptic } from '../../utils/haptics';
import { GlassSurface, NativeGlassView, useCustomGlassActive, useLiquidGlassActive } from '../ui/LiquidGlass';
import { SanGlassView } from '../../../modules/san-glass/index';
import { GLASS_SURFACES_CAPABLE, glassLook } from '../ui/SanGlassSurface';
import { GlassRim, type GlassRimShape } from '../ui/GlassRim';
import { useTabBarStore } from '../../store/tabBarStore';
import { useAuthStore } from '../../store';
import { useChatUnread, totalChatUnread } from '../../store/chatUnreadStore';
import { openProfileQr } from '../../store/profileQrStore';
import { useBottomChromeInset } from '../../lib/browserWidget';
import { BAND_LAYOUT_TRANSITION } from '../../lib/browserBandShared';
import { useT } from '../../i18n/store';

// ─── Constants ───────────────────────────────────────────────────────────────

// The main capsule holds 2 tabs (search, messages): the Home feed tab and the Create
// (publishing) button were both removed. Profile lives in a SEPARATE detached capsule
// to the right, so the lens/gesture slot math below operates over 2 slots.
const TAB_COUNT = 2;
const TAB_BUTTON_HEIGHT = 48;
const TAB_ROW_PADDING_H = 6;
const TAB_ROW_PADDING_V = 6;
// Fixed slot width for the compact capsule (two 80 pt slots plus the row padding).
const TAB_SLOT_WIDTH = 80;
const MAIN_CAPSULE_WIDTH = TAB_COUNT * TAB_SLOT_WIDTH + 2 * TAB_ROW_PADDING_H;

// Gap between the main capsule and the detached Profile capsule.
const BAR_GAP = 10;
// Width of the standalone Profile capsule. A perfect circle (== bar inner
// height) so it reads as a clean detached round button beside the main bar.
const PROFILE_CAPSULE_WIDTH = 60;

// Almost-zero inset so the lens fills most of its slot — bigger press surface,
// more visual presence, and more area to refract/magnify whatever icon sits
// underneath. Values tuned with the new 48 px row height so the lens still
// has a hairline of breathing room at the slot edges.
const PILL_INSET_X = 2;
const PILL_INSET_Y = 1;

const PILL_HEIGHT = TAB_BUTTON_HEIGHT - 2 * PILL_INSET_Y;
const PILL_TOP = TAB_ROW_PADDING_V + PILL_INSET_Y;

const BAR_BORDER_RADIUS = 32;
const BAR_HORIZONTAL_MARGIN = 16;
const BAR_BOTTOM_MARGIN = 24;

// ─── Shared geometry (consumed by global overlays e.g. the Toast) ────────────
//
// Height of the floating capsule itself (the inner row: button height + the
// vertical padding above/below it). This is the visual height of the bar.
export const TAB_BAR_INNER_HEIGHT = TAB_BUTTON_HEIGHT + 2 * TAB_ROW_PADDING_V; // 60
// How far the bar floats above the very bottom of the screen on iOS (it does
// NOT add the home-indicator inset there — 24pt already clears it). On Android
// under edge-to-edge we additionally lift by the system-nav inset.
export const TAB_BAR_BOTTOM_MARGIN = BAR_BOTTOM_MARGIN; // 24

/**
 * Total vertical space the floating tab bar occupies measured from the bottom
 * edge of the screen up to the TOP of the bar capsule. Anything that wants to
 * sit "just above the tab bar" (the global Toast) should offset by this plus a
 * small gap. Mirrors the exact margin math used in the render below so the two
 * never drift apart.
 */
export function getTabBarHeight(insetsBottom: number): number {
  return (
    TAB_BAR_INNER_HEIGHT +
    BAR_BOTTOM_MARGIN +
    (Platform.OS === 'android' ? insetsBottom : 0)
  );
}
/**
 * Height of the bottom scrim behind the floating bar.
 *
 * Sized to EXACTLY the bar's own footprint (inner height + bottom margin) so the ramp
 * finishes level with the top of the navigation. It was 132 — well above that — so it
 * visibly darkened content above the bar instead of sitting behind it.
 *
 * ── IMPORTANT: THIS IS THE ONLY BOTTOM SCRIM ON TAB SCREENS ────────────────────
 *
 * The tab bar renders it once, for every tab screen. Individual screens must NOT add
 * their own. I briefly gave search and profile a second `ScreenScrim` on top of this
 * one; two stacked ramps are darker AND taller than one, which is why those screens
 * looked different from the feed and why the darkening reached above the navigation.
 * If a screen looks like it is missing a bottom scrim, the fix is here, not there.
 */
export const BAR_FADE_HEIGHT = BOTTOM_CHROME_SCRIM_HEIGHT;

// Guard: `BOTTOM_CHROME_SCRIM_HEIGHT` is a literal in src/theme/scrim.ts because the chat
// and comment screens need it without importing the tab bar. It must stay equal to the
// geometry it describes — the capsule plus its bottom margin — or those screens' scrims stop
// matching this one, which is the exact failure the shared constant exists to prevent.
if (__DEV__ && BOTTOM_CHROME_SCRIM_HEIGHT !== TAB_BAR_INNER_HEIGHT + BAR_BOTTOM_MARGIN) {
  console.warn(
    `[CustomTabBar] BOTTOM_CHROME_SCRIM_HEIGHT (${BOTTOM_CHROME_SCRIM_HEIGHT}) no longer equals ` +
      `TAB_BAR_INNER_HEIGHT + BAR_BOTTOM_MARGIN (${TAB_BAR_INNER_HEIGHT + BAR_BOTTOM_MARGIN}). ` +
      'Update src/theme/scrim.ts — every bottom scrim in the app reads that constant.',
  );
}

// Liquid feel — pill follows finger 1:1, but stretches and never switches tabs mid-drag
const PAN_MIN_DISTANCE = 6;
const STRETCH_X_FACTOR = 0.18;
const STRETCH_X_MAX = 24;
const TRANSLATE_Y_FACTOR = 0.35;
const TRANSLATE_Y_MAX = 6;
// Press squish — slightly more pronounced than before so the lens visibly
// "presses into" the bar on touch (90 % vs the old 94 %). Combined with the
// outer ripple ring this is the larger press effect the user asked for.
const PRESS_SCALE = 0.9;
// Magnification range — when a tab icon sits under the lens its scale ramps
// up from 1.0 (lens far away) to 1.18 (lens centered on it). 18 % is enough
// to clearly read as "magnified through glass" without tipping into cartoon
// territory.
const ICON_MAGNIFY_MAX = 0.18;

const PILL_SPRING = { damping: 18, stiffness: 280, mass: 0.8 };
const PRESS_SPRING = { damping: 20, stiffness: 350, mass: 0.6 };

// ── glisse's tab bar (https://glisse.kelvinzhang.ca, MIT) ─────────────────────
//
// A finger on the bar LIFTS the selection into a glass lens: it moves to the tab under the finger,
// grows, its fill clears and its rim lights up, and the bar glows under the finger. Releasing drops it
// back. The springs are glisse's own (`segments.tsx`: REST is [x stiffness, x damping, lift stiffness,
// lift damping] = [1024, 58.9, 676, 47.8], mass 1), so the lens settles like its demo: fast and
// barely overshooting. This replaces the press squish (the lens used to shrink to 90 % on touch).
const LENS_X_SPRING = { stiffness: 1024, damping: 58.9, mass: 1 };
const LIFT_SPRING = { stiffness: 676, damping: 47.8, mass: 1 };
// glisse grows its icon tab-bar lens by 24 x 16 pt. Its lens sits 4 pt inside its bar and so has room
// to overflow it; ours fills its slot (2 pt inset) in a bar that clips, so the growth is scaled to stay
// inside: 76 x 46 lifts to 92 x 58 in the 172 x 60 bar.
const LENS_GROW_X = 16;
const LENS_GROW_Y = 12;
// `--lg-selection` (rest) and `--lg-lens` (lifted): white on a dark page, black on a light one.
const LENS_REST_ALPHA = { dark: 0x25 / 255, light: 0x1a / 255 };
const LENS_LIFTED_ALPHA = { dark: 0x0e / 255, light: 0x08 / 255 };
// The lifted lens's rim (glisse `selectionMaps`, prerendered by scripts/gen-glass-maps.mjs for a
// 76 x 46 lens) and the bar's glow under the finger.
const LENS_SHINE = {
  dark: require('../../../assets/glass/lens-shine-dark.png'),
  light: require('../../../assets/glass/lens-shine-light.png'),
};
const GLOW = require('../../../assets/glass/glow.png');
// glisse's glow is a 260 px circle around the finger.
const GLOW_RADIUS = 260;
// How long a press on a tab that did not end in a switch (a long press) keeps the lens on that tab
// before it goes back to the selected one. Longer than a tap's press-out → navigation round trip.
const LENS_RETURN_MS = 450;
// The glass that was asked for, glisse's `<Glass>` with `--lg-glass-bend: 1`, `--lg-glass-dispersion: 2`,
// `--lg-blur: 0.5px` and `--lg-rim-shine: 1` (the rim is in assets/glass, drawn at that shine), plus the
// `saturate(1.5)` glisse puts on everything its glass bends. Read by our native glass (SanGlassView).
const GLASS_BEND = 1;
const GLASS_DISPERSION = 2;
const GLASS_FROST = 0.5;
const GLASS_SATURATION = 1.5;
// Without native glass the bar, the profile capsule and the dial buttons are clear (see
// GlassBackdrop), and a drop shadow would show THROUGH them as a dark smudge: Android draws an
// elevation shadow under a translucent view. glisse's glass has none on a dark page either.
const CLEAR_GLASS_NO_SHADOW = { shadowOpacity: 0, elevation: 0 } as const;

// Module-scoped cache of the last measured slot width. The tab bar can remount
// when returning from a root-stack screen pushed OVER the tabs (e.g. Profile →
// Settings → back). A fresh mount resets slotWidth to 0, and because the
// sliding lens is gated on `slotWidth > 0`, the lens silently vanished until
// some later navigation forced a re-layout that re-measured the bar — exactly
// the "lens disappears after Settings → back, reappears after opening another
// screen" bug the user reported. Seeding state from this cache means a remount
// starts with a valid width, so the lens renders immediately and never blanks.
// The main capsule has a fixed width (MAIN_CAPSULE_WIDTH), so its slot width is known before the
// first layout. Starting at 0 kept the lens unmounted for the first frames of every cold start.
let lastSlotWidth = TAB_SLOT_WIDTH;

// ── WHY IONICONS HERE AND MATERIALICONS IN SETTINGS ──────────────────────────
//
// Reported bluntly: with MaterialIcons the bottom bar looked awful. Fair — Material is a
// geometric Android system set, and on a floating glass capsule in an iOS-styled app it reads as
// a foreign body. The reference being asked for is Telegram for iOS.
//
// Ionicons is the iOS-flavoured set, it is the only installed family with real filled/outline
// pairs for all five tab concepts, and it costs NOTHING: `@expo/vector-icons` require()s all
// fifteen families from its entry module, so all nineteen icon fonts already ship. Verified
// against a real export's assetmap.
//
// The settings tiles deliberately stay on MaterialIcons — they were approved as they are, and a
// saturated square tile is exactly where a geometric glyph belongs.
const ICON_NAMES: Record<string, keyof typeof Ionicons.glyphMap> = {
  search: 'search',
  // `message-circle`, not `send`. Reported as "the icon still is not a chats icon" — `send` is a
  // paper plane, which means "compose/send", not "conversations". Every messenger uses a speech
  // bubble for the list of chats, and the paper plane for the send action inside one.
  messages: 'chatbubble',
  profile: 'person',
};

// ── THIS FILE IS WHERE TAB ICONS ACTUALLY COME FROM — TWO TRAPS ─────────────
//
// Stated loudly because I fell into both, and each one shipped a change that did nothing on the
// device while looking correct in the diff.
//
// TRAP 1 — `options.tabBarIcon` IS NEVER READ.
//   `CustomTabBar` renders `<Ionicons name={ICON_NAMES[routeName]} />` from the map above. The
//   `tabBarIcon` entries in app/(tabs)/_layout.tsx are inert. Anything that must appear in the tab
//   bar has to be built HERE. Those entries are kept only because React Navigation's types want
//   them; removing them is a separate change.
//
// TRAP 2 — `TabBarButton` NEVER RECEIVES 'profile'.
//   The routes are SPLIT further down: `mainRoutes` filters the profile route out, and profile is
//   rendered by the detached `ProfileCapsule`. So `ICON_NAMES.profile` below is effectively unused,
//   and a `routeName === 'profile'` branch inside `TabBarButton` can never run. The profile button's
//   content lives in `ProfileCapsule` / `ProfileCapsuleAvatar`.
//
// Before changing a tab's appearance, check WHICH of the two renderers owns it.

// ─── Tab Button (with UI-thread icon magnification) ──────────────────────────
//
// Each Standard_Tab icon scales up when the lens is over it, simulating the
// "magnifying lens" you'd see if a curved piece of glass passed over flat
// content. Distance-driven, so it ramps smoothly during a drag rather than
// snapping at slot boundaries.
//
// Implementation lives entirely on the UI thread — `useAnimatedStyle` reads
// `pillX` (which the pan gesture writes synchronously) and recomputes a tiny
// scale value, and the icon view is wrapped in a `Reanimated.View`. There is
// NO per-frame JS-thread work and no parent re-render.

interface TabBarButtonProps {
  index: number;
  isFocused: boolean;
  onPress: () => void;
  onLongPress: () => void;
  onPressIn: () => void;
  onPressOut: () => void;
  routeName: string;
  label: string;
  activeColor: string;
  inactiveColor: string;
  pillX: SharedValue<number>;
  pillStretchW: SharedValue<number>;
  pillBaseWidth: number;
  slotWidth: number;
  /** The active main-bar slot, or -1 while the profile capsule is focused. */
  activeSlot: SharedValue<number>;
  /** 1 while a finger is on the bar (glisse's lift). */
  pillLift: SharedValue<number>;
}

// Note on Reanimated subscriptions (installed 4.1.7, `hook/useAnimatedStyle.js`): a mapper's
// inputs are EVERY shared value captured in the worklet's closure, not the subset a given run reads.
// That is why the press-only wrapper used by the old Create button was a separate component; with
// Create gone every main button is a lens tab and uses `MagnifyIcon`.

/** Press-squish combined with the sliding-lens magnify. */
const MagnifyIcon = React.memo(function MagnifyIcon({
  pressScale,
  pillX,
  pillStretchW,
  pillBaseWidth,
  buttonCenterX,
  slotWidth,
  activeSlot,
  pillLift,
  children,
}: {
  pressScale: SharedValue<number>;
  pillX: SharedValue<number>;
  pillStretchW: SharedValue<number>;
  pillBaseWidth: number;
  buttonCenterX: number;
  slotWidth: number;
  activeSlot: SharedValue<number>;
  pillLift: SharedValue<number>;
  children: React.ReactNode;
}) {
  const style = useAnimatedStyle(() => {
    'worklet';
    // Effective lens center — accounts for stretch (the lens grows wider
    // during a drag, so its center shifts).
    const lensWidth = pillBaseWidth + pillStretchW.value;
    const lensCenterX = pillX.value + lensWidth / 2;
    const distance = Math.abs(buttonCenterX - lensCenterX);
    // Magnification falls off with distance. Beyond ~0.55 of a slot width
    // there's no magnification — keeps the effect localized to the lens.
    const falloff = slotWidth > 0 ? slotWidth * 0.55 : 1;
    // ── NO LENS ON SCREEN, NO MAGNIFICATION ──────────────────────────────────
    //
    // While the profile capsule is focused the lens is unmounted, but `pillX` keeps its last value
    // (or the Search slot, when the bar mounted on the profile). This style kept magnifying the icon
    // under that stale position, so on the profile one main icon sat 18 % larger than the other, and
    // the touch that left the profile slid that magnification across the bar before the lens appeared.
    // Reported as "the bar first thinks I tapped Search, then Chats". So the magnification exists only
    // while the lens does (a main tab is selected) or while a finger is on the bar.
    const present = activeSlot.value >= 0 ? 1 : Math.min(1, pillLift.value / 0.3);
    const magnify = present * interpolate(
      distance,
      [0, falloff],
      [ICON_MAGNIFY_MAX, 0],
      Extrapolation.CLAMP,
    );
    // Combine magnify with the press-squish.
    return { transform: [{ scale: (1 + magnify) * pressScale.value }] };
  }, [buttonCenterX, pillBaseWidth, slotWidth]);
  return <Animated.View style={style}>{children}</Animated.View>;
});

const TabBarButton = React.memo(function TabBarButton({
  index,
  isFocused,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  routeName,
  label,
  activeColor,
  inactiveColor,
  pillX,
  pillStretchW,
  pillBaseWidth,
  slotWidth,
  activeSlot,
  pillLift,
}: TabBarButtonProps) {
  const iconName = ICON_NAMES[routeName] || 'ellipse';

  // Per-button press-squish — independent of the sliding lens. The lens only
  // exists on the ACTIVE tab, so the old lens-only squish "disappeared" when no
  // main tab was active (e.g. while the Profile capsule is focused). A local
  // scale on every button guarantees consistent press feedback always.
  const pressScale = useSharedValue(1);
  const handlePressIn = () => { pressScale.value = withSpring(0.86, PRESS_SPRING); onPressIn?.(); };
  const handlePressOut = () => { pressScale.value = withSpring(1, PRESS_SPRING); onPressOut?.(); };

  // Center x of THIS button's icon in the same coordinate space as `pillX`
  // (which is "x of the pill's left edge inside the bar container").
  const buttonCenterX = TAB_ROW_PADDING_H + (index + 0.5) * slotWidth;

  const color = isFocused ? activeColor : inactiveColor;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={styles.tabButton}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: isFocused }}
    >
      <MagnifyIcon
        pressScale={pressScale}
        pillX={pillX}
        pillStretchW={pillStretchW}
        pillBaseWidth={pillBaseWidth}
        buttonCenterX={buttonCenterX}
        slotWidth={slotWidth}
        activeSlot={activeSlot}
        pillLift={pillLift}
      >
        {routeName === 'messages' ? (
          /* Chats icon plus an unread badge. Both live here because this component is the only
             thing that renders the tab bar — see the note on ICON_NAMES. */
          <MessagesTabIconWithBadge color={color} iconName={iconName} />
        ) : (
          <Ionicons name={iconName} size={23} color={color} />
        )}
      </MagnifyIcon>
    </Pressable>
  );
});

/**
 * Messages tab content: the chats glyph with an unread badge.
 *
 * The count comes from `useNotificationsBadge`, which already existed, is already derived from the
 * cached notification feed against a last-seen watermark, and is already incremented by
 * `RealtimeAccountBridge` the moment a message arrives. Nothing was displaying it.
 *
 * Also a leaf component, for the same reason as the avatar above: the subscription must not re-render
 * the whole bar.
 */
const MessagesTabIconWithBadge = memo(function MessagesTabIconWithBadge({
  color,
  iconName,
}: {
  color: string;
  iconName: keyof typeof Ionicons.glyphMap;
}) {
  // Unread MESSAGES, not unread notifications.
  //
  // This first shipped reading `useNotificationsBadge.unread`, because that was the only unread
  // number that existed. It is the wrong number for this tab: it counts the notifications feed —
  // likes, follows, comments — so the badge on the chats icon would move when someone liked a post
  // and stay still when a message arrived. A count on the chats icon has to mean messages.
  //
  // `chatUnreadStore` now holds real per-conversation counts, so this sums those instead. Same
  // source as the badges on the rows inside, which means the tab total and the rows can never
  // disagree.
  // The total is the selection, so the icon re-renders only when the number on it changes, not on
  // every write to the map (a clear of an already-read chat, the read-time bookkeeping, a reconcile).
  const unread = useChatUnread((s) => totalChatUnread(s.counts));
  const label = unread > 99 ? '99+' : String(unread);
  // Explicit width per digit count: as an absolute child of a 22 pt box the pill was measured
  // against that box, so "99+" rendered as "9…" (seen on device).
  const badgeWidth = label.length <= 1 ? 16 : label.length === 2 ? 22 : 28;
  return (
    <View style={tabIconStyles.iconBox}>
      <Ionicons name={iconName} size={23} color={color} />
      {unread > 0 ? (
        // `pointerEvents: none` because the whole button is the touch target — a badge that
        // intercepted taps would put a dead spot in the middle of it.
        <View style={[tabIconStyles.badge, { width: badgeWidth, right: -(badgeWidth - 7) }]} pointerEvents="none">
          <RNText style={tabIconStyles.badgeText} allowFontScaling={false} numberOfLines={1}>
            {label}
          </RNText>
        </View>
      ) : null}
    </View>
  );
});

const tabIconStyles = StyleSheet.create({
  // Sized to the glyph so the badge can be positioned against a known box; the badge itself is
  // allowed to overflow it.
  iconBox: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  // `minWidth` with symmetric padding makes one digit a circle and two a pill without measuring.
  badge: {
    position: 'absolute',
    top: -6,
    right: -9,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', lineHeight: 13, includeFontPadding: false },

  // ── THE PROFILE EMOJI ─────────────────────────────────────────────────────
  //
  // Rendered as bare text rather than through `Avatar`, for two reasons that came straight from what
  // was on screen:
  //
  //   NO RING. `Avatar`'s `tint` draws a fill and a hairline border whose hue is HASHED from the
  //   name, and for this account the hash landed on red — reported as "there is some red outline
  //   around it, that should not be there". The ring is right in the chat list, where a row of
  //   avatars needs per-user separation from the background. In the tab bar the glyph sits alone
  //   inside a glass capsule that already provides the container, so a second container around it is
  //   just an artefact — and one whose colour we do not control.
  //
  //   BIGGER. `Avatar size="xs"` is a 24pt box holding a 13pt emoji, deliberately conservative to
  //   avoid clipping inside its circle. Next to the 22pt Feather glyphs on the other tabs that reads
  //   as noticeably small — "the icon should be a bit bigger". Without a circle to fit inside, the
  //   emoji can be sized to match its neighbours optically instead.
  //
  // 24pt against the neighbours' 22pt: an emoji's drawn ink is smaller than its em box, so matching
  // the numbers would look smaller, not equal.
  //
  // Centring needs all three of these together. `includeFontPadding: false` removes Android's extra
  // ascent/descent padding, which otherwise pushes the glyph down; an explicit `lineHeight` equal to
  // the box height gives the text a known height to centre within instead of a font-derived one; and
  // `textAlign: 'center'` handles the horizontal axis. Without the lineHeight the emoji sits low on
  // Android — reported as "it should be in the centre of the button".
  profileEmoji: {
    fontSize: 24,
    lineHeight: 28,
    height: 28,
    width: 30,
    textAlign: 'center',
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  ringCenter: { alignItems: 'center', justifyContent: 'center' },
});

// ─── Sliding Lens (translucent pill) ─────────────────────────────────────────
//
// The lens used to be a second `BlurView` (`systemThickMaterial*`) drawn on
// top of the bar's `systemChromeMaterial*` BlurView. Two stacked BlurViews on
// iOS = two `UIVisualEffectView`s that the GPU must re-rasterize whenever
// anything moves behind them. Crucially, this tab bar lives on the root
// `Stack` (see app/_layout.tsx) so it stays mounted underneath every
// `chat/[id]` slide-in — during the ~300 ms transition the lens BlurView was
// re-blending against the moving chat screen on every frame, draining
// frame-budget and showing up as the "lag the moment I open any chat" the
// user reported. Same cost during profile scroll: every render pass for the
// list contents had to also re-composite both BlurViews underneath.
//
// The lens is a translucent fill instead: one composition pass per frame instead of two. Since the
// clear-glass change the bar itself has no blur at all (see GlassBackdrop), and the lens is glisse's:
// a flat selection fill at rest and clear glass with a lit rim when lifted (see below).

const SlidingLens = React.memo(function SlidingLens({
  pillX,
  pillY,
  pillScale,
  pillStretchW,
  pillLift,
  everLifted,
  baseWidth,
  isDark,
  glassActive,
}: {
  pillX: SharedValue<number>;
  pillY: SharedValue<number>;
  pillScale: SharedValue<number>;
  pillStretchW: SharedValue<number>;
  /** 0 at rest, 1 while a finger is on the bar: glisse's "lift" (see LENS_GROW_X). */
  pillLift: SharedValue<number>;
  /** Sticky: false until the bar is first touched, so the lift layers write nothing before that. */
  everLifted: SharedValue<boolean>;
  baseWidth: number;
  isDark: boolean;
  glassActive: boolean;
}) {
  // ── The stretch is a TRANSFORM, not a width ─────────────────────────────────
  //
  // `pillStretchW` is written on every frame of a tab-bar drag and then released with
  // `withSpring`, so this style used to change `width` continuously through the drag AND
  // through the ~300 ms spring settle. A width change is a Yoga layout pass plus a Fabric
  // shadow-tree commit per frame; a transform is a compositor property the UI thread
  // applies without touching layout at all. This is the most-touched control in the app,
  // so it is the one place where that difference is worth the extra arithmetic.
  //
  // MATCHING THE OLD GEOMETRY EXACTLY
  //   Growing `width` extends the RIGHT edge only — the left edge is pinned by `left: 0`
  //   plus `translateX`. `scaleX` instead scales about the view's CENTRE, which would push
  //   the left edge outward by half the stretch. Adding `stretch / 2` to `translateX`
  //   cancels that, so the left edge stays put and the right edge extends by the full
  //   stretch: pixel-identical to the width version.
  //
  //   The translate is applied in the PARENT's coordinate space (RN composes the array as
  //   a matrix, so the scale does not multiply the translate), which is what makes the
  //   compensation a plain addition rather than a ratio.
  //
  //   `pillScale` (the press squish) still scales about the centre, unchanged — and when
  //   `pillStretchW` is 0, which is every state except an active drag, `scaleX` is exactly
  //   1 and this style is mathematically identical to the previous one.
  //   `width` IS NOT IN THIS STYLE — see the note below.
  //
  //   The LIFT (glisse) is two more factors about the same centre: while a finger is on the bar the
  //   lens grows by LENS_GROW_X x LENS_GROW_Y. Both are exactly 1 at rest (`pillLift` 0).
  const animStyle = useAnimatedStyle(() => {
    const stretch = pillStretchW.value;
    const lift = pillLift.value;
    // Guard the divide: `baseWidth` is 0 until the bar has been measured, and the pill is
    // gated on `slotWidth > 0` at the call site anyway.
    const stretchScaleX = baseWidth > 0 ? (baseWidth + stretch) / baseWidth : 1;
    const liftX = baseWidth > 0 ? 1 + (LENS_GROW_X / baseWidth) * lift : 1;
    return {
      transform: [
        { translateX: pillX.value + stretch / 2 },
        { translateY: pillY.value },
        { scale: pillScale.value },
        { scaleX: stretchScaleX * liftX },
        { scaleY: 1 + (LENS_GROW_Y / PILL_HEIGHT) * lift },
      ],
    };
  });

  // ── The lifted lens (glisse's tab bar, non-native path) ─────────────────────
  //
  // At rest the lens is glisse's selection: a flat fill (`--lg-selection`, white 0.145 on a dark
  // page, black 0.10 on a light one). Lifted it turns into clear glass: the fill fades to
  // `--lg-lens` (0.055 / 0.03) by half lift, and the lens's own rim lights up — glisse's
  // `selectionMaps` highlight, prerendered (assets/glass/lens-shine-*), whose red, green and blue
  // bands peak at slightly different depths, so the edge reads as glass catching light.
  //
  // Both styles return `{}` until the bar has been touched once (`everLifted`). Reanimated keeps
  // every prop a mapper has written and re-applies it on every commit of the app (the measured
  // account is in src/hooks/useMessageGestures.ts), so two always-writing layers would cost every
  // commit for a lens nobody has pressed. The static styles below hold the rest values. Once lifted
  // they keep writing: iOS does not revert a prop that a style stops sending.
  const restAlpha = isDark ? LENS_REST_ALPHA.dark : LENS_REST_ALPHA.light;
  const liftedAlpha = isDark ? LENS_LIFTED_ALPHA.dark : LENS_LIFTED_ALPHA.light;
  const fillStyle = useAnimatedStyle(() => {
    if (!everLifted.value) return {};
    const toLifted = Math.min(1, pillLift.value / 0.5);
    return { opacity: restAlpha + (liftedAlpha - restAlpha) * toLifted };
  });
  const shineStyle = useAnimatedStyle(() => {
    if (!everLifted.value) return {};
    return { opacity: Math.min(1, pillLift.value / 0.35) };
  });

  // ── `width` IS STATIC, SO IT MUST NOT LIVE IN THE WORKLET ────────────────────
  //
  // The refactor above moved the stretch from `width` onto `scaleX` precisely so this style
  // would stop touching layout every frame — and then left `width: baseWidth` behind in the
  // returned object. `baseWidth` is a plain prop captured by the closure; it cannot change
  // between frames. But Reanimated does not diff the returned object against the previous
  // one before handing it to `updateProps`, so a `width` was re-applied on every single
  // frame of every tab switch, which is exactly the layout pass the rewrite was meant to
  // eliminate. The comment above described the intended behaviour, not the actual behaviour.
  //
  // Reanimated's own performance guide is explicit on both halves of this:
  //   - keep only the styles that actually CHANGE inside `useAnimatedStyle`, and put the
  //     rest in a StyleSheet or an inline object;
  //   - non-layout props (transform/opacity) can take a fast update path, while
  //     layout-affecting props (width/height/top/left) require a layout recalculation on
  //     each frame.
  // A static `width` in an animated style is the worst of both: it pays the layout cost and
  // buys nothing, because the value is identical every time.
  //
  // Passing it as an inline object in the style array keeps the geometry byte-identical —
  // same value, same cascade position (before `animStyle`, which contributes only
  // `transform`, so there is nothing for the order to change) — while taking `width` out of
  // the per-frame path entirely. `baseWidth` changes only when the bar is re-measured, so
  // this is one commit per layout instead of one per frame.
  const staticWidthStyle = useMemo(() => ({ width: baseWidth }), [baseWidth]);

  // ── NO `opacity` IN THIS STYLE. EVER. ───────────────────────────────────────
  //
  // This used to end with `opacity: visible ? 1 : 0`, and the `NativeGlassView` below is a DIRECT
  // child of the view it was applied to. `expo-glass-effect` documents that a GlassView loses its
  // glass entirely when it or any parent has an opacity applied, because the alpha forces an
  // offscreen composition pass the native effect cannot survive (expo/expo#41024).
  //
  // The symptom was exactly what was reported about this bar: real liquid glass one moment, a flat
  // pill the next, seemingly at random. It was not random — the capsule spent every visit to the
  // Create and Profile tabs sitting at alpha 0, and coming back set the alpha to 1 on a view whose
  // native effect had already been discarded.
  //
  // `visible` was never an animation in the first place: it flips on tab change, in JS, in one
  // commit. So the honest expression of "not visible" is not to render it, which is now done at the
  // call site (`slotWidth > 0 && pillVisible`). A remount is also precisely what gives the glass a
  // clean composition pass to initialise into.
  //
  // Nothing visual is lost: a hard 0↔1 alpha flip looked identical to appearing.

  return (
    <Animated.View style={[styles.pill, staticWidthStyle, animStyle]} pointerEvents="none">
      {glassActive ? (
        // Real native liquid-glass selection capsule. It rides the SAME
        // animStyle transform (translateX/Y, scale, scaleX) as the fake-glass
        // path, so the existing pill-stretch animation drives a genuine glass
        // blob that stretches when switching tabs. `clear` keeps it light over
        // the glass backdrop. NOT interactive — `isInteractive` lensed/warped
        // the content and is removed everywhere; the stretch/scale here is
        // driven purely by the shared-value animStyle transform above.
        <NativeGlassView
          glassStyle="clear"
          colorScheme={isDark ? 'dark' : 'light'}
          style={[
            StyleSheet.absoluteFill,
            { borderRadius: PILL_HEIGHT / 2 },
          ]}
        />
      ) : (
        // glisse's lens, where native glass is not available. It replaces the earlier fake glass
        // (a top-reflection gradient, a bottom dim and a hairline contour), which glisse does not
        // have: at rest its selection is a flat fill, and the light is on the rim, only when lifted.
        <>
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              {
                borderRadius: PILL_HEIGHT / 2,
                backgroundColor: isDark ? '#FFFFFF' : '#000000',
                opacity: restAlpha,
              },
              fillStyle,
            ]}
          />
          <Animated.View style={[StyleSheet.absoluteFill, styles.lensShine, shineStyle]}>
            <Image
              source={isDark ? LENS_SHINE.dark : LENS_SHINE.light}
              style={StyleSheet.absoluteFill}
              resizeMode="stretch"
              fadeDuration={0}
              accessible={false}
            />
          </Animated.View>
        </>
      )}
    </Animated.View>
  );
});

// ─── Glass Backdrop & Reflection ─────────────────────────────────────────────

const GlassBackdrop = React.memo(function GlassBackdrop({
  isDark,
  interactive,
  radius,
  rim,
}: {
  isDark: boolean;
  interactive?: boolean;
  radius?: number;
  /** Which prerendered glisse rim this surface wears (see GlassRim). */
  rim: GlassRimShape;
}) {
  // Native iOS-26 liquid glass (`clear`) when the user has it enabled and the device
  // supports it; otherwise clear glass with glisse's lit rim (below).
  // The GlassView fully replaces the backdrop — when the toggle is off it is
  // never mounted, so there's zero residual cost.
  //
  // `radius` makes the glass round ITSELF. This matters for the Profile capsule:
  // it renders with `overflow: 'visible'` (so the interactive morph isn't
  // clipped), which means the parent no longer rounds the glass — without an
  // explicit borderRadius here the native glass would show as a SQUARE.
  const roundStyle = radius != null ? { borderRadius: radius } : null;
  // ── CLEAR GLASS: glisse's `<Glass>` at bend 1, dispersion 2, frost 0.5px, rim 1 ─────────────
  //
  // Asked for, with that code and a screenshot of it: this degree of transparency. That glass has no
  // tint (`background: none`) and a 0.5 px frost, i.e. the content behind shows through unchanged
  // except at the rim, which is lit white (rim 1). So the opaque body this used to have is gone:
  // `systemChromeMaterial` on iOS (a heavy frost; nothing behind could be made out) and the tonal
  // surface on Android. The bar's own bottom scrim still darkens what passes behind it.
  //
  // ── AND THE BEND: OUR OWN NATIVE GLASS (modules/san-glass) ──────────────────────────────────────
  //
  // The rest of that glass, bend 1 and dispersion 2, needs the pixels behind the view, which only native
  // code can read. `SanGlassView` does it with glisse's own lens: Metal on iPhone, an AGSL shader on
  // Android 13+. It is used INSTEAD of the system glass wherever it runs (the request: our own glass,
  // not Apple's). It draws only the rim band; the rim light (GlassRim) goes on top of it, as in glisse.
  // Where it cannot run (old binaries, Android before 13, Reduce Transparency, the glass setting off) the
  // surface is the clear glass with the lit rim, as before.
  const customGlass = useCustomGlassActive();
  const fallback = (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {customGlass ? (
        <SanGlassView
          style={[StyleSheet.absoluteFill, roundStyle]}
          cornerRadius={radius ?? 0}
          bend={GLASS_BEND}
          dispersion={GLASS_DISPERSION}
          frost={GLASS_FROST}
          saturation={GLASS_SATURATION}
          // "Slightly darkened", as every other surface of our glass now is (SanGlassSurface.tsx). Only
          // binaries whose glass takes a tint get it; the rim stays the prerendered GlassRim on top.
          tintColor={GLASS_SURFACES_CAPABLE ? glassLook('clear', isDark).tintColor : undefined}
        />
      ) : null}
      <GlassRim shape={rim} />
    </View>
  );
  if (customGlass) return fallback;
  return (
    <GlassSurface
      style={[StyleSheet.absoluteFill, roundStyle]}
      // `clear`, not `regular`: the transparent variant, matching the glass that was asked for.
      glassStyle="clear"
      // Only the detached Profile capsule passes `interactive` — it makes the
      // genuine liquid glass morph OUTWARD on touch. The main bar never passes
      // it (its lens/gesture system owns the touch feel). When glass is OFF,
      // GlassSurface renders the fallback and this flag is ignored.
      isInteractive={interactive}
      colorScheme={isDark ? 'dark' : 'light'}
      fallback={fallback}
    />
  );
});



// ─── Profile Capsule (detached, standalone glass button) ─────────────────────
//
// The Profile tab is no longer part of the main bar's tab row. It's a separate
// rounded capsule floating to the RIGHT of the main bar with its own glass
// backdrop, border and shadow. It is NOT part of the draggable-lens system —
// it's a plain tappable button that navigates to the profile route and shows
// an active state (accent-colored icon + subtle active fill) when focused.

const ProfileCapsule = React.memo(function ProfileCapsule({
  isFocused,
  onPress,
  onLongPress,
  isDark,
  glassActive,
  activeColor,
  inactiveColor,
  marginBottom,
}: {
  isFocused: boolean;
  onPress: () => void;
  onLongPress: () => void;
  isDark: boolean;
  glassActive: boolean;
  activeColor: string;
  inactiveColor: string;
  marginBottom: number;
}) {
  const color = isFocused ? activeColor : inactiveColor;
  // Press-squish — mirrors the main bar's pill press feel so the detached
  // profile button has the same tactile response. UI-thread shared value.
  const pressScale = useSharedValue(1);
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: pressScale.value }] }));
  // Subtle active background — only when focused, and only when we're NOT on
  // real native glass (the genuine glass supplies its own selection feel, so
  // a painted fill on top would look "combined" like the lens did).
  const activeBg =
    isFocused && !glassActive
      ? isDark
        ? 'rgba(255,255,255,0.10)'
        : 'rgba(255,255,255,0.45)'
      : 'transparent';

  return (
    <Animated.View
      style={[
        styles.profileCapsule,
        {
          marginBottom,
          borderColor: glassActive
            ? 'transparent'
            : isDark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.5)',
          shadowColor: isDark ? '#000' : 'rgba(0,0,0,0.15)',
        },
        // When real glass is active, DON'T clip the capsule — clipping would
        // kill the outward liquid morph of the interactive glass below.
        glassActive ? { overflow: 'visible' } : CLEAR_GLASS_NO_SHADOW,
        pressStyle,
      ]}
    >
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        // Opens the QR / Settings dial; a little quicker than the 500 ms default.
        delayLongPress={350}
        onPressIn={() => { pressScale.value = withSpring(PRESS_SCALE, PRESS_SPRING); }}
        onPressOut={() => { pressScale.value = withSpring(1, PRESS_SPRING); }}
        accessibilityRole="button"
        accessibilityLabel="Profile"
        accessibilityState={{ selected: isFocused }}
        style={styles.profileInner}
      >
        {/* Same glass stack as the main bar so both capsules match: native
            liquid glass when enabled, BlurView/gradient fallback otherwise.
            `interactive` makes the genuine glass morph OUTWARD on touch — only
            the detached Profile capsule opts in (the main bar never does). */}
        <GlassBackdrop isDark={isDark} interactive radius={(TAB_BUTTON_HEIGHT + 2 * TAB_ROW_PADDING_V) / 2} rim="capsule" />
        {/* Active selection fill sits above the glass but below the icon. */}
        {activeBg !== 'transparent' && (
          <View
            style={[StyleSheet.absoluteFill, { backgroundColor: activeBg }]}
            pointerEvents="none"
          />
        )}
        {/* THE ACCOUNT'S AVATAR — and THIS is the profile button that exists.
   
            Third time reported as "the emoji still is not showing". My first attempt edited
            `tabBarIcon` in _layout.tsx (never read — see the note at ICON_NAMES). My second put the
            avatar in `TabBarButton`'s `routeName === 'profile'` branch, which is UNREACHABLE:
            `mainRoutes` is built by filtering the profile route OUT (see the split below), so
            `TabBarButton` is never handed 'profile'. The profile button is THIS detached capsule.
   
            An avatar here rather than a person glyph: the account's emoji inside `Avatar`'s tinted
            circle, hue hashed from the name, so the same identity is the same colour here, in the
            chat list and in the feed. Falls back to the Ionicons glyph when the account has no emoji
            so a profile that never picked one still looks deliberate. */}
        <ProfileCapsuleAvatar fallbackColor={color} ringColor={activeColor} />
      </Pressable>
    </Animated.View>
  );
});

/**
 * The avatar shown in the detached profile capsule.
 *
 * Its own leaf component so the auth-store subscription does not sit in `ProfileCapsule`.
 * `ProfileCapsule` is `React.memo`'d and receives hoisted stable handlers precisely so it does not
 * re-render; subscribing there would defeat that on every watched auth change. The tab bar is
 * mounted on the ROOT stack, so it stays alive under every screen and a needless re-render here is
 * a needless re-render everywhere.
 */
const ProfileCapsuleAvatar = memo(function ProfileCapsuleAvatar({ fallbackColor, ringColor }: { fallbackColor: string; ringColor: string }) {
  const emoji = useAuthStore((s) => s.user?.emoji);
  const { isDownloading, downloadProgress, isUpdatePending } = useUpdates();
  // ── A DOWNLOAD THAT FINISHED BEFORE THE TAB BAR APPEARED ──────────────────────────────────────────
  //
  // Reported: the ring "seems to have disappeared". The download at launch runs while the splash and
  // the session restore are up, and when it is done before this mounts, `isDownloading` is never true
  // here and the ring never showed. `isUpdatePending` at mount means exactly that case: an update
  // downloaded at an earlier launch is the one running now, so a pending one came down in this launch.
  // The ring then starts full, holds a moment so it can be seen, and fades back to the emoji; the
  // update applies on the next start either way.
  const [doneAtMount] = useState(!isDownloading && isUpdatePending);
  const [ringMounted, setRingMounted] = useState(isDownloading || doneAtMount);
  // 0 = the account's emoji, 1 = the download arrow and ring.
  const shown = useSharedValue(isDownloading || doneAtMount ? 1 : 0);
  const frac = useSharedValue(doneAtMount ? 1 : 0);
  const spin = useSharedValue(0);
  // iOS does not report progress for the download it starts by itself at launch (only for
  // `fetchUpdateAsync`), so an unknown progress draws a fixed arc that just turns.
  const known = typeof downloadProgress === 'number' && downloadProgress > 0.001;

  useEffect(() => {
    if (isDownloading) {
      setRingMounted(true);
      shown.value = withTiming(1, { duration: 240 });
      return;
    }
    // Done or failed. A finished download closes the ring first, then everything fades back to the
    // emoji. Nothing reloads: the update is applied on the next cold start (checkAutomatically ON_LOAD).
    const unmount = () => setRingMounted(false);
    if (isUpdatePending) frac.value = withTiming(1, { duration: 280 });
    const hold = doneAtMount ? 1600 : isUpdatePending ? 340 : 0;
    shown.value = withDelay(hold, withTiming(0, { duration: 420 }, (finished) => {
      if (finished) runOnJS(unmount)();
    }));
  }, [isDownloading, isUpdatePending, doneAtMount, shown, frac]);

  useEffect(() => {
    if (!isDownloading) return;
    frac.value = withTiming(known ? Math.max(0.06, downloadProgress as number) : 0.28, { duration: 260 });
  }, [isDownloading, known, downloadProgress, frac]);

  useEffect(() => {
    if (!ringMounted) return;
    spin.value = withRepeat(withTiming(spin.value + 1, { duration: 1300, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(spin);
  }, [ringMounted, spin]);

  const glyphStyle = useAnimatedStyle(() => ({
    opacity: 1 - shown.value,
    transform: [{ scale: 1 - 0.3 * shown.value }],
  }));
  const arrowStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * -8 }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ rotate: `${-90 + spin.value * 360}deg` }],
  }));
  const arcProps = useAnimatedProps(() => ({ strokeDashoffset: RING_LEN * (1 - frac.value) }));

  const glyph = emoji ? (
    <RNText
      style={tabIconStyles.profileEmoji}
      allowFontScaling={false}
      numberOfLines={1}
      // The tab already announces itself as "Profile"; the glyph is decoration on top of that, and
      // a screen reader spelling out an emoji name here would just be noise.
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      {emoji}
    </RNText>
  ) : (
    <Ionicons name="person" size={23} color={fallbackColor} />
  );
  if (!ringMounted) return glyph;
  return (
    <>
      <Animated.View style={glyphStyle}>{glyph}</Animated.View>
      {/* Siblings of the glass, never its ancestors, so their alpha cannot switch the glass off. */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, tabIconStyles.ringCenter, arrowStyle]}>
        <Feather name="arrow-down" size={22} color={ringColor} />
      </Animated.View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, ringStyle]}>
        <Svg width="100%" height="100%" viewBox={`0 0 ${RING_BOX} ${RING_BOX}`}>
          <Circle cx={RING_BOX / 2} cy={RING_BOX / 2} r={RING_R} stroke={ringColor} strokeOpacity={0.2} strokeWidth={RING_STROKE} fill="none" />
          <AnimatedCircle
            cx={RING_BOX / 2}
            cy={RING_BOX / 2}
            r={RING_R}
            stroke={ringColor}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={`${RING_LEN} ${RING_LEN}`}
            fill="none"
            animatedProps={arcProps}
          />
        </Svg>
      </Animated.View>
    </>
  );
});

// OTA download ring around the profile capsule, drawn just inside its edge so the capsule's clip
// (when glass is off) never cuts the stroke.
const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const RING_BOX = PROFILE_CAPSULE_WIDTH;
const RING_STROKE = 2.5;
const RING_R = RING_BOX / 2 - RING_STROKE / 2 - 1.5;
const RING_LEN = 2 * Math.PI * RING_R;

// ─── Profile quick dial (QR + Settings) ──────────────────────────────────────
//
// The own profile no longer carries QR / Settings buttons in its header. Double-tap or long-press
// the profile capsule and the two rise out of it, spinning one turn as they go; tap either, tap the
// capsule again, or tap anywhere else to put them away.
//
// Transforms only — no opacity anywhere in the chain. A GlassView with an alpha below 1 on itself or
// any ancestor stops rendering its glass (expo/expo#41024), which is why the buttons start hidden
// BEHIND the capsule (the dial renders before the row) instead of fading in.
//
// The dial is laid out in the wrapper's flow, above the row, rather than absolutely positioned over
// it: Android does not deliver touches to a child outside its parent's bounds, so the wrapper has to
// contain the buttons. Mounted only while open or closing; while closed an empty, untouchable view
// of the same height (`dialStyles.room`) holds its place, so the wrapper never changes height.

const DIAL_BUTTON = 50;
const DIAL_GAP = 10;
const DIAL_SPRING = { damping: 14, stiffness: 170, mass: 0.8 };
const DIAL_CLOSE = { duration: 200, easing: Easing.in(Easing.cubic) };
// From the capsule's centre to each button's resting centre.
const DIAL_QR_TRAVEL = DIAL_GAP + DIAL_BUTTON / 2 + TAB_BAR_INNER_HEIGHT / 2;
const DIAL_SETTINGS_TRAVEL = DIAL_QR_TRAVEL + DIAL_BUTTON + DIAL_GAP;
const DIAL_TRACK_WIDTH = MAIN_CAPSULE_WIDTH + BAR_GAP + PROFILE_CAPSULE_WIDTH;

const DialButton = memo(function DialButton({
  progress,
  travel,
  isDark,
  glassActive,
  label,
  onPress,
  children,
}: {
  progress: SharedValue<number>;
  travel: number;
  isDark: boolean;
  glassActive: boolean;
  label: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const style = useAnimatedStyle(() => {
    const v = progress.value;
    return {
      transform: [
        { translateY: (1 - v) * travel },
        { rotate: `${(1 - v) * -360}deg` },
        { scale: 0.3 + 0.7 * v },
      ],
    };
  });
  return (
    <Animated.View
      style={[
        dialStyles.button,
        {
          borderColor: glassActive ? 'transparent' : isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)',
          shadowColor: isDark ? '#000' : 'rgba(0,0,0,0.18)',
        },
        glassActive ? { overflow: 'visible' } : CLEAR_GLASS_NO_SHADOW,
        style,
      ]}
    >
      <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel={label} style={dialStyles.inner}>
        <GlassBackdrop isDark={isDark} interactive radius={DIAL_BUTTON / 2} rim="dial" />
        {children}
      </Pressable>
    </Animated.View>
  );
});

const ProfileQuickDial = memo(function ProfileQuickDial({
  open,
  isDark,
  glassActive,
  iconColor,
  qrLabel,
  settingsLabel,
  onQR,
  onSettings,
  onClosed,
}: {
  open: boolean;
  isDark: boolean;
  glassActive: boolean;
  iconColor: string;
  qrLabel: string;
  settingsLabel: string;
  onQR: () => void;
  onSettings: () => void;
  onClosed: () => void;
}) {
  const qr = useSharedValue(0);
  const settings = useSharedValue(0);
  useEffect(() => {
    if (open) {
      qr.value = withSpring(1, DIAL_SPRING);
      settings.value = withDelay(55, withSpring(1, DIAL_SPRING));
    } else {
      settings.value = withTiming(0, DIAL_CLOSE);
      // Interrupted by a re-open → `done` is false and the dial stays mounted.
      qr.value = withDelay(40, withTiming(0, DIAL_CLOSE, (done) => {
        if (done) runOnJS(onClosed)();
      }));
    }
  }, [open, qr, settings, onClosed]);

  return (
    <View style={dialStyles.track} pointerEvents="box-none">
      <View style={dialStyles.column} pointerEvents="box-none">
        <DialButton progress={settings} travel={DIAL_SETTINGS_TRAVEL} isDark={isDark} glassActive={glassActive} label={settingsLabel} onPress={onSettings}>
          <Feather name="settings" size={21} color={iconColor} />
        </DialButton>
        <View style={{ height: DIAL_GAP }} pointerEvents="none" />
        <DialButton progress={qr} travel={DIAL_QR_TRAVEL} isDark={isDark} glassActive={glassActive} label={qrLabel} onPress={onQR}>
          <FontAwesome5 name="qrcode" size={19} color={iconColor} />
        </DialButton>
        <View style={{ height: DIAL_GAP }} pointerEvents="none" />
      </View>
    </View>
  );
});

const dialStyles = StyleSheet.create({
  // Same width and centring as the row below, so the column lands exactly over the capsule.
  track: { width: DIAL_TRACK_WIDTH, alignSelf: 'center', alignItems: 'flex-end' },
  // The dial's height while it is closed: its column is two buttons, each with a gap below it.
  room: { height: 2 * (DIAL_BUTTON + DIAL_GAP) },
  column: { width: PROFILE_CAPSULE_WIDTH, alignItems: 'center' },
  button: {
    width: DIAL_BUTTON,
    height: DIAL_BUTTON,
    borderRadius: DIAL_BUTTON / 2,
    borderWidth: 0.5,
    overflow: 'hidden',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 6,
  },
  inner: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});

// ─── Main Tab Bar ────────────────────────────────────────────────────────────

export const CustomTabBar = React.memo(function CustomTabBar({
  state,
  navigation,
}: BottomTabBarProps) {
  const theme = useTheme();
  const isDark = theme.isDark;
  // Real native liquid glass on the bar? Drives whether we drop our fake-glass
  // overlay layers (top reflection, lens decoration) so the genuine glass
  // isn't muddied by them.
  // Our own glass (modules/san-glass) wins over the system's wherever it can run, as asked: then every
  // surface here takes its non-system path (JS lens, borders, clipping) and GlassBackdrop draws ours.
  const customGlass = useCustomGlassActive();
  const glassActive = useLiquidGlassActive() && !customGlass;
  // Bottom safe-area inset = height of the Android system navigation bar
  // (or the iOS home-indicator). Under edge-to-edge the app draws behind
  // that bar, so without this the floating pill would sit partially BEHIND
  // the system back/home/recents buttons. Adding the inset lifts the bar so
  // it always floats ABOVE the system nav bar on every device.
  const insets = useSafeAreaInsets();
  // Theme background for the bottom fade — mirrors the home header's
  // top fade so feed content dissolves into the background under the bar.
  const bgColor = theme.colors.background.primary;
  // ── Bottom scrim ────────────────────────────────────────────────────────────
  //
  // The fade behind the floating bar used to top out at `bgColor + 'D9'` (85 %), so
  // list content stayed faintly visible through the strip the bar sits on and the
  // scrim read as weak. It now reaches full opacity at the bottom edge, which is what
  // both iOS and Android do behind a bottom bar: content is occluded, not tinted.
  //
  // Single shared definition — see src/theme/scrim.ts. Inline per-screen stops are
  // what let the scrims drift apart and left some screens with none at all.
  const bottomScrim = bottomScrimColors(theme.isDark, bgColor);

  // ─── Split the routes: 4 main tabs vs the detached profile tab ───────────
  //
  // Profile is found by NAME (not a hardcoded index) so a future reorder of
  // the <Tabs.Screen> declarations can't silently break this. `mainRoutes`
  // are the 4 tabs rendered inside the main capsule, IN ORDER, and their
  // array index IS their lens slot index (0..3). `profileRoute` is rendered
  // in the standalone capsule on the right.
  const { mainRoutes, profileRoute } = useMemo(() => {
    const main: typeof state.routes = [];
    let profile: (typeof state.routes)[number] | undefined;
    for (const r of state.routes) {
      if (r.name === 'profile') profile = r;
      // `index` is a hidden redirect-to-Messages route (the group's default leaf),
      // never a tab. Excluded here so it can never render a ghost button, no matter
      // how `href: null` is handled by the installed expo-router version.
      else if (r.name !== 'index') main.push(r);
    }
    return { mainRoutes: main, profileRoute: profile };
  }, [state.routes]);
  // The slot width is `bar / TAB_COUNT`, so a route added to (or removed from) the tabs layout
  // without updating TAB_COUNT would draw buttons and the lens on different grids.
  if (__DEV__ && mainRoutes.length !== TAB_COUNT) {
    console.warn(`[CustomTabBar] ${mainRoutes.length} main tabs but TAB_COUNT is ${TAB_COUNT}.`);
  }

  // Currently-focused route (in the full routes array).
  //
  // ── `index` COUNTS AS THE CHAT LIST ───────────────────────────────────────
  //
  // Reported: after killing the app and opening it again, the bar first shows Search as the selected
  // tab and then jumps to Chats. A cold start opens "/", which is the hidden `index` route; its
  // <Redirect> only moves to `messages` after the first commit (expo-router runs it in a focus
  // effect). For that commit no main tab was focused, the lens was not mounted, and `pillX` still
  // held its initial 0, the Search slot, so the lens appeared there and was then snapped across.
  // `index` exists only to land on the chat list, so the bar treats it as the chat list from the
  // first frame, and the lens starts at that slot (see `pillX` below).
  const focusedRoute =
    state.routes[state.index]?.name === 'index'
      ? state.routes.find((r) => r.name === 'messages') ?? state.routes[state.index]
      : state.routes[state.index];
  const isProfileFocused = focusedRoute?.name === 'profile';
  // Active slot WITHIN the main bar (0..3), or -1 when profile is focused.
  // All pill/lens positioning keys off this — never off state.index — so the
  // slot math can never index out of the 4-slot range when profile is active.
  const activeMainSlot = useMemo(
    () =>
      isProfileFocused
        ? -1
        : mainRoutes.findIndex((r) => r.key === focusedRoute?.key),
    [mainRoutes, focusedRoute, isProfileFocused]
  );

  const [slotWidth, setSlotWidth] = useState(lastSlotWidth);
  const hasMounted = useRef(false);

  // Animated state — all on UI thread
  // Starts at the active slot, not at 0 (the Search slot): see the note on `focusedRoute`.
  const pillX = useSharedValue(
    TAB_ROW_PADDING_H + Math.max(0, activeMainSlot) * (slotWidth > 0 ? slotWidth : TAB_SLOT_WIDTH) + PILL_INSET_X,
  );
  const pillY = useSharedValue(0);
  const pillScale = useSharedValue(1);
  const pillStretchW = useSharedValue(0);
  // glisse's lift (see LIFT_SPRING): 1 while a finger is on the bar.
  const pillLift = useSharedValue(0);
  // Sticky, set by the first touch: until then the lift layers write nothing (see SlidingLens).
  const everLifted = useSharedValue(false);
  // Where the finger is along the bar, for the glow.
  const touchX = useSharedValue(0);
  // Whether the current touch became a drag (the pan activated). A tap is left to the Pressable.
  const dragged = useSharedValue(false);

  // SharedValue mirrors of JS state — safe to read inside worklets without TDZ surprises.
  // `activeSlotSV` holds the active MAIN-bar slot (0..3) or -1 when profile is
  // focused, so worklets never reference an out-of-range slot.
  const activeSlotSV = useSharedValue(activeMainSlot);
  const slotWidthSV = useSharedValue(0);
  const dragAnchorSlot = useSharedValue(activeMainSlot < 0 ? 0 : activeMainSlot);
  const releaseSlot = useSharedValue(activeMainSlot < 0 ? 0 : activeMainSlot);

  // Keep shared mirror in sync with React state
  useEffect(() => {
    activeSlotSV.value = activeMainSlot;
  }, [activeMainSlot, activeSlotSV]);

  useEffect(() => {
    slotWidthSV.value = slotWidth;
  }, [slotWidth, slotWidthSV]);

  // Convert standard slot index → pill X (relative to the container's border edge).
  const slotToX = useCallback(
    (i: number) => TAB_ROW_PADDING_H + i * slotWidth + PILL_INSET_X,
    [slotWidth]
  );

  // Initial position + react to tab changes.
  // Only the 4 main tabs drive the pill. When profile is focused
  // (activeMainSlot === -1) we leave the pill where it is (it's hidden via
  // `pillVisible` anyway) and DON'T try to position it at an out-of-range
  // slot. Anchors are clamped to a valid slot so a subsequent drag starts sane.
  useEffect(() => {
    if (slotWidth === 0) return;
    const safeSlot = activeMainSlot < 0 ? 0 : activeMainSlot;
    dragAnchorSlot.value = safeSlot;
    releaseSlot.value = safeSlot;
    if (activeMainSlot < 0) {
      // Profile focused — pill is hidden; skip repositioning entirely.
      //
      // ── BUT DROP THE FIRST-POSITION LATCH ON THE WAY OUT ────────────────────
      //
      // Reported as: open the app, go to the profile, then tap the chat list — and the pill appears on
      // the HOME icon and travels across the bar to the chat list.
      //
      // That is this branch. Leaving the pill's position alone is correct in itself, but the position it
      // is left at is the last MAIN slot the user was on, and `pillX` is a shared value owned by this
      // component, so it survives the lens being unmounted (`slotWidth > 0 && pillVisible && ...` at the
      // render site) and comes back holding that stale slot. Choosing a main tab again then remounts the
      // lens at the stale slot and springs it to the new one — the travel the user is describing. The
      // note above assumed "it's hidden via `pillVisible` anyway" made the stale position harmless; it
      // hides the pill, not where the pill will reappear.
      //
      // Clearing the latch makes the next positioning take the `!hasMounted` branch below, which SNAPS
      // instead of springing. That is the same treatment the very first positioning gets, and for the
      // same reason: there is no previous on-screen position to animate from, because the lens was not
      // on screen.
      //
      // Honest about what this does not fix: the lens still mounts for a single frame at the stale slot
      // before the effect snaps it, because effects run after the commit. One frame is not the reported
      // symptom and removing it means gating the mount on the position being current, which adds a
      // render per tab switch and can leave the pill unmounted if the ordering is ever wrong — not a
      // trade worth making blind on a component whose drag choreography is this involved.
      hasMounted.current = false;
      return;
    }
    const target = slotToX(activeMainSlot);
    if (!hasMounted.current) {
      pillX.value = target;
      hasMounted.current = true;
    } else {
      // glisse's settle spring, the same one the press and the drag release use, so a tap that is
      // already gliding the lens to this tab is not restarted on a bouncier curve.
      pillX.value = withSpring(target, LENS_X_SPRING);
    }
    pillY.value = withSpring(0, PILL_SPRING);
    pillStretchW.value = withSpring(0, PILL_SPRING);
    pillScale.value = withSpring(1, PRESS_SPRING);
  }, [
    activeMainSlot,
    slotWidth,
    slotToX,
    pillX,
    pillY,
    pillStretchW,
    pillScale,
    dragAnchorSlot,
    releaseSlot,
  ]);

  const onBarLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const w = e.nativeEvent.layout.width;
      const sw = (w - 2 * TAB_ROW_PADDING_H) / TAB_COUNT;
      if (sw > 0) lastSlotWidth = sw; // cache for the next (re)mount
      if (Math.abs(sw - slotWidth) > 0.5) setSlotWidth(sw);
    },
    [slotWidth]
  );

  // Re-assert the lens position whenever the TABS group regains focus — e.g.
  // after a root-stack screen pushed over the tabs (Settings, Comments, a
  // profile, etc.) is popped. react-native-screens freezes the backgrounded
  // tabs; on unfreeze the positioning `useEffect` below doesn't necessarily
  // re-run (its deps may not have changed), which left the lens stale/hidden
  // until an unrelated navigation nudged it. This guarantees it snaps back.
  useFocusEffect(
    useCallback(() => {
      if (slotWidth > 0 && activeMainSlot >= 0) {
        pillX.value = withSpring(slotToX(activeMainSlot), LENS_X_SPRING);
        pillY.value = withSpring(0, PILL_SPRING);
        pillStretchW.value = withSpring(0, PILL_SPRING);
        pillScale.value = withSpring(1, PRESS_SPRING);
        pillLift.value = withSpring(0, LIFT_SPRING);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [slotWidth, activeMainSlot, slotToX])
  );

  // ── The press itself is the pan's: it lifts the lens onto the touched tab (glisse) ─────────
  //
  // The pan's `onBegin` runs on the UI thread on touch-down, for taps as well as drags, and moves the
  // lens to the tab under the finger. A tap then switches tabs through the Pressable, and the lens is
  // already there. A press that does NOT switch (a long press on another tab) would leave the lens on
  // the wrong tab, so after every press-out the lens is sent back to the selected tab once the switch
  // has had time to happen. After a tap that switched, that is where it already is; during a drag
  // (the Pressable is cancelled when the pan activates) it is skipped.
  const activeSlotRef = useRef(activeMainSlot);
  const draggingRef = useRef(false);
  const returnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    activeSlotRef.current = activeMainSlot;
  }, [activeMainSlot]);
  useEffect(
    () => () => {
      if (returnTimer.current) clearTimeout(returnTimer.current);
    },
    []
  );
  const setDragging = useCallback((on: boolean) => {
    draggingRef.current = on;
  }, []);
  const onTabPressIn = useCallback((_slot: number) => {
    if (returnTimer.current) clearTimeout(returnTimer.current);
    returnTimer.current = null;
  }, []);
  const onTabPressOut = useCallback(() => {
    if (returnTimer.current) clearTimeout(returnTimer.current);
    returnTimer.current = setTimeout(() => {
      returnTimer.current = null;
      const active = activeSlotRef.current;
      if (draggingRef.current || active < 0 || slotWidth <= 0) return;
      pillX.value = withSpring(slotToX(active), LENS_X_SPRING);
    }, LENS_RETURN_MS);
  }, [pillX, slotToX, slotWidth]);

  const handleTabPress = useCallback(
    (route: { key: string; name: string }, isFocused: boolean) => {
      triggerHaptic('light');
      const event = navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });
      if (!isFocused && !event.defaultPrevented) navigation.navigate(route.name);
    },
    [navigation]
  );

  // Stable handlers for the detached Profile capsule. Hoisting these out of
  // the JSX (where they were inline arrows) keeps their identity steady across
  // renders so the memoized ProfileCapsule isn't re-rendered by fresh closures.
  // ── Profile quick dial state ─────────────────────────────────────────────
  // `dialOpen` drives the animation; `dialMounted` keeps the dial alive through its close animation.
  // The ref mirrors `dialOpen` so the press handlers stay stable (ProfileCapsule is memoised).
  const t = useT();
  const [dialOpen, setDialOpen] = useState(false);
  const [dialMounted, setDialMounted] = useState(false);
  const dialOpenRef = useRef(false);
  const dialOpenedAtRef = useRef(0);
  const lastProfileTapRef = useRef(0);
  const openDial = useCallback(() => {
    dialOpenRef.current = true;
    dialOpenedAtRef.current = Date.now();
    triggerHaptic('medium');
    setDialMounted(true);
    setDialOpen(true);
  }, []);
  const closeDial = useCallback(() => {
    if (!dialOpenRef.current) return;
    dialOpenRef.current = false;
    setDialOpen(false);
  }, []);
  const onDialClosed = useCallback(() => {
    if (!dialOpenRef.current) setDialMounted(false);
  }, []);
  // The QR screen is the root-level one (src/components/profile/ProfileQrHost.tsx), the same for your
  // own profile and anyone else's.
  const onDialQR = useCallback(() => {
    closeDial();
    triggerHaptic('light');
    const me = useAuthStore.getState().user;
    if (me?.id) openProfileQr({ id: me.id, username: me.username, displayName: me.displayName, emoji: me.emoji });
  }, [closeDial]);
  const onDialSettings = useCallback(() => {
    closeDial();
    triggerHaptic('light');
    router.push('/settings');
  }, [closeDial]);
  // Any tab change puts the dial away. The grace period covers a double-tap from another tab: the
  // first tap navigates, and its re-render may land just after the second tap opened the dial.
  const focusedKey = focusedRoute?.key;
  useEffect(() => {
    if (dialOpenRef.current && Date.now() - dialOpenedAtRef.current > 450) closeDial();
  }, [focusedKey, closeDial]);

  // Single tap navigates immediately, exactly as before — waiting to rule out a second tap would
  // make every profile-tab switch feel late. A second tap within 320 ms opens the dial; a tap while
  // it is open closes it. Long-press opens it too.
  const handleProfilePress = useCallback(() => {
    if (dialOpenRef.current) {
      closeDial();
      return;
    }
    const now = Date.now();
    if (now - lastProfileTapRef.current < 320) {
      lastProfileTapRef.current = 0;
      openDial();
      return;
    }
    lastProfileTapRef.current = now;
    if (profileRoute) handleTabPress(profileRoute, isProfileFocused);
  }, [handleTabPress, profileRoute, isProfileFocused, openDial, closeDial]);
  const handleProfileLongPress = useCallback(() => {
    if (dialOpenRef.current) closeDial();
    else openDial();
  }, [openDial, closeDial]);

  // ─── JS-thread navigation triggered from the gesture (declared BEFORE pan
  //     so the worklet captures a defined function and not a TDZ binding). ─
  //     `slotIdx` is a MAIN-bar slot (0..3) → maps into `mainRoutes`, which
  //     never contains the profile route, so a drag can never land on profile.
  const navigateOnRelease = useCallback(
    (slotIdx: number) => {
      try {
        const route = mainRoutes[slotIdx];
        if (!route) return;
        const event = navigation.emit({
          type: 'tabPress',
          target: route.key,
          canPreventDefault: true,
        });
        if (event.defaultPrevented) return;
        triggerHaptic('light');
        navigation.navigate(route.name);
      } catch {
        // Defensive — never crash the gesture from a JS error
      }
    },
    [mainRoutes, navigation]
  );

  // ─── Build pan gesture — uses ONLY shared values inside worklets ───────
  const pan = useMemo(() => {
    return Gesture.Pan()
      .minDistance(PAN_MIN_DISTANCE)
      .onBegin((e) => {
        'worklet';
        const sw = slotWidthSV.value;
        if (sw <= 0) return;
        // glisse: touch-down lifts the lens onto the tab under the finger, and a drag then starts
        // from there. (It used to start from the selected tab wherever the finger was, and the
        // lens shrank to PRESS_SCALE.) Clamped, so a touch on the row's padding picks the end slot.
        const touched = Math.max(0, Math.min(TAB_COUNT - 1, Math.floor((e.x - TAB_ROW_PADDING_H) / sw)));
        dragAnchorSlot.value = touched;
        releaseSlot.value = touched;
        dragged.value = false;
        touchX.value = e.x;
        everLifted.value = true;
        // While the profile is focused there is no lens on screen to glide from, and `pillX` holds a
        // stale slot (see `MagnifyIcon`). Springing from it slid the magnification from that slot to
        // the touched one, which read as the bar selecting Search first. Jump straight to the tab
        // under the finger instead; on a main tab the lens still glides as before.
        const touchedX = TAB_ROW_PADDING_H + touched * sw + PILL_INSET_X;
        pillX.value = activeSlotSV.value < 0 ? touchedX : withSpring(touchedX, LENS_X_SPRING);
        pillLift.value = withSpring(1, LIFT_SPRING);
      })
      .onStart(() => {
        'worklet';
        dragged.value = true;
        runOnJS(setDragging)(true);
      })
      .onUpdate((e) => {
        'worklet';
        const sw = slotWidthSV.value;
        if (sw <= 0) return;

        // 1) Pill follows finger horizontally 1:1, anchored at the slot the drag started from
        const anchorX = TAB_ROW_PADDING_H + dragAnchorSlot.value * sw + PILL_INSET_X;
        pillX.value = anchorX + e.translationX;
        touchX.value = e.x;

        // 2) Vertical wobble — small, capped, so pill never leaves the bar
        const dy = e.translationY * TRANSLATE_Y_FACTOR;
        pillY.value = Math.max(-TRANSLATE_Y_MAX, Math.min(TRANSLATE_Y_MAX, dy));

        // 3) Width stretch in proportion to horizontal motion
        pillStretchW.value = Math.min(
          STRETCH_X_MAX,
          Math.abs(e.translationX) * STRETCH_X_FACTOR
        );

        // 4) Track which slot the finger is currently over — used at release time only
        const fingerXInRow = e.x - TAB_ROW_PADDING_H;
        const fingerSlotF = fingerXInRow / sw;
        // Every main slot is a real tab now, so the clamped slot IS the release slot.
        releaseSlot.value = Math.max(
          0,
          Math.min(TAB_COUNT - 1, Math.round(fingerSlotF))
        );
      })
      .onFinalize(() => {
        'worklet';
        const sw = slotWidthSV.value;
        const wasDrag = dragged.value;
        dragged.value = false;
        if (wasDrag) runOnJS(setDragging)(false);

        pillLift.value = withSpring(0, LIFT_SPRING);
        pillStretchW.value = withSpring(0, PILL_SPRING);
        pillY.value = withSpring(0, PILL_SPRING);

        if (sw <= 0) return;

        const target = releaseSlot.value;
        const targetX = TAB_ROW_PADDING_H + target * sw + PILL_INSET_X;
        pillX.value = withSpring(targetX, LENS_X_SPRING);

        // Navigate only after a DRAG that ended over a different main slot. A tap is the
        // Pressable's to handle (its onPress switches tabs): since touch-down now puts the lens on
        // the touched tab, `target` differs from the selected slot on every tap of another tab,
        // and navigating here as well would send that tab a second tabPress. When profile is
        // focused (activeSlotSV === -1) any 0..3 target differs, so a drag correctly pulls focus
        // back into the main bar.
        if (wasDrag && target !== activeSlotSV.value) {
          runOnJS(navigateOnRelease)(target);
        }
      });
  }, [
    pillX,
    pillY,
    pillStretchW,
    pillLift,
    everLifted,
    touchX,
    dragged,
    dragAnchorSlot,
    releaseSlot,
    slotWidthSV,
    activeSlotSV,
    navigateOnRelease,
    setDragging,
  ]);

  // The bar's glow under the finger follows the lift in and out (glisse fades it in over 0.12 s and
  // out over 0.16 s; the lift spring takes about that long to half-lift and to settle). `{}` until the
  // bar is first touched, like the lens layers.
  const glowStyle = useAnimatedStyle(() => {
    if (!everLifted.value) return {};
    return {
      opacity: Math.min(1, pillLift.value / 0.5),
      transform: [{ translateX: touchX.value - GLOW_RADIUS }],
    };
  });

  // Pill is shown only when an ACTUAL main tab is focused — hidden on profile
  // (activeMainSlot === -1, profile lives in its own capsule).
  const pillVisible = activeMainSlot >= 0;
  const pillBaseWidth = Math.max(0, slotWidth - 2 * PILL_INSET_X);
  // With the minimized-session bar under the app, the navigation bar is under that bar, not under
  // this one (see `useBottomChromeInset`).
  const chromeInset = useBottomChromeInset();
  const barMarginBottom =
    BAR_BOTTOM_MARGIN + (Platform.OS === 'android' ? chromeInset : 0);

  // ── Temporary hide (a screen is presenting its own bottom bar) ────────────
  //
  // Driven by `tabBarStore`; today only the chat list's selection mode uses it.
  //
  // Slides the whole bar DOWN past the screen edge instead of fading it. Two
  // reasons, both deliberate:
  //   1. `expo-glass-effect` documents that opacity 0 on a GlassView or any
  //      PARENT stops the glass rendering entirely (expo/expo#41024) — and the
  //      bar's backdrop is a GlassView. A faded-out bar would come back as a
  //      flat grey slab.
  //   2. A transform is composited on the GPU: no Yoga relayout, so no native
  //      liquid-glass union recompute while it animates.
  //
  // Travel distance is measured from the real bar height so it clears the
  // display on every device (and under Android's system nav inset) rather than
  // relying on a magic number.
  const hidden = useTabBarStore((s) => s.hidden);
  const hideProgress = useSharedValue(hidden ? 1 : 0);
  const hideTravel = getTabBarHeight(insets.bottom) + BAR_FADE_HEIGHT;
  useEffect(() => {
    // Spring, and the SAME spring the chat list's selection action bar uses
    // (`BOTTOM_CHROME_SPRING`). The two surfaces trade places — this bar leaves as that
    // one arrives — so they have to share a curve or the swap reads as two separate
    // movements. They previously each ran their own `withTiming(220, out(cubic))`: same
    // numbers, two clocks, and a curve that starts at full speed the moment it is armed.
    hideProgress.value = withSpring(hidden ? 1 : 0, BOTTOM_CHROME_SPRING);
  }, [hidden, hideProgress]);
  const hideStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: hideProgress.value * hideTravel }],
  }));
  // The bar sliding away takes the dial with it.
  useEffect(() => {
    if (hidden) closeDial();
  }, [hidden, closeDial]);

  return (
    <>
    {/* Tap-anywhere-to-dismiss while the dial is up. A sibling BEFORE the bar, so the bar and the
        dial stay tappable above it; transparent, so nothing visibly changes behind. */}
    {dialMounted ? (
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={closeDial}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
      />
    ) : null}
    <Animated.View
      style={[styles.wrapper, hideStyle]}
      pointerEvents={hidden ? 'none' : 'box-none'}
      // The minimized-session bar takes or gives back space under the app in one commit; this eases
      // the bar's own move up or down onto it on the bar's spring, instead of a jump. The frame
      // must change for no other reason: it is pinned to the bottom of the tab navigator, and the
      // quick dial keeps its room while closed (see below), because this transition animates ANY
      // change of the frame.
      layout={BAND_LAYOUT_TRANSITION}
    >
      {/* Bottom fade — the mirror of the home feed's top header fade, but it
          never reaches full opacity: the bottom stop is ~80% so feed content
          stays faintly visible THROUGH the fade all the way down to the
          screen edge (the user wants content to show through to the very
          end, not be covered by a solid slab). transparent → light → ~80%
          background. On Android we extend it by the system-nav inset. */}
      <LinearGradient
        colors={bottomScrim}
        locations={SCRIM_LOCATIONS}
        style={[
          styles.bottomFade,
          { height: BAR_FADE_HEIGHT + (Platform.OS === 'android' ? chromeInset : 0) },
        ]}
        pointerEvents="none"
      />

      {/* QR + Settings, rising out of the profile capsule. BEFORE the row so the capsule covers
          the buttons at their start position.

          While the dial is closed its room stays, empty and untouchable, so the wrapper is always
          the same height. Mounting the dial used to make the wrapper 120 pt taller, and the
          wrapper's layout transition (BAND_LAYOUT_TRANSITION, for the minimized-session bar) then
          animated that growth: the whole bar was drawn 120 pt lower and sprang back up, on every
          double tap of the profile button ("it jumps down and then back up"), and again when the
          dial closed. Now the wrapper's frame changes only with the minimized-session bar. */}
      {dialMounted ? (
        <ProfileQuickDial
          open={dialOpen}
          isDark={isDark}
          glassActive={glassActive}
          iconColor={theme.colors.text.primary}
          qrLabel={t('tabbar.quick.qr')}
          settingsLabel={t('tabbar.quick.settings')}
          onQR={onDialQR}
          onSettings={onDialSettings}
          onClosed={onDialClosed}
        />
      ) : (
        <View style={dialStyles.room} pointerEvents="none" />
      )}

      {/* Split navigation row: main capsule (flex:1) + gap + detached profile
          capsule. `box-none` lets taps fall through the gap between them. The
          row carries the bottom margin / safe-area lift so BOTH capsules float
          at the same level.

          NOTE: this used to be a nested `GestureHandlerRootView`. The app
          already mounts ONE root `GestureHandlerRootView` at the very top
          (app/_layout.tsx). A SECOND, nested root is an RNGH anti-pattern:
          when a screen is pushed over the tabs on the root Stack (e.g.
          Profile → Settings) and then popped, the nested root can fail to
          re-attach its gesture handlers, so the lens pan/press effect went
          dead after returning from Settings. Using a plain View here lets the
          single app-root provider own the handlers across navigation, which
          fixes the "press/drag effect disappears after Settings → back" bug. */}
      <View
        style={[styles.row, { marginBottom: barMarginBottom }]}
        pointerEvents="box-none"
      >
        <View
          style={[
            styles.container,
            {
              // ── THE LIGHT-THEME BORDER WAS WHITE, ON A NEAR-WHITE FILL ──────────
              //
              // Reported: the bottom navigation reads as "practically прозрачная". Two things caused
              // it and this is the second. `styles.container` carries NO `backgroundColor` — the
              // GlassBackdrop is the bar's only fill — so in light theme the bar is an ~0.9-alpha
              // white slab on a light background, and this border was its only remaining definition.
              // At `rgba(255,255,255,0.5)` that definition was white-on-white, i.e. none.
              //
              // A bright rim is right for REAL glass, where it reads as the lip catching light. It is
              // wrong for a flat tonal fill, which needs a dark edge to have a shape at all. So the
              // bright rim is kept for `glassActive` (transparent — the native glass draws its own)
              // and for dark theme, and light theme gets a real hairline.
              borderColor: glassActive
                ? 'transparent'
                : isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.14)',
              shadowColor: isDark ? '#000' : 'rgba(0,0,0,0.15)',
            },
            // When real native glass is active, DON'T hard-clip the bar with
            // overflow:hidden. The parent clip chops the glass's own specular
            // rim into a sharp aliased edge — that's the "light contour / not
            // properly rounded" the user sees. Instead let the glass round
            // ITSELF via the `radius` prop below (same fix that cleaned up the
            // detached Profile capsule edges).
            glassActive ? { overflow: 'visible' } : CLEAR_GLASS_NO_SHADOW,
          ]}
          onLayout={onBarLayout}
        >
          {/* Glass layers — pass BAR_BORDER_RADIUS so the native glass rounds
              itself instead of relying on the parent's (now-removed) clip. */}
          <GlassBackdrop isDark={isDark} radius={BAR_BORDER_RADIUS} rim="bar" />
          {/* glisse's lifted bar: a soft white glow that follows the finger while it is on the bar
              (`radial-gradient(circle 260px, #ffffff17, #ffffff0b 60%, transparent)`). Its own
              rounded clip, so it works whether or not the bar clips (it does not with native glass),
              and a sibling of the glass, never its parent: an alpha on an ancestor of a GlassView
              discards the glass. */}
          <View pointerEvents="none" style={styles.glowClip}>
            <Animated.View style={[styles.glow, glowStyle]}>
              <Image source={GLOW} style={StyleSheet.absoluteFill} resizeMode="stretch" fadeDuration={0} accessible={false} />
            </Animated.View>
          </View>
          {/* The extra reflection gradient only helps the FAKE glass read as
              curved. On real native glass it just dulls the genuine highlight,
              so we skip it entirely. */}

          {/* Lens sits between the backdrop and the tab row so the icons
              render on top. The lens itself no longer carries its own
              BlurView — the bar's GlassBackdrop already blurs the content
              behind, and the lens is a brighter translucent fill that
              reads as glass over that blurred backdrop. */}
          {/* MOUNTED ONLY WHEN IT SHOULD BE SEEN — `pillVisible` used to be an `opacity: 0` inside
              the lens's animated style, which killed the native glass. See the long note in
              `SlidingLens`. `pillVisible` changes once per tab switch, so this costs one mount, not
              per-frame work. */}
          {slotWidth > 0 && pillVisible && (
            <SlidingLens
              pillX={pillX}
              pillY={pillY}
              pillScale={pillScale}
              pillStretchW={pillStretchW}
              pillLift={pillLift}
              everLifted={everLifted}
              baseWidth={pillBaseWidth}
              isDark={isDark}
              glassActive={glassActive}
            />
          )}

          <GestureDetector gesture={pan}>
            <View style={styles.tabRow}>
              {/* ONLY the 4 main routes (profile excluded). Array index === lens
                  slot index (0..3), which is exactly what the gesture math and
                  icon-magnify worklet expect. */}
              {mainRoutes.map((route, index) => {
                // Focused when the globally-focused route is THIS main route.
                // (Compared by key, not by index, since mainRoutes is a subset
                // of state.routes with different indices.)
                const isFocused = focusedRoute?.key === route.key;
                return (
                  <TabBarButton
                    key={route.key}
                    index={index}
                    isFocused={isFocused}
                    onPress={() => handleTabPress(route, isFocused)}
                    onLongPress={() =>
                      navigation.emit({ type: 'tabLongPress', target: route.key })
                    }
                    onPressIn={() => onTabPressIn(index)}
                    onPressOut={onTabPressOut}
                    routeName={route.name}
                    label={
                      route.name === 'index'
                        ? 'Home'
                        : route.name.charAt(0).toUpperCase() + route.name.slice(1)
                    }
                    activeColor={theme.colors.accent.primary}
                    inactiveColor={theme.colors.text.tertiary}
                    pillX={pillX}
                    pillStretchW={pillStretchW}
                    pillBaseWidth={pillBaseWidth}
                    slotWidth={slotWidth}
                    activeSlot={activeSlotSV}
                    pillLift={pillLift}
                  />
                );
              })}
            </View>
          </GestureDetector>
        </View>

        {/* Gap between the two capsules */}
        <View style={{ width: BAR_GAP }} pointerEvents="none" />

        {/* Detached Profile capsule — only rendered if the profile route exists. */}
        {profileRoute && (
          <ProfileCapsule
            isFocused={isProfileFocused}
            onPress={handleProfilePress}
            onLongPress={handleProfileLongPress}
            isDark={isDark}
            glassActive={glassActive}
            activeColor={theme.colors.accent.primary}
            inactiveColor={theme.colors.text.tertiary}
            marginBottom={0}
          />
        )}
      </View>
    </Animated.View>
    </>
  );
});

// ─── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
  },
  // Horizontal split-nav row: main capsule (flex:1) + gap + profile capsule.
  // Bottom-aligned so both capsules sit at the same baseline. Horizontal
  // padding replaces the old per-capsule marginHorizontal.
  // Centered: with two tabs a full-width capsule read as stretched edge to edge (reported). The main
  // capsule now has a fixed width and the pair (capsule + profile) sits in the middle.
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: BAR_HORIZONTAL_MARGIN,
  },
  bottomFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  container: {
    position: 'relative',
    width: MAIN_CAPSULE_WIDTH,
    flexDirection: 'row',
    borderRadius: BAR_BORDER_RADIUS,
    borderWidth: 0.5,
    overflow: 'hidden',
    // Tightened from a 24-pt / 0.25 / elevation 12 drop shadow. The previous
    // values gave the bar a strong floating look but cost real per-frame
    // composition work — particularly on weak Android, where `elevation`
    // recomputes every frame regardless of whether the bar is moving.
    // Pulled in so the bar still reads as floating but the GPU has less to
    // do during chat-screen transitions and profile scroll.
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.20,
    shadowRadius: 18,
    elevation: 8,
  },
  // Standalone profile capsule — same height as the main bar's inner row
  // (TAB_BUTTON_HEIGHT + 2*TAB_ROW_PADDING_V), same border/shadow/radius so it
  // reads as a detached sibling floating beside the main bar.
  profileCapsule: {
    position: 'relative',
    width: PROFILE_CAPSULE_WIDTH,
    height: TAB_BUTTON_HEIGHT + 2 * TAB_ROW_PADDING_V,
    borderRadius: (TAB_BUTTON_HEIGHT + 2 * TAB_ROW_PADDING_V) / 2,
    borderWidth: 0.5,
    overflow: 'hidden',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.20,
    shadowRadius: 18,
    elevation: 8,
  },
  profileInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  tabRow: {
    flex: 1,
    flexDirection: 'row',
    paddingVertical: TAB_ROW_PADDING_V,
    paddingHorizontal: TAB_ROW_PADDING_H,
    zIndex: 10,
  },
  tabButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: TAB_BUTTON_HEIGHT,
    zIndex: 6,
  },
  pill: {
    position: 'absolute',
    top: PILL_TOP,
    left: 0,
    height: PILL_HEIGHT,
    borderRadius: PILL_HEIGHT / 2,
    overflow: 'hidden',
    zIndex: 5,
  },
  // Rest value of the lifted lens's rim (shown only while lifted).
  lensShine: { opacity: 0 },
  glowClip: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: BAR_BORDER_RADIUS,
    overflow: 'hidden',
  },
  // A GLOW_RADIUS circle centred on the bar's vertical middle; `glowStyle` moves it to the finger.
  glow: {
    position: 'absolute',
    left: 0,
    top: TAB_BAR_INNER_HEIGHT / 2 - GLOW_RADIUS,
    width: GLOW_RADIUS * 2,
    height: GLOW_RADIUS * 2,
    opacity: 0,
  },
});
