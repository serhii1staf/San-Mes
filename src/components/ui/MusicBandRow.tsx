/**
 * The music widget: a 56 pt row of the minimized bar at the bottom (BrowserBottomBand), the same bar a
 * minimized mini app or site sits in.
 *
 * ── WHY (Nov 2026) ────────────────────────────────────────────────────────────────────────────────
 *
 * Asked: the old player, a pill floating over the content above the tab bar, «слишком старый, слишком
 * неудобный»; make it like the mini-app widget, modern. The layout asked for: the × where the mini
 * app's is, a round cover, the name, play/pause between back and forward, and the cover's colour
 * flowing into the widget.
 *
 *   ×   (cover) Title            ⏮   ⏯   ⏭
 *              Artist
 *
 * Tap the cover or the title (or swipe up) for the full player, × to stop, the three to control.
 * «Back» restarts the track past 3 s, as every player does.
 *
 * ── THE COLOUR IS THE PROGRESS (Nov 2026, second pass) ───────────────────────────────────────────
 *
 * Reported: the cover's glow stopped at the thin progress line and did not reach the strip under it
 * (the bar's safe-area part), and the line itself was redundant. Now there is no line: the cover's
 * colour (the cover, blurred once, faded into the bar's surface) is a layer that slides in from the
 * left as the track plays, so the widget fills with the cover's colour as the song goes, with a soft
 * leading edge. It starts a little in (the cover's glow is there from the first second) and has
 * covered the row by the end. The layer fills the whole surface, the strip under the row included.
 *
 * Cost: the layer is one translateX on the native driver (a `renderToHardwareTexture` layer on
 * Android), glided over the 500 ms between position updates; only `ProgressWash` re-renders on them.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme';
import { Text } from './Text';
import { CachedImage } from './CachedImage';
import { CloseGlyph, CLOSE_SIDE } from './MinimizedBarRow';
import { BAND_CONTENT_HEIGHT, useMusicBandVisible } from '../../lib/browserWidget';
import { queueNeighbour, useMusicStore } from '../../store/musicStore';
import { readableTextOn } from '../../constants/bubbleColors';
import { triggerHaptic } from '../../utils/haptics';
import { useT } from '../../i18n/store';
import type { Track } from '../../services/musicService';

const COVER = 36;
const PLAY = 40;
const SIDE_BUTTON = 40;

/** Where the colour's leading edge is at 0% of the track, and how far it travels (fractions of the width). */
const WASH_START = 0.55;
const WASH_SPAN = 0.75;
/** The colour layer is this much wider than the bar: its left edge stays off screen at the end. */
const WASH_LAYER = 1.4;

/**
 * The cover's colour as a layer that fills in from the left as the track plays. The leading edge is the
 * layer's right end, which the gradient fades fully into the bar's surface, so it has no hard line.
 */
