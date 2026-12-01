/**
 * The tabs under a profile header: «Публикации», «Медиа», «Ответы».
 *
 * Publishing lives here and nowhere else: there is no feed. Visitors read someone's posts on their
 * profile and open a post to comment on it; the owner writes a new post from the «Публикации» tab.
 *
 * Rendered inside the profile's ScrollView as plain views (one page of 30 at most), not as a list
 * component: the profile screens are guarded to stay list-free. What keeps a profile cheap is WHEN
 * things mount, not the list type:
 *
 *   • Opening. Only the first few cards are built in the push commit; more are added once the push
 *     animation has finished (`useTransitionSettled`, not `runAfterInteractions`, which fires in the
 *     middle of a native-stack push), and only as the reader nears the end of those rendered (see
 *     "MORE AS THE READER NEARS THE END").
 *   • Switching tabs. Each pane is built the first time its tab is opened and then kept. Switching
 *     only flips which pane is in the layout. It used to unmount the pane that was left and mount
 *     the other one from scratch, all thirty cards in one commit on every tap, which is the frame
 *     drop seen when tapping quickly between «Публикации» and «Медиа».
 *
 * Hidden panes are taken out of the flow (absolute, so the page height is the visible pane's) and
 * made transparent and untouchable. Not `display: 'none'`: Fabric drops the native views of a
 * hidden subtree, so every switch would rebuild them anyway.
 */
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing as RNEasing, Pressable, StyleSheet, View, findNodeHandle, useWindowDimensions, ActivityIndicator, type LayoutChangeEvent } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from '@react-navigation/native';
import { GestureDetector } from 'react-native-gesture-handler';
import Reanimated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import type { ProfileMenuTarget } from './ProfilePostMenu';
import { useHoldToMenu } from './holdGesture';
import {
  heldMediaKey,
  heldPostKey,
  heldReplyKey,
  openProfileHold,
  useProfileItemHidden,
  type HeldItem,
  type HeldLook,
} from '../../store/profileHoldStore';
import { router } from 'expo-router';
import { useTheme } from '../../theme';
import { Text } from '../ui/Text';
import { CachedImage } from '../ui/CachedImage';
import { GlassBg, useLiquidGlassActive } from '../ui/LiquidGlass';
import { triggerHaptic } from '../../utils/haptics';
import { useT } from '../../i18n/store';
import { parseImageUrls } from '../../lib/supabase';
import { useIsBlocked } from '../../store/blockedUsersStore';
import { useProfileAppearanceStore } from '../../store/profileAppearanceStore';
import { stripMarkers } from '../../utils/previewText';
import { parseReply } from '../../utils/commentReply';
import { parseGif } from '../../services/giphy';
import { useTransitionSettled } from '../../hooks/useTransitionSettled';
import { useAmbientMotionAllowed } from '../../hooks/useAmbientMotionAllowed';
import { POST_CARD_RADIUS, ProfilePostCard } from './ProfilePostCard';
import { REPLY_CARD_RADIUS, ReplyFan, type ReplyFanCard } from './ReplyFan';
import { useRestFlag, type ScrollRest } from './scrollRest';
import type { ScrollReach } from './scrollReach';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';
import {
  useProfilePosts,
  useProfileReplies,
  type ProfilePost,
  type ProfileReply,
} from '../../services/profilePosts';

/** A photo cell's corners (styles.mediaCell), and the gap between cells (styles.mediaGrid). */
const MEDIA_RADIUS = 10;
const MEDIA_GAP = 3;

type TabKey = 'posts' | 'media' | 'replies';
const TAB_KEYS: TabKey[] = ['posts', 'media', 'replies'];

export interface ProfileAuthor {
  name: string;
  emoji: string;
  verified?: boolean;
  badge?: string | null;
}

const isAnimated = (u: string) => /\.gif(\?|$)/i.test(u) || /giphy\.com|tenor\.com/i.test(u);

function openPost(id: string) {
  triggerHaptic('light');
  router.push({ pathname: '/comments/[id]', params: { id } });
}

/**
 * Pins the tab strip under the status bar once the header has scrolled away.
 *
 * `top` is where the strip stops, from the top of the screen; `bottomPad` is the padding the screen
 * adds under the tabs. Both screens drive it from the same native-driver scroll value as the header.
 */
export interface ProfileStickyTabs {
  scrollY: Animated.Value;
  /** Where the scroll last came to rest, for pausing the compose row's ticker once it is scrolled away. */
  rest?: ScrollRest;
  /** The live scroll position, for rendering more of a pane as the reader nears its end. */
  reach?: ScrollReach;
  top: number;
  bottomPad: number;
  /** Height of what floats over the bottom of the screen (the tab bar on the own profile), or 0. */
  chromeBottom?: number;
}

const STRIP_PAD = 4;
const STRIP_GAP = 4;

