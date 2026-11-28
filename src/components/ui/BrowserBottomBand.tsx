import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useBrowserStore } from '../../store/browserStore';
import { useMiniAppStore } from '../../store/miniAppStore';
import { useMusicStore } from '../../store/musicStore';
import { BAND_SPRING, browserBandHeight, useBrowserSessionInBand, useMusicBandVisible } from '../../lib/browserWidget';
import { setBrowserBandHeightShared } from '../../lib/browserBandShared';
import { APP_CORNER, AppCornerCutouts, MinimizedBarRow, minimizedBarStyles, useMinimizedBarColors } from './MinimizedBarRow';
import { MusicBandRow } from './MusicBandRow';
import { useT } from '../../i18n/store';
import { triggerHaptic } from '../../utils/haptics';

// ── The minimized mini app / site, at the bottom, the way Telegram shows it (Nov 2026) ──────────
//
// Asked: "такой же, как и в Телеграме на нынешний день… снизу… один в один". Built from Telegram's
// own source (Telegram-iOS, submodules/TelegramUI/Components/MinimizedContainer):
//
//   • A 56 pt row (`minimizedNavigationHeight`) on an opaque surface with 25 pt top corners, the
//     safe area under it, and 3 pt of black above (`minimizedTopMargin`).
//   • The app above ends there, with 30 pt rounded bottom corners cut out of black
//     (`bottomEdgeView`), so the app reads as a card resting on the bar.
//   • The title in bold 17 pt, centred, one line, kept 56 pt clear of each side. No icon: Telegram
//     shows it only in the expanded list.
//   • A close × on the LEFT (14 pt, 2 pt round strokes) in a 56 pt square; a tap anywhere else, or a
//     swipe up, opens the app again.
//
// ── HOW IT TAKES ITS SPACE, AND WHY THE PARKED VERSION BROKE ──────────────────────────────────
//
// Like Telegram's container, the bar shortens the app above it: a spacer of the bar's height is a
// sibling of the navigator in the root column (app/_layout.tsx) while the bar shows, so the tab bar
// and every composer sit on it instead of behind it. Never a negative margin (that clipped the
// navigation) and never `LayoutAnimation` (it animates everything in the next commit).
//
// The bar itself is NOT in that layout: it is drawn over the bottom of the root and only moves by
// transform. That is what fixes "the widget leaves smoothly, then the content drops at once": when
// it goes, the spacer goes in the same commit, the screens take their full height under the bar, and
// the bar slides down over them, uncovering them in place instead of leaving a gap behind it. The tab
// bar, the search field and the composers of pushed screens (BandFollowLayer) glide with it on the
// same spring (`BAND_LAYOUT_TRANSITION`).
//
// The screens learn about the bar from the same store the spacer follows (src/lib/browserWidget.ts),
// so their own padding changes in the same commit as the spacer.
//
// ── A MINI APP TURNS INTO THIS BAR, AND GROWS OUT OF IT ───────────────────────────────────────
//
// The mini app's panel (MiniAppHost) carries a copy of this bar on its top edge: minimizing, it slides
// down until its top is this bar's top, and opening, it rises from there, like the sheet of the welcome
// screen. The bar is set when the panel starts down, so it rises under the panel and is in place when
// the panel lands; then the panel leaves and this bar shows the same pixels. Both draw the row, the band
// and the corners from MinimizedBarRow.tsx, and both are laid out from the bottom of the same frame, so
// keep them that way.