const ProgressWash = memo(function ProgressWash({ uri, surface }: { uri: string | undefined | null; surface: string }) {
  const { width } = useWindowDimensions();
  const positionMs = useMusicStore((s) => s.positionMs);
  const durationMs = useMusicStore((s) => s.durationMs);
  const p = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  const layerW = Math.round(width * WASH_LAYER);
  const target = width * (WASH_START + WASH_SPAN * p);

  // Starts where the track is, so opening the screen does not sweep it in from nothing.
  const edge = useRef<Animated.Value | null>(null);
  if (!edge.current) edge.current = new Animated.Value(target);
  useEffect(() => {
    Animated.timing(edge.current as Animated.Value, { toValue: target, duration: 500, easing: Easing.linear, useNativeDriver: true }).start();
  }, [target]);

  const colors = useMemo(() => [surface + '4D', surface + '80', surface] as const, [surface]);
  const translateX = useMemo(() => Animated.add(edge.current as Animated.Value, -layerW), [layerW]);

  return (
    <View pointerEvents="none" style={styles.washClip}>
      <Animated.View renderToHardwareTextureAndroid style={[styles.washLayer, { width: layerW, transform: [{ translateX }] }]}>
        {uri ? <CachedImage uri={uri} style={styles.washImage} resizeMode="cover" proxyWidth={48} blurRadius={24} /> : null}
        <LinearGradient colors={colors} locations={[0, 0.6, 1]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );
});

/**
 * `fill`: this is the bar's last row, so it takes the whole rest of the surface (the safe area under
 * the row included) and the colour fills that too; otherwise it is one 56 pt row.
 */
export const MusicBandRow = memo(function MusicBandRow({ ink, surface, fill = false }: { ink: string; surface: string; fill?: boolean }) {
  const theme = useTheme();
  const t = useT();
  const current = useMusicStore((s) => s.current);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const discovered = useMusicStore((s) => s.discovered);
  const recent = useMusicStore((s) => s.recent);
  const visible = useMusicBandVisible();

  // The last track, so the row does not go blank while the bar slides away after ×.
  const [last, setLast] = useState<Track | null>(current);
  useEffect(() => {
    if (current) setLast(current);
  }, [current]);
  const track = current ?? last;

  const hasNext = useMemo(() => !!queueNeighbour({ discovered, recent, current }, 1), [discovered, recent, current]);

  const close = useCallback(() => {
    triggerHaptic('light');
    void useMusicStore.getState().stop();
  }, []);
  const open = useCallback(() => {
    triggerHaptic('light');
    useMusicStore.getState().openPlayer();
  }, []);
  const toggle = useCallback(() => {
    triggerHaptic('light');
    void useMusicStore.getState().toggle();
  }, []);
  const next = useCallback(() => {
    triggerHaptic('light');
    void useMusicStore.getState().next();
  }, []);
  const previous = useCallback(() => {
    triggerHaptic('light');
    void useMusicStore.getState().previous();
  }, []);

  if (!track) return null;

  const accent = theme.colors.accent.primary;
  const onAccent = readableTextOn(accent);
  const sub = theme.colors.text.secondary ?? ink;

  return (
    <View style={fill ? styles.rowFill : styles.row} pointerEvents={visible ? 'box-none' : 'none'}>
      <ProgressWash uri={track.artwork} surface={surface} />

      <View style={styles.controls} pointerEvents="box-none">
        <Pressable onPress={close} hitSlop={4} accessibilityRole="button" accessibilityLabel={t('common.close')} style={styles.close}>
          <CloseGlyph color={ink} />
        </Pressable>

        <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={t('music_bar.open')} style={styles.info}>
          <View style={[styles.cover, { backgroundColor: accent + '33' }]}>
            {track.artwork ? <CachedImage uri={track.artwork} style={styles.coverImage} resizeMode="cover" proxyWidth={COVER} /> : <Feather name="music" size={16} color={ink} />}
          </View>
          <View style={styles.text}>
            <Text weight="semibold" numberOfLines={1} color={ink} style={styles.title}>{track.title}</Text>
            {track.artist ? <Text numberOfLines={1} color={sub} style={styles.artist}>{track.artist}</Text> : null}
          </View>
        </Pressable>

        <Pressable onPress={previous} hitSlop={2} accessibilityRole="button" accessibilityLabel={t('music_bar.previous')} style={styles.side}>
          <Feather name="skip-back" size={19} color={ink} />
        </Pressable>
        <Pressable
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? t('music_bar.pause') : t('music_bar.play')}
          style={[styles.play, { backgroundColor: accent }]}
        >
          <Feather name={isPlaying ? 'pause' : 'play'} size={18} color={onAccent} style={isPlaying ? undefined : styles.playNudge} />
        </Pressable>
        <Pressable
          onPress={next}
          disabled={!hasNext}
          hitSlop={2}
          accessibilityRole="button"
          accessibilityLabel={t('music_bar.next')}
          accessibilityState={{ disabled: !hasNext }}
          style={[styles.side, !hasNext && styles.dim]}
        >
          <Feather name="skip-forward" size={19} color={ink} />
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { height: BAND_CONTENT_HEIGHT },
  rowFill: { flex: 1 },
  controls: { height: BAND_CONTENT_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  washClip: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  washLayer: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  // Taller than the bar and past it, so the blur's soft border stays outside what is seen.
  washImage: { position: 'absolute', left: -40, right: -40, top: -60, bottom: -60, opacity: 0.65 },
  close: { width: CLOSE_SIDE, height: BAND_CONTENT_HEIGHT, alignItems: 'center', justifyContent: 'center' },
  info: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', height: BAND_CONTENT_HEIGHT },
  cover: { width: COVER, height: COVER, borderRadius: COVER / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  coverImage: { width: COVER, height: COVER },
  text: { flex: 1, minWidth: 0, marginLeft: 10, marginRight: 6 },
  title: { fontSize: 14, lineHeight: 18 },
  artist: { fontSize: 12, lineHeight: 15 },
  side: { width: SIDE_BUTTON, height: SIDE_BUTTON, alignItems: 'center', justifyContent: 'center' },
  play: { width: PLAY, height: PLAY, borderRadius: PLAY / 2, alignItems: 'center', justifyContent: 'center', marginHorizontal: 2 },
  playNudge: { marginLeft: 2 },
  dim: { opacity: 0.35 },
});
