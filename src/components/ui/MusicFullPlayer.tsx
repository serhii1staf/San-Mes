import React, { useRef, useCallback, useEffect, useMemo, useState } from 'react';
import { View, Pressable, StyleSheet, Animated, Easing, PanResponder, PixelRatio, ScrollView, Dimensions, BackHandler } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { Text } from './Text';
import { CachedImage } from './CachedImage';
import { useMusicStore } from '../../store/musicStore';
import { useBrowserStore } from '../../store/browserStore';
import { Track } from '../../services/musicService';
import { triggerHaptic } from '../../utils/haptics';
import { useT } from '../../i18n/store';
import { browserBandHeight, useBandRows, useBrowserSessionInBand } from '../../lib/browserWidget';
import { APP_CORNER, AppCornerCutouts, MinimizedBarRow, minimizedBarStyles, useMinimizedBarColors } from './MinimizedBarRow';
import { MusicBandRow } from './MusicBandRow';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

// ── Opens and closes exactly like the mini app (Nov 2026) ────────────────────────────────────────
//
// Reported: tapping the music widget opened a modal sheet over a dimmed screen, which hid the clock and
// battery, and a widget that opens one way and a mini app that opens another is odd. «Абсолютно так же,
// как мини-приложение, и сворачивается так же».
//
// So this is the mini app's panel (MiniAppHost.tsx), not a Modal: a panel that covers the screen,
// rising out of the bar on one `progress` value (1 covering the screen, 0 on the bar), with a copy of
// the bar on its top edge that fades as it rises and fades in as it comes back down, the screen's
// bottom corners rounded over it, the same curve and durations. Being no Modal, the status bar (the
// clock, the battery) stays. A swipe down on the header follows the finger on the same value and lets go
// to the bar or back up; the hardware back button minimizes it.
const OPEN = { duration: 560, easing: Easing.bezier(0.22, 1, 0.36, 1) };
const CLOSE = { duration: 460, easing: Easing.bezier(0.22, 1, 0.36, 1) };
/** After landing on the bar, how long the panel waits before it leaves: the bar shows the same pixels. */
const LAND_MS = 60;

function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Full-screen player. Slides up from where the bottom indicator was, occupying
// roughly half the screen and growing into a comfortable sheet. Drag-down on
// the header (or tap "свернуть") closes it without stopping playback.
//
// Performance for weak devices:
//   - All transforms are useNativeDriver: true.
//   - Progress slider uses ONLY local state during scrubbing; the drop-release
//     commits a single seek().
//   - Track-row list is a plain map (recents capped at 12) — no FlatList
//     overhead is needed at this size.

const SLIDER_HPAD = 24;
const SLIDER_THUMB = 14;
const SLIDER_TRACK_H = 4;
const SLIDER_AREA_H = 32;

// Lightweight outer component — subscribes ONLY to `playerOpen` and whether a track is loaded. The
// heavy content with its 500ms-cadence positionMs subscription is only mounted while the player is
// open or on its way back to the bar. Before this split the root tree re-rendered every 500ms while
// music played, even with the player dismissed.
export function MusicFullPlayer() {
  const playerOpen = useMusicStore((s) => s.playerOpen);
  const hasTrack = useMusicStore((s) => !!s.current);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (playerOpen && hasTrack) setMounted(true);
  }, [playerOpen, hasTrack]);
  const onGone = useCallback(() => setMounted(false), []);
  if (!mounted) return null;
  return <MusicFullPlayerContent open={playerOpen && hasTrack} onGone={onGone} />;
}