const TabStrip = memo(function TabStrip({ value, onChange }: { value: TabKey; onChange: (k: TabKey) => void }) {
  const theme = useTheme();
  const t = useT();
  const glassActive = useLiquidGlassActive();
  const reduceMotion = useReducedMotion();
  const scheme = theme.isDark ? 'dark' : 'light';
  const tabs: { key: TabKey; label: string }[] = [
    { key: 'posts', label: t('profile.publications') },
    { key: 'media', label: t('profile.media') },
    { key: 'replies', label: t('profile.replies') },
  ];
  const fill = theme.colors.accent.primary + (glassActive ? '33' : '26');

  // One highlight that slides between the tabs (UI thread), instead of each tab drawing its own.
  const [stripW, setStripW] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setStripW((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
  }, []);
  const itemW = stripW > 0 ? (stripW - STRIP_PAD * 2 - STRIP_GAP * (TAB_KEYS.length - 1)) / TAB_KEYS.length : 0;
  const index = TAB_KEYS.indexOf(value);
  const pos = useSharedValue(index);
  useEffect(() => {
    pos.value = reduceMotion ? index : withTiming(index, { duration: 240, easing: Easing.out(Easing.cubic) });
  }, [index, reduceMotion, pos]);
  // First run on the JS thread: the resting position, without a synchronous read of the UI runtime
  // (see `UI_RUNTIME_MAPPERS`); it mounts during the push.
  const indicatorStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { transform: [{ translateX: index * (itemW + STRIP_GAP) }] };
    return { transform: [{ translateX: pos.value * (itemW + STRIP_GAP) }] };
  });

  return (
    <View style={[styles.strip, glassActive ? null : { backgroundColor: theme.colors.background.elevated }]} onLayout={onLayout}>
      {/* Liquid glass behind the whole strip where the material exists (iOS 26 with glass on);
          the flat elevated surface everywhere else. */}
      {glassActive ? <GlassBg borderRadius={20} colorScheme={scheme} /> : null}
      {/* A tinted fill, not a second glass view: this strip moves with every scroll frame, and
          each glass view re-samples what is behind it on every one of them. A sibling of the
          glass, so nothing above the glass ever carries an alpha. */}
      {itemW > 0 ? (
        <Reanimated.View pointerEvents="none" style={[styles.indicator, { width: itemW, backgroundColor: fill }, indicatorStyle]} />
      ) : null}
      {tabs.map((tab) => {
        const active = tab.key === value;
        return (
          <Pressable
            key={tab.key}
            onPress={() => { if (!active) { triggerHaptic('selection'); onChange(tab.key); } }}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[
              styles.stripItem,
              // Until the strip has been measured (its first frame) the active tab draws its own fill.
              active && itemW === 0 ? { backgroundColor: fill } : null,
            ]}
          >
            <Text variant="caption" weight={active ? 'bold' : 'medium'} color={active ? theme.colors.accent.primary : theme.colors.text.secondary} style={{ fontSize: 14 }}>
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
});

/**
 * What a reply's card shows (ReplyFan.tsx): its GIF or sticker, or its text, read the way its thread
 * reads it (src/utils/commentReply.ts). The `::re::` quote of the comment it answers is left out: the
 * card is the reply and nothing else, and the thread is one tap away.
 *
 * Reported earlier: replies showed "a link, gif, a link, then our Worker's API" instead of the GIF.
 * That used `stripMarkers`, which returns nothing for a GIF, and then fell back to the stored string.
 * It never falls back to the stored string.
 */
function readReply(content: string): { gif: string | null; body: string } {
  const parsed = parseReply(content || '');
  const gif = parseGif(parsed.body);
  return { gif, body: gif ? '' : stripMarkers(parsed.body) };
}

// ── «Что нового?» emoji ticker ──────────────────────────────────────────────
// Replaces the photo icon on the compose row: one emoji at a time, cross-fading into the next while
// drifting up a little. It stops when the profile or its pane is not on screen, when the page rests with
// the row scrolled under the pinned tabs, or when Reduce Motion is on.
//
// ── ON THE NATIVE ANIMATED DRIVER, NOT A REANIMATED STYLE ────────────────────
// This runs for as long as the own profile is open, so its per-frame cost is the profile's idle cost.
// A Reanimated style is applied with a shadow-tree commit (layout pass and mount) on every frame;
// Reanimated 4.1 has no faster path for it on iOS. The native driver sets the layer's opacity and
// transform directly and never touches the JS thread or the shadow tree. Same curves as before,
// expressed as interpolation ranges over one value that runs 0 → TICKER.length per cycle.
const TICKER = ['🖼️', '✨', '📸', '🎧', '💭', '🌿', '😊'];
const TICKER_STEP_MS = 2600;
const FADE = 0.25;
const TICKER_RISE = FADE * 24;

// ── ONLY THE CROSSFADES ANIMATE; THE HOLD COSTS NO FRAMES ─────────────────────
//
// Measured on the own profile (Android emulator, the screen left idle): with this ticker running the
// screen drew 125-140 frames a second and its UI thread was busy most of the time; with the ticker off,
// 3 frames a second. The ticker was one linear animation across the whole 18.2 s cycle, so the native
// driver updated all seven glyphs on every frame, including the 1.95 s of each 2.6 s step in which
// nothing on screen changes (one glyph sits still at full opacity).
//
// So the driving value now counts crossfades instead of time: glyph k is shown at u = k, and the
// crossfade from k to k + 1 is u going from k to k + 1. Each step waits TICKER_HOLD_MS on a JS timer
// (`delay`, which starts the native animation only when it fires) and then animates for TICKER_FADE_MS.
// The curves, the timings and the order are the same as before; only the frames during the hold are gone.
//
// The steps run inside `Animated.loop`, which marks each one as looping. That matters on Fabric: a
// native animation that ends outside a loop re-renders every view bound to its value, to copy the end
// value into the shadow tree (Animation.js, `__findAnimatedPropsNodes(...).update()`), which here would
// be seven re-renders and a commit every 2.6 s. Inside a loop only the JS copy of the value is updated.
const TICKER_FADE_MS = Math.round(TICKER_STEP_MS * FADE);
const TICKER_HOLD_MS = TICKER_STEP_MS - TICKER_FADE_MS;
/** The panes' margin under the tab strip (styles.panes), and the compose row's height (styles.compose). */
const PANES_TOP = 12;
const COMPOSE_ROW_H = 58; // 10 + the 36 pt icon + 10, and the 1 pt border twice

/** Interpolation ranges for glyph `index` over u: in at [index - 1, index], out at [index, index + 1]. */
function tickerRanges(index: number) {
  const n = TICKER.length;
  if (index === 0) {
    // Shown at the start of the cycle, fades out first, and fades back in during the last crossfade.
    return {
      input: [0, 1, n - 1, n],
      opacity: [1, 0, 0, 1],
      y: [0, -TICKER_RISE, TICKER_RISE, 0],
      scale: [1, 0.9, 0.9, 1],
    };
  }
  return {
    input: [index - 1, index, index + 1],
    opacity: [0, 1, 0],
    y: [TICKER_RISE, 0, -TICKER_RISE],
    scale: [0.9, 1, 0.9],
  };
}

const TickerGlyph = memo(function TickerGlyph({ glyph, index, v }: { glyph: string; index: number; v: Animated.Value }) {
  const style = useMemo(() => {
    const r = tickerRanges(index);
    return {
      opacity: v.interpolate({ inputRange: r.input, outputRange: r.opacity, extrapolate: 'clamp' }),
      transform: [
        { translateY: v.interpolate({ inputRange: r.input, outputRange: r.y, extrapolate: 'clamp' }) },
        { scale: v.interpolate({ inputRange: r.input, outputRange: r.scale, extrapolate: 'clamp' }) },
      ],
    };
  }, [index, v]);
  return <Animated.Text allowFontScaling={false} style={[styles.tickerGlyph, style]}>{glyph}</Animated.Text>;
});

/** Glyph k to k + 1: hold the shown glyph, then crossfade. */
function tickerStep(v: Animated.Value, k: number): Animated.CompositeAnimation {
  return Animated.timing(v, {
    toValue: k + 1,
    duration: TICKER_FADE_MS,
    delay: TICKER_HOLD_MS,
    easing: RNEasing.linear,
    useNativeDriver: true,
  });
}

/** u = n back to u = 0 in one frame. Both show the first glyph alone, so nothing visible changes. */
function tickerWrap(v: Animated.Value): Animated.CompositeAnimation {
  return Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true });
}