export function BrowserBottomBand() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const minimizedUrl = useBrowserStore((s) => s.minimizedUrl);
  const minimizedDomain = useBrowserStore((s) => s.minimizedDomain);
  const clearMinimized = useBrowserStore((s) => s.clearMinimized);
  const minimizedMiniApp = useBrowserStore((s) => s.isMiniApp);

  // ── TWO ROWS NOW: THE MUSIC WIDGET AND THE MINIMIZED SESSION (Nov 2026) ──────────────────────
  //
  // The music widget (MusicBandRow) is a row of this bar, above the mini app / site row when both are
  // there. The mini app's panel lands on the BOTTOM row (MiniAppHost lays it out for one row from the
  // bottom), which is why the session's row is the lower one.
  const browserIn = useBrowserSessionInBand();
  const musicIn = useMusicBandVisible();
  const rows = (browserIn ? 1 : 0) + (musicIn ? 1 : 0);
  const visible = rows > 0;
  // What the bar draws: the rows it has, or, while it slides away, the ones it had.
  const [shown, setShown] = useState({ browser: browserIn, music: musicIn });
  useEffect(() => {
    if (rows > 0) setShown({ browser: browserIn, music: musicIn });
  }, [rows, browserIn, musicIn]);
  const draw = rows > 0 ? { browser: browserIn, music: musicIn } : shown;
  const drawRows = Math.max(1, (draw.browser ? 1 : 0) + (draw.music ? 1 : 0));

  const bandH = browserBandHeight(insets.bottom, drawRows);
  // The whole moving piece: the corner cut-outs above, the gap, the bar and its safe area.
  const overlayH = APP_CORNER + bandH;

  // What the bar shows, kept after the session is cleared so the bar does not go blank on its way
  // down. A mini app by its name, a site by its domain.
  const [title, setTitle] = useState<string>(() => minimizedDomain || '');
  useEffect(() => {
    if (minimizedUrl) setTitle(minimizedDomain || (minimizedMiniApp ? '' : t('browser.pill_default')));
  }, [minimizedUrl, minimizedDomain, minimizedMiniApp, t]);

  // For the keyboard maths on the UI thread (src/lib/browserBandShared.ts). In a layout effect, so it
  // is in place before anything measures against it after this commit.
  useLayoutEffect(() => {
    setBrowserBandHeightShared(visible ? bandH : 0);
  }, [visible, bandH]);
  useEffect(() => () => setBrowserBandHeightShared(0), []);

  // 0: in place; overlayH: wholly below the screen.
  const slide = useSharedValue(visible ? 0 : overlayH);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      if (!visible) slide.value = overlayH;
      return;
    }
    // The same spring both ways, and the same one the tab bar's frame follows, so the bar's top edge
    // and the tab bar move together and keep their gap.
    slide.value = withSpring(visible ? 0 : overlayH, BAND_SPRING);
  }, [visible, overlayH, slide]);
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateY: slide.value }] }));

  // Opening does not clear the session here. The mini app (MiniAppHost) and the browser screen each
  // clear it once they have risen over the screen, so the space under the app is given back while it
  // is covered and nothing is seen dropping into it.
  const open = useCallback(() => {
    const state = useBrowserStore.getState();
    if (!state.minimizedUrl) return;
    triggerHaptic('light');
    if (state.isMiniApp) {
      useMiniAppStore.getState().restore();
      return;
    }
    router.push({ pathname: '/browser', params: { url: encodeURIComponent(state.minimizedUrl) } });
  }, []);

  const close = useCallback(() => {
    if (!useBrowserStore.getState().minimizedUrl) return;
    triggerHaptic('light');
    clearMinimized();
  }, [clearMinimized]);

  // Swipe up opens, like Telegram's `expandPanGesture` (translation.y < -10).
  const swipeUp = Gesture.Pan()
    .activeOffsetY(-10)
    .failOffsetX([-24, 24])
    .onStart(() => {
      'worklet';
      runOnJS(open)();
    });
  // On the music row a swipe up opens the full player.
  const openPlayer = useCallback(() => {
    triggerHaptic('light');
    useMusicStore.getState().openPlayer();
  }, []);
  const swipeUpToPlayer = Gesture.Pan()
    .activeOffsetY(-10)
    .failOffsetX([-24, 24])
    .onStart(() => {
      'worklet';
      runOnJS(openPlayer)();
    });

  const { surface, ink } = useMinimizedBarColors();

  return (
    <>
      {/* The space the bar takes from the screens above, in the root column. No colour of its own:
          until the bar has risen into it, it is the app's background, so only the bar moves. */}
      <View style={{ height: visible ? browserBandHeight(insets.bottom, rows) : 0 }} pointerEvents="none" />

      <Animated.View
        pointerEvents={visible ? 'box-none' : 'none'}
        style={[styles.overlay, { height: overlayH }, slideStyle]}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      >
        {/* The app's rounded bottom corners, as black cut-outs over its last 30 pt. */}
        <AppCornerCutouts />

        <View style={[minimizedBarStyles.band, { height: bandH }]}>
          <View style={[minimizedBarStyles.surface, { backgroundColor: surface }]}>
            {draw.music ? (
              <GestureDetector gesture={swipeUpToPlayer}>
                {/* Alone in the bar it takes the whole surface, so the colour reaches the strip under the row. */}
                <View style={draw.browser ? undefined : styles.lastRow}>
                  <MusicBandRow ink={ink} surface={surface} fill={!draw.browser} />
                </View>
              </GestureDetector>
            ) : null}
            {draw.browser ? (
              <GestureDetector gesture={swipeUp}>
                <Pressable
                  onPress={open}
                  accessibilityRole="button"
                  accessibilityLabel={title}
                  // The last row takes the rest of the surface, the safe area included, as before.
                  style={styles.lastRow}
                >
                  <MinimizedBarRow title={title} ink={ink} onClose={close} closeLabel={t('common.close')} />
                </Pressable>
              </GestureDetector>
            ) : null}
          </View>
        </View>
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  lastRow: { flex: 1 },
});