function MusicFullPlayerContent({ open, onGone }: { open: boolean; onGone: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const t = useT();

  const closePlayer = useMusicStore((s) => s.closePlayer);
  const current = useMusicStore((s) => s.current);
  const recent = useMusicStore((s) => s.recent);
  const discovered = useMusicStore((s) => s.discovered);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const positionMs = useMusicStore((s) => s.positionMs);
  const durationMs = useMusicStore((s) => s.durationMs);
  const toggle = useMusicStore((s) => s.toggle);
  const seek = useMusicStore((s) => s.seek);
  const play = useMusicStore((s) => s.play);

  // ── The panel and the bar it rises from (see the note at the top) ──────────────────────────────
  // The bar's rows now: the music row, and the minimized mini app / site's under it when there is one.
  const bandRows = Math.max(1, useBandRows());
  const browserInBand = useBrowserSessionInBand();
  const browserTitle = useBrowserStore((s) => s.minimizedDomain) || (useBrowserStore.getState().isMiniApp ? '' : t('browser.pill_default'));
  const bandH = browserBandHeight(insets.bottom, bandRows);
  // The panel's height is the root's, which the bar is laid out from as well.
  const [hostH, setHostH] = useState(0);
  const hostHRef = useRef(0);
  const onPanelLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0 && Math.abs(h - hostHRef.current) >= 0.5) {
      hostHRef.current = h;
      setHostH(h);
    }
  }, []);
  // The bar's top, on the pixel grid where layout puts it, so the panel's edge meets the copy's exactly.
  const barTop = PixelRatio.roundToNearestPixel(Math.max(1, (hostH || SCREEN_HEIGHT) - bandH));
  const barTopRef = useRef(barTop);
  barTopRef.current = barTop;

  // 1: the panel covers the screen. 0: its top is the bar's top. Starts on the bar and rises from it.
  const progress = useRef(new Animated.Value(0)).current;
  const motion = useMemo(() => ({
    panelY: progress.interpolate({ inputRange: [0, 1], outputRange: [barTop, 0] }),
    // The copy is laid out where the bar is, so at 0 it is the bar's pixels; above that it rides the
    // panel's top edge.
    copyY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, -barTop] }),
    copyOpacity: progress.interpolate({ inputRange: [0, 0.6], outputRange: [1, 0], extrapolate: 'clamp' }),
    // The rounded corners it gives the screen above its edge, only while it is between screen and bar.
    cornersOpacity: progress.interpolate({ inputRange: [0, 0.98, 1], outputRange: [1, 1, 0], extrapolate: 'clamp' }),
  }), [progress, barTop]);

  const landTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (landTimer.current) { clearTimeout(landTimer.current); landTimer.current = null; }
    if (open) {
      Animated.timing(progress, { toValue: 1, ...OPEN, useNativeDriver: true }).start();
      return;
    }
    Animated.timing(progress, { toValue: 0, ...CLOSE, useNativeDriver: true }).start(({ finished }) => {
      if (finished) landTimer.current = setTimeout(onGone, LAND_MS);
    });
  }, [open, progress, onGone]);
  useEffect(() => () => { if (landTimer.current) clearTimeout(landTimer.current); }, []);

  // Minimizing: to the bar, playback goes on.
  const animateClose = useCallback(() => {
    closePlayer();
  }, [closePlayer]);

  // The hardware back button minimizes it, as it does the mini app.
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closePlayer();
      return true;
    });
    return () => sub.remove();
  }, [open, closePlayer]);

  // Drag down on the header: the panel follows the finger on `progress` itself, so it comes down to the
  // bar with the bar's copy fading in on it, and a let-go either lands it there or lifts it back.
  // Grabbed early (a small dy) so the first downward flick reliably takes it.
  const sheetPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        progress.stopAnimation();
      },
      onPanResponderMove: (_, g) => {
        progress.setValue(Math.max(0, Math.min(1, 1 - Math.max(0, g.dy) / barTopRef.current)));
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 90 || g.vy > 0.5) {
          closePlayer();
        } else {
          Animated.timing(progress, { toValue: 1, duration: 260, easing: OPEN.easing, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.timing(progress, { toValue: 1, duration: 260, easing: OPEN.easing, useNativeDriver: true }).start();
      },
    }),
  ).current;
  const barColors = useMinimizedBarColors();

  // ── Progress slider ────────────────────────────────────────────────────────
  // Render the slider thumb at a position derived from EITHER the live playback
  // position OR a "scrubbing" offset while the user drags the thumb. Scrubbing
  // is buttery (no audio call per move); only the release commits a single
  // seek(). While scrubbing we disable the parent ScrollView so the gesture
  // can't be stolen.
  const sliderWidth = SCREEN_WIDTH - SLIDER_HPAD * 2;
  const [scrubbingMs, setScrubbingMs] = useState<number | null>(null);
  const effectivePos = scrubbingMs != null ? scrubbingMs : positionMs;
  const sliderRatio = durationMs > 0 ? Math.min(1, Math.max(0, effectivePos / durationMs)) : 0;

  const sliderPan = useRef<any>(null);
  if (!sliderPan.current) {
    let startMs = 0;
    sliderPan.current = PanResponder.create({
      // Capture variants win the gesture against any ancestor (ScrollView)
      // before children get a chance — critical for slider responsiveness.
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        startMs = useMusicStore.getState().positionMs;
        // Tap-to-seek: jump immediately to where the finger landed.
        const x = e.nativeEvent.locationX;
        const dur = useMusicStore.getState().durationMs;
        if (dur > 0 && Number.isFinite(x)) {
          const ratio = Math.max(0, Math.min(1, x / sliderWidth));
          startMs = ratio * dur;
        }
        setScrubbingMs(startMs);
      },
      onPanResponderMove: (_, g) => {
        const dur = useMusicStore.getState().durationMs;
        if (dur <= 0) return;
        const deltaMs = (g.dx / sliderWidth) * dur;
        const next = Math.max(0, Math.min(dur, startMs + deltaMs));
        setScrubbingMs(next);
      },
      onPanResponderRelease: (_, g) => {
        const dur = useMusicStore.getState().durationMs;
        if (dur <= 0) { setScrubbingMs(null); return; }
        const deltaMs = (g.dx / sliderWidth) * dur;
        const next = Math.max(0, Math.min(dur, startMs + deltaMs));
        setScrubbingMs(null);
        seek(next);
      },
      onPanResponderTerminate: () => setScrubbingMs(null),
    });
  }

  // Skip back/forward 10s — common-enough convention. Calls seek() which
  // also updates positionMs immediately so the slider visually jumps.
  const skipBack = () => {
    triggerHaptic('light');
    const cur = useMusicStore.getState().positionMs;
    seek(Math.max(0, cur - 10000));
  };
  const skipForward = () => {
    triggerHaptic('light');
    const { positionMs: cur, durationMs: dur } = useMusicStore.getState();
    seek(Math.min((dur || 0) - 200, cur + 10000));
  };

  if (!current) return null;

  // Queue = everything the user has surfaced in the music chat (deduped),
  // falling back to plays-only history if discovery hasn't been seeded yet
  // (e.g. fresh install). Current track filtered out — it's already shown at
  // the top of the player.
  const seen = new Set<string>([current.id]);
  const merged: Track[] = [];
  for (const t of discovered) { if (!seen.has(t.id)) { seen.add(t.id); merged.push(t); } }
  for (const t of recent) { if (!seen.has(t.id)) { seen.add(t.id); merged.push(t); } }
  const queueAll: Track[] = merged;
  const sheetBg = theme.isDark ? theme.colors.background.elevated : '#FFFFFF';

  return (
    <>
        {/* The panel: covers the screen like the mini app's, no Modal, so the clock and the battery stay.
            Not faded or dimmed, and its stacking never changes (see MiniAppHost). */}
        <Animated.View
          pointerEvents={open ? 'auto' : 'none'}
          onLayout={onPanelLayout}
          style={[styles.panel, { backgroundColor: sheetBg, transform: [{ translateY: motion.panelY }], paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) }]}
        >
          {/* Drag area covers the whole header (handle + title row). Wider
              tap region = much more reliable swipe-down dismissal. */}
          <View {...sheetPan.panHandlers}>
            <View style={{ alignItems: 'center', paddingTop: 10, paddingBottom: 6 }}>
              <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: theme.isDark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.12)' }} />
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 6 }}>
              <Text variant="caption" color={theme.colors.text.tertiary} style={{ fontSize: 11, textTransform: 'uppercase' }}>{t('music_player.now_playing')}</Text>
              <Pressable onPress={animateClose} hitSlop={8} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)', alignItems: 'center', justifyContent: 'center' }}>
                <Feather name="chevron-down" size={16} color={theme.colors.text.primary} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            // Disable scroll while the user is actively scrubbing the slider so
            // the slider's pan never gets stolen by the scroll gesture.
            scrollEnabled={scrubbingMs == null}
            // Sticky index 1 = the controls block (title + artist + slider +
            // transport). When the user scrolls past the artwork it pins to
            // the top of the scroll viewport, so the queue can scroll beneath
            // it without hiding playback controls.
            stickyHeaderIndices={[1]}
            contentContainerStyle={{ paddingBottom: 24 }}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            {/* [0] Artwork — scrolls away with the rest of the content. */}
            <View style={{ alignItems: 'center', paddingTop: 8, paddingBottom: 14 }}>
              <CachedImage uri={current.artwork} style={{ width: 220, height: 220, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.1)' }} resizeMode="cover" />
            </View>

            {/* [1] Sticky controls — opaque background is required so the
                artwork doesn't show through once this block pins to the top.
                Includes the title, slider and transport buttons. */}
            <View style={{ backgroundColor: sheetBg }}>
              <View style={{ alignItems: 'center', paddingBottom: 8 }}>
                <Text variant="body" weight="bold" style={{ fontSize: 18 }} numberOfLines={1}>{current.title}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <Text variant="caption" color={theme.colors.text.tertiary} numberOfLines={1} style={{ fontSize: 13 }}>{current.artist}</Text>
                  {current.isPreview ? (
                    <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)' }}>
                      <Text variant="caption" color={theme.colors.text.tertiary} style={{ fontSize: 10 }}>{t('music_player.preview_seconds')}</Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Slider — track and thumb both vertically centred inside a
                  32px-tall hit area for comfortable touch targets. */}
              <View style={{ paddingHorizontal: SLIDER_HPAD }}>
                <View
                  {...sliderPan.current.panHandlers}
                  style={{ height: SLIDER_AREA_H, justifyContent: 'center' }}
                >
                  {/* Track */}
                  <View style={{ height: SLIDER_TRACK_H, borderRadius: SLIDER_TRACK_H / 2, backgroundColor: theme.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)', overflow: 'hidden' }}>
                    <View style={{ height: '100%', width: `${sliderRatio * 100}%`, backgroundColor: theme.colors.accent.primary, borderRadius: SLIDER_TRACK_H / 2 }} />
                  </View>
                  {/* Thumb — vertically centred within the SLIDER_AREA_H container. */}
                  <View
                    pointerEvents="none"
                    style={{
                      position: 'absolute',
                      left: sliderRatio * sliderWidth - SLIDER_THUMB / 2,
                      top: (SLIDER_AREA_H - SLIDER_THUMB) / 2,
                      width: SLIDER_THUMB,
                      height: SLIDER_THUMB,
                      borderRadius: SLIDER_THUMB / 2,
                      backgroundColor: theme.colors.accent.primary,
                      shadowColor: '#000',
                      shadowOffset: { width: 0, height: 1 },
                      shadowOpacity: 0.2,
                      shadowRadius: 2,
                      elevation: 2,
                    }}
                  />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                  <Text variant="caption" color={theme.colors.text.tertiary} style={{ fontSize: 11 }}>{fmt(effectivePos)}</Text>
                  <Text variant="caption" color={theme.colors.text.tertiary} style={{ fontSize: 11 }}>{fmt(durationMs)}</Text>
                </View>
              </View>

              {/* Transport controls */}
              <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 28, paddingTop: 14, paddingBottom: 18 }}>
                <Pressable onPress={skipBack} hitSlop={10} style={styles.skipBtn}>
                  <Feather name="rotate-ccw" size={22} color={theme.colors.text.primary} />
                  <Text variant="caption" weight="semibold" color={theme.colors.text.primary} style={{ position: 'absolute', fontSize: 9, top: 16 }}>10</Text>
                </Pressable>
                <Pressable
                  onPress={() => { triggerHaptic('light'); toggle(); }}
                  hitSlop={10}
                  style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: theme.colors.accent.primary, alignItems: 'center', justifyContent: 'center', shadowColor: theme.colors.accent.primary, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.35, shadowRadius: 10, elevation: 8 }}
                >
                  <Feather name={isPlaying ? 'pause' : 'play'} size={28} color="#FFFFFF" style={isPlaying ? undefined : { marginLeft: 3 }} />
                </Pressable>
                <Pressable onPress={skipForward} hitSlop={10} style={styles.skipBtn}>
                  <Feather name="rotate-cw" size={22} color={theme.colors.text.primary} />
                  <Text variant="caption" weight="semibold" color={theme.colors.text.primary} style={{ position: 'absolute', fontSize: 9, top: 16 }}>10</Text>
                </Pressable>
              </View>
            </View>

            {/* [2] Queue — scrolls beneath the sticky controls. */}
            {queueAll.length > 0 ? (
              <View style={{ paddingHorizontal: 24, paddingTop: 8 }}>
                <Text variant="caption" weight="semibold" color={theme.colors.text.tertiary} style={{ fontSize: 11, textTransform: 'uppercase', marginBottom: 8 }}>{t('music_player.queue_label')}</Text>
                {queueAll.map((t) => (
                  <Pressable
                    key={t.id}
                    onPress={() => { triggerHaptic('light'); play(t); }}
                    style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}
                  >
                    <CachedImage uri={t.artwork} style={{ width: 40, height: 40, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.1)' }} resizeMode="cover" />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text variant="caption" weight="semibold" numberOfLines={1} style={{ fontSize: 13 }}>{t.title}</Text>
                      <Text variant="caption" color={theme.colors.text.tertiary} numberOfLines={1} style={{ fontSize: 11 }}>{t.artist}</Text>
                    </View>
                    <Feather name="play" size={14} color={theme.colors.text.tertiary} />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </ScrollView>
        </Animated.View>

        {/* The bar on the panel's top edge (see MiniAppHost): laid out like the bar itself, from the bottom
            of the same frame with the same rows, so on the bar it is the bar's pixels. No touches: on the
            bar, the real one under it takes them. */}
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.barCopy, { height: APP_CORNER + bandH, transform: [{ translateY: motion.copyY }] }]}
        >
          <Animated.View style={{ opacity: motion.cornersOpacity }}>
            <AppCornerCutouts />
          </Animated.View>
          <Animated.View renderToHardwareTextureAndroid style={[minimizedBarStyles.band, { height: bandH, opacity: motion.copyOpacity }]}>
            <View style={[minimizedBarStyles.surface, { backgroundColor: barColors.surface }]}>
              <View style={browserInBand ? undefined : styles.lastRow}>
                <MusicBandRow ink={barColors.ink} surface={barColors.surface} fill={!browserInBand} />
              </View>
              {browserInBand ? (
                <View style={styles.lastRow}>
                  <MinimizedBarRow title={browserTitle} ink={barColors.ink} />
                </View>
              ) : null}
            </View>
          </Animated.View>
        </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  // Covers the screen like the mini app's panel (zIndex 9999, stable for the whole session); the bar's
  // copy is above it, at 10000.
  panel: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999 },
  barCopy: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 10000 },
  lastRow: { flex: 1 },
  skipBtn: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
});