/**
 * Whole cycles starting at glyph `from`: `from` to n, the wrap, 0 to `from`, so each ends where it
 * began. `resetBeforeIteration: false` keeps the loop from setting the value back to 0 first, which is
 * what lets a resumed ticker carry on from the glyph it was paused on.
 */
function tickerLoop(v: Animated.Value, from: number): Animated.CompositeAnimation {
  const n = TICKER.length;
  const steps: Animated.CompositeAnimation[] = [];
  for (let i = 0; i < n; i++) {
    const k = (from + i) % n;
    steps.push(tickerStep(v, k));
    if (k + 1 === n) steps.push(tickerWrap(v));
  }
  return Animated.loop(Animated.sequence(steps), { resetBeforeIteration: false });
}

function EmojiTicker({ visible }: { visible: boolean }) {
  const focused = useIsFocused();
  const reduceMotion = useReducedMotion();
  // Low Power Mode too: it shows the glyph it is on and does not move.
  const motionAllowed = useAmbientMotionAllowed();
  const v = useRef(new Animated.Value(0)).current;
  const running = focused && visible && !reduceMotion && motionAllowed;
  useEffect(() => {
    if (!running) {
      v.stopAnimation();
      return;
    }
    // Carry on from what is showing, so a pause (another tab, the row scrolled away) does not snap back
    // to the first glyph. The value is read back from the native side; it is 0 on the first start.
    let anim: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    v.stopAnimation((value) => {
      if (cancelled) return;
      const n = TICKER.length;
      const u = Number.isFinite(value) ? Math.min(n, Math.max(0, value)) : 0;
      const k = Math.floor(u + 1e-3);
      const parts: Animated.CompositeAnimation[] = [];
      let from = k % n;
      if (u - k > 1e-3) {
        // Paused in the middle of a crossfade: finish it at its own speed, then hold as usual.
        parts.push(
          Animated.timing(v, {
            toValue: k + 1,
            duration: Math.round(TICKER_FADE_MS * (k + 1 - u)),
            easing: RNEasing.linear,
            useNativeDriver: true,
          }),
        );
        if (k + 1 === n) parts.push(tickerWrap(v));
        from = (k + 1) % n;
      } else if (k === n) {
        parts.push(tickerWrap(v));
      }
      parts.push(tickerLoop(v, from));
      anim = parts.length === 1 ? parts[0] : Animated.sequence(parts);
      anim.start();
    });
    return () => {
      cancelled = true;
      anim?.stop();
    };
  }, [running, v]);
  return (
    <View style={styles.ticker} pointerEvents="none" importantForAccessibility="no-hide-descendants">
      {TICKER.map((g, i) => <TickerGlyph key={g} glyph={g} index={i} v={v} />)}
    </View>
  );
}

function Empty({ icon, text }: { icon: React.ComponentProps<typeof Feather>['name']; text: string }) {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <Feather name={icon} size={26} color={theme.colors.text.tertiary} />
      <Text variant="caption" color={theme.colors.text.tertiary} align="center">{text}</Text>
    </View>
  );
}

