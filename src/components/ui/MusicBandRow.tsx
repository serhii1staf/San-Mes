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
 * So it is a row of that bar: the app above rests on it with rounded corners, the tab bar and the
 * composers sit on it instead of being covered (it is in the layout), and with a mini app minimized
 * too the bar has both rows, this one on top. The colour is the cover itself, blurred and spread
 * across the row from behind the cover, fading into the bar's surface so the controls stay on a
 * plain background.
 *
 *   ×   (cover) Title            ⏮   ⏯   ⏭
 *              Artist
 *
 * Tap the cover or the title (or swipe up) for the full player, × to stop, the three to control.
 * «Back» restarts the track past 3 s, as every player does.
 *
 * Cost: the blurred copy is a 48 px derivative of the cover, decoded and blurred once. Only the 2 pt
 * progress line re-renders on position updates (every 500 ms), in its own component.
 */
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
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

const Progress = memo(function Progress({ color, track }: { color: string; track: string }) {
  const positionMs = useMusicStore((s) => s.positionMs);
  const durationMs = useMusicStore((s) => s.durationMs);
  const p = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  return (
    <View pointerEvents="none" style={[styles.progress, { backgroundColor: track }]}>
      <View style={[styles.progressFill, { width: `${p * 100}%`, backgroundColor: color }]} />
    </View>
  );
});

export const MusicBandRow = memo(function MusicBandRow({ ink, surface }: { ink: string; surface: string }) {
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
    <View style={styles.row} pointerEvents={visible ? 'box-none' : 'none'}>
      {/* The cover's colour, from behind the cover across the row, into the bar's surface. */}
      {track.artwork ? (
        <View pointerEvents="none" style={styles.wash}>
          <CachedImage uri={track.artwork} style={styles.washImage} resizeMode="cover" proxyWidth={48} blurRadius={24} />
          {/* The fade is the gradient's alone: the image spans the row, so it has no edge of its own.
              Dense enough by the title (about 80% surface there) for its text on a pale cover. */}
          <LinearGradient
            colors={[surface + '59', surface + 'D9', surface]}
            locations={[0, 0.42, 0.72]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : null}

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

      <Progress color={accent} track={ink + '1A'} />
    </View>
  );
});

const styles = StyleSheet.create({
  row: { height: BAND_CONTENT_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  wash: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  // Past the row on every side, so the blur's soft border stays outside what is seen.
  washImage: { position: 'absolute', left: -40, right: -40, top: -60, height: 180, opacity: 0.65 },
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
  progress: { position: 'absolute', left: CLOSE_SIDE, right: 12, bottom: 4, height: 2, borderRadius: 1, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 1 },
});