// ── MORE AS THE READER NEARS THE END, NEVER EVERY FRAME (Nov 2026) ──────────────────────────────
//
// Reported: opening a profile drops frames (60 → 52 fps). Profiled on the Android emulator (first open
// of the own profile, about 2.2 s of JS after the tap): after the first commit the posts were added
// three per animation frame until the page of 30 was complete, about nine more commits in a row, each
// laying out the longer page again; more than half of that time was inside Fabric's commit
// (`completeRoot`). The header fills most of the first screen, so one or two posts are on screen.
//
// A pane now renders its first batch at once, and more only when they are about to be needed:
//   • at rest, when its rendered items end less than half a screen below the viewport (a short header
//     or a tall screen on open, a tab selected while scrolled down, a reload). What is missing is
//     added in one go, sized from the items already laid out;
//   • while scrolling, when they end less than a screen below it: one batch of about a screen, early
//     enough to be there before the reader is (cards seen arriving read as the page reloading).
// The position comes from the screen's scroll event (scrollReach.ts), where the items end from the
// panes' own layout. A pane grows again only once the layout of its last batch has come back, and
// only if that still falls short, so growth follows the reader instead of running on every frame.
// The page's minimum height (see "Sticky strip") does not depend on how many items are rendered, so
// the tabs still pin under a short first batch.
const FILL_AHEAD = 0.5;
const SCROLL_AHEAD = 1;

/** What a pane with more to show hands to the page (see `createReveal`). */
interface RevealTarget {
  shown: number;
  total: number;
  /** Items per row (the media grid has 3), and the height above the first row (the compose row). */
  perRow: number;
  lead: number;
  /** Items added when scrolling reaches the trigger. */
  step: number;
  grow: (n: number) => void;
}

type Reveal = ReturnType<typeof createReveal>;

/**
 * Decides when the selected pane renders more. One per ProfileContentTabs: plain mutable state,
 * written from layout events, effects and the scroll listener, never during render.
 */
function createReveal(reach: ScrollReach | undefined, viewport: number) {
  let active: TabKey = 'posts';
  let fallbackViewport = viewport;
  let wrapY: number | null = null;
  let stripH = 48;
  // Each pane's rendered count, and its height from its last layout with the count it was laid out for.
  const shownOf: Partial<Record<TabKey, number>> = {};
  const measured: Partial<Record<TabKey, { height: number; shown: number }>> = {};
  const targets: Partial<Record<TabKey, RevealTarget>> = {};
  // Asked to grow and not rendered again yet: no second batch from the same numbers.
  const growing = new Set<TabKey>();

  const grow = (tab: TabKey, t: RevealTarget, n: number) => {
    const add = Math.min(n, t.total - t.shown);
    if (add <= 0) return;
    growing.add(tab);
    t.grow(add);
  };

  const check = () => {
    reach?.disarm();
    const tab = active;
    const t = targets[tab];
    if (!t || growing.has(tab)) return;
    if (!reach) {
      // No scroll position (a page without the sticky strip): the rest in one batch.
      grow(tab, t, t.total);
      return;
    }
    const m = measured[tab];
    const rows = Math.ceil(t.shown / t.perRow);
    // Only from the layout of what is rendered now: a pane that has just grown waits for its own.
    // Rows, not items: a grid that gains cells in its last row keeps its height and sends no layout.
    if (wrapY === null || !m || Math.ceil(m.shown / t.perRow) !== rows) return;
    const vh = reach.viewport() || fallbackViewport;
    const end = wrapY + stripH + PANES_TOP + m.height;
    const ahead = end - (reach.offset() + vh);
    if (ahead < vh * FILL_AHEAD) {
      const rowH = Math.max(1, (m.height - t.lead) / Math.max(1, rows));
      // Half a row spare: the next items may be shorter than these.
      const more = Math.ceil((vh * FILL_AHEAD - ahead) / rowH + 0.5);
      grow(tab, t, (rows + more) * t.perRow - t.shown);
      return;
    }
    reach.arm(end - vh * SCROLL_AHEAD, () => {
      if (targets[active] === t) grow(active, t, t.step);
    });
  };

  const onLayoutOf = (tab: TabKey) => (e: LayoutChangeEvent) => {
    measured[tab] = { height: e.nativeEvent.layout.height, shown: shownOf[tab] ?? -1 };
    if (tab === active) check();
  };
  const onPaneLayout: Record<TabKey, (e: LayoutChangeEvent) => void> = {
    posts: onLayoutOf('posts'),
    media: onLayoutOf('media'),
    replies: onLayoutOf('replies'),
  };

  return {
    check,
    onPaneLayout,
    setActive: (tab: TabKey) => {
      active = tab;
    },
    setViewport: (h: number) => {
      fallbackViewport = h;
    },
    setStripH: (h: number) => {
      stripH = h;
    },
    setWrapY: (y: number) => {
      if (y === wrapY) return;
      wrapY = y;
      check();
    },
    /** From a layout effect, so the pane's next layout event is credited to the count it was laid out for. */
    setShown: (tab: TabKey, n: number) => {
      shownOf[tab] = n;
    },
    attach: (tab: TabKey, t: RevealTarget) => {
      targets[tab] = t;
      growing.delete(tab);
      if (tab === active) check();
      return () => {
        if (targets[tab] !== t) return;
        delete targets[tab];
        growing.delete(tab);
        if (tab === active) reach?.disarm();
      };
    },
  };
}

/**
 * How many of `total` items a pane renders: `first` at once, then more when the page asks for them
 * (`createReveal`), once `ready` (the screen's push animation is over).
 *
 * The first batch is a screenful, so a cached profile is complete in its very first frame (an empty
 * page filling in waves read as "the data reloads every time"). Only cards below the fold are added
 * later, where nobody sees them arrive.
 */
function useRevealCount(reveal: Reveal, tab: TabKey, total: number, ready: boolean, first: number, step: number, perRow = 1, lead = 0): number {
  const [count, setCount] = useState(first);
  const shown = Math.min(count, total);
  useLayoutEffect(() => {
    reveal.setShown(tab, shown);
  }, [reveal, tab, shown]);
  const hasMore = ready && shown < total;
  useEffect(() => {
    if (!hasMore) return;
    return reveal.attach(tab, { shown, total, perRow, lead, step, grow: (n) => setCount((c) => Math.min(c, total) + n) });
  }, [hasMore, reveal, tab, shown, total, perRow, lead, step]);
  return shown;
}

/** A kept-alive tab page: in the layout while its tab is selected, transparent and inert otherwise. */
function Pane({ active, onLayout, children }: { active: boolean; onLayout: (e: LayoutChangeEvent) => void; children: React.ReactNode }) {
  return (
    <View
      style={active ? null : styles.paneHidden}
      // Its height is where its items end, for `createReveal`; hidden panes keep reporting theirs.
      onLayout={onLayout}
      pointerEvents={active ? 'auto' : 'none'}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
    >
      {children}
    </View>
  );
}

const PostsPane = memo(function PostsPane({
  reveal, posts, loading, isOwn, tickerOn, ready, authorName, authorEmoji, authorVerified, authorBadge, onLongPressPost,
}: {
  reveal: Reveal;
  posts: ProfilePost[];
  loading: boolean;
  isOwn: boolean;
  /** The compose row is on screen: this pane is the selected one and the row is not scrolled away. */
  tickerOn: boolean;
  ready: boolean;
  authorName: string;
  authorEmoji: string;
  authorVerified?: boolean;
  authorBadge?: string | null;
  onLongPressPost: (p: ProfilePost, held: HeldItem) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const postEmoji = useProfileAppearanceStore((s) => s.postEmoji);
  // ── THE HOLD IS THE LIST'S, NOT EACH CARD'S ──────────────────────────────────────────────────────
  // One gesture around the cards (holdGesture.ts says why). When it activates, the card under the
  // finger is found here by measuring the cards (a synchronous read of the committed layout, once per
  // hold), and it is handed up with its rect and its view, for the menu's snapshot.
  const [cardViews] = useState(() => new Map<string, View>());
  const registerCard = useCallback((id: string, node: View | null) => {
    if (node) cardViews.set(id, node);
    else cardViews.delete(id);
  }, [cardViews]);
  // The newest copy of each post, for the menu (the editor reads `comments_off` from it).
  const postsRef = useRef(posts);
  useLayoutEffect(() => {
    postsRef.current = posts;
  }, [posts]);
  const holdAt = useCallback((x: number, y: number) => {
    let found = false;
    for (const p of postsRef.current) {
      const node = cardViews.get(p.id);
      if (!node) continue;
      node.measure((_fx, _fy, w, h, px, py) => {
        if (found || !(w > 0 && h > 0) || x < px || x > px + w || y < py || y > py + h) return;
        found = true;
        onLongPressPost(p, { rect: { x: px, y: py, width: w, height: h }, finger: { x, y }, capture: () => findNodeHandle(node) });
      });
      if (found) break;
    }
  }, [cardViews, onLongPressPost]);
  const hold = useHoldToMenu(holdAt);
  // Four cards at once: with the header, about a screen and a half on a phone (under a short header or
  // on a taller screen the page adds what is missing). Then eight at a time as the reader nears the
  // end. They were added three per frame until all thirty were there, which was the frame drop on open
  // (see "MORE AS THE READER NEARS THE END"). The lead is the compose row and its 12 pt margin.
  const shown = useRevealCount(reveal, 'posts', posts.length, ready, 4, 8, 1, isOwn ? COMPOSE_ROW_H + 12 : 0);
  const hairline = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const onPressPost = useCallback((p: ProfilePost) => openPost(p.id), []);
  const compose = useCallback(() => {
    triggerHaptic('light');
    router.push('/post/new' as any);
  }, []);
  return (
    <>
      {isOwn ? (
        <Pressable
          onPress={compose}
          accessibilityRole="button"
          style={({ pressed }) => [styles.compose, { borderColor: hairline }, pressed ? { opacity: 0.85 } : null]}
        >
          <View style={[styles.composeIcon, { backgroundColor: theme.colors.accent.primary }]}>
            <Feather name="edit-3" size={16} color="#FFFFFF" />
          </View>
          <Text variant="body" color={theme.colors.text.secondary}>{t('post.compose_prompt')}</Text>
          <View style={{ flex: 1 }} />
          <EmojiTicker visible={tickerOn} />
        </Pressable>
      ) : null}
      {loading && posts.length === 0 ? (
        <ActivityIndicator style={{ marginTop: 28 }} color={theme.colors.text.tertiary} />
      ) : posts.length === 0 ? (
        <Empty icon="file-text" text={t('profile.no_posts')} />
      ) : (
        // A column with no style of its own: the page lays out exactly as it did without it.
        <GestureDetector gesture={hold}>
          <View collapsable={false}>
            {posts.slice(0, shown).map((p) => (
              <ProfilePostCard
                key={p.id}
                post={p}
                authorName={authorName}
                authorEmoji={authorEmoji}
                authorVerified={authorVerified}
                authorBadge={authorBadge}
                postEmoji={postEmoji}
                onPress={onPressPost}
                registerView={registerCard}
              />
            ))}
          </View>
        </GestureDetector>
      )}
    </>
  );
});

/** One photo of «Медиа». Its own component so that only it renders when its hold menu hides it. */
const MediaCell = memo(function MediaCell({ url, postId, cell, bg }: { url: string; postId: string; cell: number; bg: string }) {
  const hidden = useProfileItemHidden(heldMediaKey(url));
  return (
    <Pressable
      onPress={() => openPost(postId)}
      style={[styles.mediaCell, { width: cell, height: cell, backgroundColor: bg }, hidden ? styles.heldHidden : null]}
    >
      {/* The display width, not twice it: `proxiedImageUrl` doubles for density itself, so
          `cell * 2` asked for four times the cell's width (and 16x its pixels) in the URL. */}
      <CachedImage uri={url} style={{ width: cell, height: cell }} resizeMode="cover" proxyWidth={cell} />
    </Pressable>
  );
});

const MediaPane = memo(function MediaPane({
  reveal, posts, loading, ready, onLongPressMedia,
}: {
  reveal: Reveal;
  posts: ProfilePost[];
  loading: boolean;
  ready: boolean;
  onLongPressMedia: (post: ProfilePost, url: string, cell: number, held: HeldItem) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { width } = useWindowDimensions();
  const media = useMemo(() => {
    const out: { url: string; post: ProfilePost }[] = [];
    for (const p of posts) {
      for (const u of parseImageUrls(p.image_url)) {
        if (!isAnimated(u)) out.push({ url: u, post: p });
      }
    }
    return out;
  }, [posts]);
  // Four rows of three at once, then six rows at a time.
  const shown = useRevealCount(reveal, 'media', media.length, ready, 12, 18, 3);
  const cell = Math.floor((width - 32 - MEDIA_GAP * 2) / 3);
  // One hold for the whole grid, as for the posts (holdGesture.ts). The cell under the finger follows
  // from the grid's place and the cells' size: three to a row, `MEDIA_GAP` apart, a touch in a gap is
  // no cell's.
  const gridRef = useRef<View>(null);
  const mediaRef = useRef(media);
  const shownRef = useRef(shown);
  useLayoutEffect(() => {
    mediaRef.current = media;
    shownRef.current = shown;
  }, [media, shown]);
  const holdAt = useCallback((x: number, y: number) => {
    gridRef.current?.measure((_fx, _fy, _w, _h, px, py) => {
      const step = cell + MEDIA_GAP;
      const col = Math.floor((x - px) / step);
      const row = Math.floor((y - py) / step);
      if (col < 0 || col > 2 || row < 0) return;
      const left = px + col * step;
      const top = py + row * step;
      if (x > left + cell || y > top + cell) return;
      const i = row * 3 + col;
      const m = i < shownRef.current ? mediaRef.current[i] : undefined;
      if (!m) return;
      onLongPressMedia(m.post, m.url, cell, { rect: { x: left, y: top, width: cell, height: cell }, finger: { x, y } });
    });
  }, [cell, onLongPressMedia]);
  const hold = useHoldToMenu(holdAt);
  const bg = theme.colors.background.elevated;
  if (loading && posts.length === 0) return <ActivityIndicator style={{ marginTop: 28 }} color={theme.colors.text.tertiary} />;
  if (media.length === 0) return <Empty icon="image" text={t('profile.media_posts_empty')} />;
  return (
    <GestureDetector gesture={hold}>
      <View ref={gridRef} collapsable={false} style={styles.mediaGrid}>
        {media.slice(0, shown).map((m) => (
          <MediaCell key={m.url} url={m.url} postId={m.post.id} cell={cell} bg={bg} />
        ))}
      </View>
    </GestureDetector>
  );
});

/**
 * Built the first time «Ответы» is opened, which is also when its request is made. A fan of cards
 * (ReplyFan.tsx) that mounts five of them at most, so it needs no gradual reveal like the lists above.
 */
const RepliesPane = memo(function RepliesPane({
  profileId, active, onLongPressReply,
}: {
  profileId: string;
  active: boolean;
  onLongPressReply: (reply: ProfileReply, text: string, held: HeldItem) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { replies, loading } = useProfileReplies(profileId);
  const cards = useMemo<ReplyFanCard[]>(
    () => replies.map((r) => ({ id: r.id, postId: r.post_id, ...readReply(r.content) })),
    [replies],
  );
  const repliesRef = useRef(replies);
  useLayoutEffect(() => {
    repliesRef.current = replies;
  }, [replies]);
  const onHold = useCallback((card: ReplyFanCard, held: HeldItem) => {
    const reply = repliesRef.current.find((r) => r.id === card.id);
    if (reply) onLongPressReply(reply, card.gif ? '' : card.body, held);
  }, [onLongPressReply]);
  if (loading && replies.length === 0) return <ActivityIndicator style={{ marginTop: 28 }} color={theme.colors.text.tertiary} />;
  if (replies.length === 0) return <Empty icon="message-square" text={t('profile.replies_empty')} />;
  return <ReplyFan cards={cards} onOpen={openPost} onHold={onHold} playing={active} />;
});

export function ProfileContentTabs({ profileId, isOwn, author, sticky }: { profileId: string; isOwn: boolean; author: ProfileAuthor; sticky?: ProfileStickyTabs }) {
  const theme = useTheme();
  const t = useT();
  const { height: winHeight } = useWindowDimensions();
  const settled = useTransitionSettled();
  const [tab, setTab] = useState<TabKey>('posts');
  const [opened, setOpened] = useState<Record<TabKey, boolean>>({ posts: true, media: false, replies: false });
  const selectTab = useCallback((k: TabKey) => {
    setTab(k);
    setOpened((o) => (o[k] ? o : { ...o, [k]: true }));
  }, []);
  // When each pane renders more (see "MORE AS THE READER NEARS THE END"). The screen's scroll stores
  // live as long as the screen, so the one this starts with is the one it keeps.
  const [reveal] = useState(() => createReveal(sticky?.reach, winHeight));
  useLayoutEffect(() => {
    reveal.setActive(tab);
  }, [reveal, tab]);
  // A pane selected again reports nothing new by itself: look at it here, after the panes' own effects.
  useEffect(() => {
    reveal.check();
  }, [reveal, tab]);
  useEffect(() => {
    reveal.setViewport(winHeight);
  }, [reveal, winHeight]);

  // ── Sticky strip ──────────────────────────────────────────────────────────
  // The strip is the first child of the wrap, so the wrap's y in the scroll content is the strip's
  // y. Past `stickAt` the strip is translated down by exactly the extra scroll, so it stays put
  // under the status bar while the posts slide beneath it (native driver, no re-render).
  //
  // The wrap's minHeight is what stops the page: with little or no content the scroll ends exactly
  // when the strip reaches the top, instead of scrolling the tabs away into empty space. It also
  // keeps the translated strip inside the wrap's bounds; Android does not deliver touches to a
  // child drawn outside its parent.
  const [stripY, setStripY] = useState<number | null>(null);
  const onWrapLayout = useCallback((e: LayoutChangeEvent) => {
    const y = e.nativeEvent.layout.y;
    setStripY((prev) => (prev !== null && Math.abs(prev - y) < 0.5 ? prev : y));
    reveal.setWrapY(y);
  }, [reveal]);
  // The strip's own height, for where the panes end (see `createReveal`) and for the top of the band a
  // hold menu clips its cut-out to.
  const stripHRef = useRef(48);
  const onStripLayout = useCallback((e: LayoutChangeEvent) => {
    stripHRef.current = e.nativeEvent.layout.height;
    reveal.setStripH(e.nativeEvent.layout.height);
  }, [reveal]);
  const scrollY = sticky?.scrollY;
  const stickyTop = sticky?.top ?? 0;
  const stickAt = stripY === null ? null : Math.max(0, stripY - stickyTop);
  // The compose row (the first thing in «Публикации») is under the pinned strip once the page rests
  // with the row's bottom above the strip's: stripY + strip + PANES_TOP + row - y <= top + strip.
  const composeAway = useRestFlag(
    sticky?.rest,
    (y) => stripY !== null && y >= stripY + PANES_TOP + COMPOSE_ROW_H - stickyTop,
  );
  const stickTranslate = useMemo(
    () => (scrollY && stickAt !== null
      ? scrollY.interpolate({ inputRange: [stickAt, stickAt + 1], outputRange: [0, 1], extrapolateLeft: 'clamp', extrapolateRight: 'extend' })
      : null),
    [scrollY, stickAt],
  );
  const scrimOpacity = useMemo(
    () => (scrollY && stickAt !== null
      ? scrollY.interpolate({ inputRange: [Math.max(0, stickAt - 18), stickAt], outputRange: [0, 1], extrapolate: 'clamp' })
      : null),
    [scrollY, stickAt],
  );
  const wrapMinHeight = sticky ? Math.max(0, winHeight - sticky.top - sticky.bottomPad) : undefined;
  const bg = theme.colors.background.primary;
  const blocked = useIsBlocked(isOwn ? '' : profileId);
  const { posts, loading } = useProfilePosts(blocked ? undefined : profileId);

  // Every post, photo and reply gets the long-press menu (ProfilePostMenu.tsx): own ones to edit or
  // delete, everyone else's with report and block (required on UGC by App Review 1.2). It is drawn by
  // ProfileHoldHost at the app root (profileHoldStore.ts), so nothing here renders when it opens.
  //
  // The band the items are seen in: under the pinned tabs, above the tab bar. Cards never sit above
  // the strip, so its pinned position is the band's top whether or not it is pinned right now.
  const holdCtx = useRef({ isOwn, profileId, authorName: author.name, sticky, stickyTop, winHeight, pageBg: bg, cellBg: theme.colors.background.elevated });
  useLayoutEffect(() => {
    holdCtx.current = { isOwn, profileId, authorName: author.name, sticky, stickyTop, winHeight, pageBg: bg, cellBg: theme.colors.background.elevated };
  });
  const openHold = useCallback((target: ProfileMenuTarget, held: HeldItem, radius: number, itemKey: string, look: HeldLook) => {
    const c = holdCtx.current;
    triggerHaptic('medium');
    openProfileHold({
      target,
      rect: held.rect,
      finger: held.finger,
      radius,
      band: c.sticky
        ? { top: c.stickyTop + stripHRef.current, bottom: c.winHeight - (c.sticky.chromeBottom ?? 0) }
        : { top: 0, bottom: c.winHeight },
      look,
      itemKey,
      isOwn: c.isOwn,
      profileId: c.profileId,
      authorName: c.authorName,
    });
  }, []);
  const onLongPressPost = useCallback((p: ProfilePost, held: HeldItem) => {
    const capture = held.capture;
    // A post card has no background of its own: its snapshot is drawn on the page's colour.
    const look: HeldLook = capture ? { kind: 'shot', capture, plate: holdCtx.current.pageBg } : { kind: 'none' };
    openHold({ kind: 'post', post: p }, held, POST_CARD_RADIUS, heldPostKey(p.id), look);
  }, [openHold]);
  const onLongPressMedia = useCallback((p: ProfilePost, url: string, cell: number, held: HeldItem) => {
    // The photo again, at the cell's width (the cell's own cached bitmap), on the cell's colour.
    const look: HeldLook = { kind: 'image', uri: url, proxyWidth: cell, plate: holdCtx.current.cellBg };
    openHold({ kind: 'media', post: p, url }, held, MEDIA_RADIUS, heldMediaKey(url), look);
  }, [openHold]);
  const onLongPressReply = useCallback((reply: ProfileReply, text: string, held: HeldItem) => {
    const capture = held.capture;
    // The card's own surface (ReplyFan), so the snapshot's corners match it.
    const look: HeldLook = capture ? { kind: 'shot', capture, plate: holdCtx.current.cellBg } : { kind: 'none' };
    openHold({ kind: 'reply', reply, text }, held, REPLY_CARD_RADIUS, heldReplyKey(reply.id), look);
  }, [openHold]);

  if (blocked) {
    return (
      <View style={[styles.wrap, wrapMinHeight ? { minHeight: wrapMinHeight } : null]}>
        <Empty icon="slash" text={t('profile.blocked_content')} />
      </View>
    );
  }

  return (
    <View style={[styles.wrap, wrapMinHeight ? { minHeight: wrapMinHeight } : null]} onLayout={sticky ? onWrapLayout : undefined}>
      <Animated.View onLayout={onStripLayout} style={[styles.stickyLayer, stickTranslate ? { transform: [{ translateY: stickTranslate }] } : null]}>
        {/* Fades the posts out under the status bar once the strip is pinned. A sibling of the
            strip, never its ancestor: an alpha on a glass view's ancestor drops the glass. */}
        {sticky && scrimOpacity ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.scrim, { top: -stickyTop - 1, height: stickyTop + 26, opacity: scrimOpacity }]}
          >
            <LinearGradient colors={[bg, bg, bg + '00']} locations={[0, 0.7, 1]} style={StyleSheet.absoluteFill} />
          </Animated.View>
        ) : null}
        <TabStrip value={tab} onChange={selectTab} />
      </Animated.View>

      <View style={styles.panes}>
        <Pane active={tab === 'posts'} onLayout={reveal.onPaneLayout.posts}>
          <PostsPane
            reveal={reveal}
            posts={posts}
            loading={loading}
            isOwn={isOwn}
            tickerOn={tab === 'posts' && !composeAway}
            ready={settled}
            authorName={author.name}
            authorEmoji={author.emoji}
            authorVerified={author.verified}
            authorBadge={author.badge}
            onLongPressPost={onLongPressPost}
          />
        </Pane>
        {opened.media ? (
          <Pane active={tab === 'media'} onLayout={reveal.onPaneLayout.media}>
            <MediaPane reveal={reveal} posts={posts} loading={loading} ready={settled} onLongPressMedia={onLongPressMedia} />
          </Pane>
        ) : null}
        {opened.replies ? (
          <Pane active={tab === 'replies'} onLayout={reveal.onPaneLayout.replies}>
            <RepliesPane profileId={profileId} active={tab === 'replies'} onLongPressReply={onLongPressReply} />
          </Pane>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, marginTop: 18 },
  // Above the cards that slide under it while pinned.
  stickyLayer: { zIndex: 10 },
  scrim: { position: 'absolute', left: -16, right: -16 },
  strip: { flexDirection: 'row', borderRadius: 20, padding: STRIP_PAD, gap: STRIP_GAP, overflow: 'hidden' },
  stripItem: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 9, borderRadius: 16, overflow: 'hidden' },
  indicator: { position: 'absolute', top: STRIP_PAD, bottom: STRIP_PAD, left: STRIP_PAD, borderRadius: 16 },
  panes: { marginTop: PANES_TOP },
  // Out of the flow, so the page is as tall as the visible pane; kept mounted, so coming back is free.
  paneHidden: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  compose: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: 28,
    borderWidth: 1,
    marginBottom: 12,
  },
  composeIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  // A little in from the edge, where the photo icon used to sit flush.
  ticker: { width: 28, height: 28, marginRight: 10, alignItems: 'center', justifyContent: 'center' },
  tickerGlyph: { position: 'absolute', fontSize: 20, lineHeight: 26, textAlign: 'center', includeFontPadding: false },
  empty: { alignItems: 'center', paddingVertical: 32, gap: 8 },
  mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: MEDIA_GAP },
  mediaCell: { borderRadius: MEDIA_RADIUS, overflow: 'hidden' },
  // While the hold menu shows this photo moved into view, only that copy is on screen.
  heldHidden: { opacity: 0 },
});
