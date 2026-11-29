/**
 * The official San channel: the app's own news, every feature from the first build on
 * (`src/data/officialChannel.ts`), read-only.
 *
 * Laid out like a chat: the special chats' header (back pill, name with the badge, the app icon in
 * the circle), the posts as incoming bubbles under a date chip each, newest at the bottom, on a black
 * page with the app's icon and name faint behind them. Holding a post opens the chat's hold menu
 * (`LocalHoldMenu`: Copy and Share, slide onto an action without lifting); there is no Delete, the
 * posts are the app's.
 *
 * At the bottom, where a composer would be, one blurred pill adds the channel to the chat list or
 * takes it out (`officialChannelStore`), so it can be reached from there as well as from the pencil
 * menu. Nothing here touches the network.
 */
import React, { useCallback, useMemo } from 'react';
import { FlatList, Image, Pressable, Share, StyleSheet, Text as RNText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { SpecialChatHeader, useSpecialChatHeaderHeight } from '../../src/components/chat/SpecialChatChrome';
import { HeldView, LiftView, LocalHoldMenu, useLocalHold, type HoldHandler, type LocalHoldAction, type LocalHoldTarget } from '../../src/components/chat/LocalHoldMenu';
import { BlurView } from '../../src/components/ui/AppBlurView';
import { LinearGradient } from 'expo-linear-gradient';
import { bottomScrimColorsStrong, SCRIM_LOCATIONS } from '../../src/theme/scrim';
import { CHANNEL_POSTS, type ChannelPost } from '../../src/data/officialChannel';
import { setOfficialChannelInList, useOfficialChannelInList } from '../../src/store/officialChannelStore';
import { useI18nStore, useT } from '../../src/i18n/store';
import { showToast } from '../../src/store/toastStore';
import { triggerHaptic } from '../../src/utils/haptics';
import { useScreenMountMark } from '../../src/hooks/useScreenMountMark';
import { useBrowserBandHeight } from '../../src/lib/browserWidget';

const APP_ICON = require('../../assets/icon.png');
// The page is black whatever the theme (asked), so the colours on it are fixed too.
const PAGE = '#000000';
const CARD = '#121214';
const INK = '#FFFFFF';
const INK_SOFT = 'rgba(255,255,255,0.56)';
const PILL_H = 48;
// Each post gets one of these for its band, tile and dots, fixed by its id.
const ACCENTS = ['#7C5CFF', '#FF5C8A', '#22C3A6', '#FFB020', '#3B9EFF', '#FF7A45'];
function accentIndex(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % ACCENTS.length;
}

function formatDate(date: string, locale: string): string {
  const [y, m, d] = date.split('-').map(Number);
  try {
    return new Date(y, m - 1, d).toLocaleDateString(locale === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return date;
  }
}

const PostBubble = React.memo(function PostBubble({ post, locale, onHold, hidden }: {
  post: ChannelPost;
  locale: string;
  onHold: HoldHandler;
  hidden: boolean;
}) {
  const bubbleRef = React.useRef<View>(null);
  const copy = locale === 'ru' ? post.ru : post.en;
  const text = `${copy.title}\n\n${copy.items.map((s) => `• ${s}`).join('\n')}`;
  const accent = ACCENTS[accentIndex(post.id)];
  const date = formatDate(post.date, locale);
  return (
    <View style={styles.entry}>
      <HeldView
        id={post.id}
        text={text}
        onHold={onHold}
        anchorRef={bubbleRef}
        look={{ color: CARD, textColor: INK, radius: 22 }}
        style={styles.held}
      >
        {/* A channel post as a card (asked: a more modern look): a band in the post's colour with
            its emoji on a tile, the title and «San · date», then its items as a list. */}
        <LiftView ref={bubbleRef} id={post.id} style={[styles.card, hidden ? styles.hidden : null]}>
          <LinearGradient
            colors={[accent + '55', accent + '14', 'rgba(0,0,0,0)']}
            locations={[0, 0.6, 1]}
            style={styles.cardGlow}
            pointerEvents="none"
          />
          <View style={styles.cardHead}>
            <View style={[styles.tile, { backgroundColor: accent + '33', borderColor: accent + '66' }]}>
              <RNText style={styles.tileEmoji} allowFontScaling={false}>{post.emoji}</RNText>
            </View>
            <View style={styles.headText}>
              <RNText style={styles.title} numberOfLines={2}>{copy.title}</RNText>
              <View style={styles.metaRow}>
                <Image source={APP_ICON} style={styles.metaIcon} />
                <RNText style={styles.meta}>San · {date}</RNText>
              </View>
            </View>
          </View>
          <View style={styles.items}>
            {copy.items.map((item, i) => (
              <View key={i} style={styles.itemRow}>
                <View style={[styles.dot, { backgroundColor: accent }]} />
                <RNText style={styles.itemText}>{item}</RNText>
              </View>
            ))}
          </View>
        </LiftView>
      </HeldView>
    </View>
  );
});

export default function OfficialChannelScreen() {
  useScreenMountMark('chat/channel');
  const t = useT();
  const locale = useI18nStore((s) => s.locale);
  const insets = useSafeAreaInsets();
  const headerHeight = useSpecialChatHeaderHeight();
  const bandH = useBrowserBandHeight();
  const inList = useOfficialChannelInList();
  const { target, open, close, hiddenId, onPreview } = useLocalHold();

  // Inverted: newest at the bottom, where the list starts.
  const data = useMemo(() => [...CHANNEL_POSTS].reverse(), []);
  const bottomPad = insets.bottom + 12 + bandH;
  const reserve = bottomPad + PILL_H + 16;

  const onAction = useCallback((action: LocalHoldAction, tg: LocalHoldTarget) => {
    if (action === 'share') {
      Share.share({ message: tg.text }).catch(() => {});
    } else if (action === 'copy') {
      Clipboard.setStringAsync(tg.text).then(() => showToast(t('toast.copied'), 'check')).catch(() => {});
    }
  }, [t]);

  const toggleList = useCallback(() => {
    triggerHaptic('light');
    const next = !inList;
    setOfficialChannelInList(next);
    showToast(next ? t('channel.added') : t('channel.removed'), next ? 'check' : 'x');
  }, [inList, t]);

  const renderItem = useCallback(
    ({ item }: { item: ChannelPost }) => <PostBubble post={item} locale={locale} onHold={open} hidden={hiddenId === item.id} />,
    [locale, open, hiddenId],
  );

  return (
    <View style={styles.page}>
      {/* The app's icon and name, faint, behind the posts. */}
      <View style={styles.watermark} pointerEvents="none">
        <Image source={APP_ICON} style={styles.watermarkIcon} />
        <RNText style={styles.watermarkText}>SAN</RNText>
      </View>
      <FlatList
        data={data}
        keyExtractor={(p) => p.id}
        renderItem={renderItem}
        inverted
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.list}
        ListHeaderComponent={<View style={{ height: reserve }} />}
        ListFooterComponent={<View style={{ height: headerHeight + 8 }} />}
      />
      {/* Solid under the header row, then a fade: on a black page the theme scrim alone let the
          posts' text show through behind the name. */}
      <LinearGradient
        colors={[PAGE, PAGE, 'rgba(0,0,0,0)']}
        locations={[0, 0.72, 1]}
        style={[styles.topFade, { height: headerHeight + 28 }]}
        pointerEvents="none"
      />
      <SpecialChatHeader title={t('channel.title')} subtitle={t('channel.subtitle')} icon="campaign" iconImage={APP_ICON} pageColor={PAGE} />
      {/* The posts fade out under the pill, as a chat's do under its composer. */}
      <LinearGradient
        colors={bottomScrimColorsStrong(true, PAGE)}
        locations={SCRIM_LOCATIONS}
        style={[styles.bottomFade, { height: reserve + 24 }]}
        pointerEvents="none"
      />
      <View style={[styles.bottom, { bottom: bottomPad }]} pointerEvents="box-none">
        <Pressable onPress={toggleList} accessibilityRole="button" style={({ pressed }) => [styles.pillPress, pressed ? { transform: [{ scale: 0.97 }] } : null]}>
          <BlurView intensity={40} tint="dark" style={styles.pill}>
            <MaterialIcons name={inList ? 'playlist-remove' : 'playlist-add'} size={20} color={INK} />
            <RNText style={styles.pillText}>{inList ? t('channel.remove') : t('channel.add')}</RNText>
          </BlurView>
        </Pressable>
      </View>
      <LocalHoldMenu
        target={target}
        onClose={close}
        onAction={onAction}
        onPreview={onPreview}
        topInset={headerHeight}
        bottomInset={reserve}
        radius={18}
        canDelete={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: PAGE },
  watermark: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', opacity: 0.07 },
  watermarkIcon: { width: 160, height: 160, borderRadius: 80 },
  watermarkText: { marginTop: 16, color: INK, fontSize: 44, fontWeight: '900', letterSpacing: 6 },
  list: { paddingHorizontal: 16 },
  entry: { marginBottom: 14 },
  held: { alignSelf: 'stretch' },
  card: {
    backgroundColor: CARD,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.10)',
    overflow: 'hidden',
    paddingBottom: 14,
  },
  cardGlow: { position: 'absolute', left: 0, right: 0, top: 0, height: 120 },
  cardHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 14, gap: 12 },
  tile: { width: 48, height: 48, borderRadius: 16, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  tileEmoji: { fontSize: 26 },
  headText: { flex: 1 },
  title: { color: INK, fontSize: 17, fontWeight: '800', letterSpacing: 0.2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  metaIcon: { width: 16, height: 16, borderRadius: 8, backgroundColor: '#000' },
  meta: { color: INK_SOFT, fontSize: 12, fontWeight: '600' },
  items: { paddingHorizontal: 16, paddingTop: 12, gap: 8 },
  itemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
  itemText: { flex: 1, color: 'rgba(255,255,255,0.88)', fontSize: 14, lineHeight: 20 },
  hidden: { opacity: 0 },
  bottom: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  bottomFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  topFade: { position: 'absolute', left: 0, right: 0, top: 0 },
  pillPress: { borderRadius: PILL_H / 2, overflow: 'hidden' },
  pill: { height: PILL_H, borderRadius: PILL_H / 2, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: 'rgba(44,44,48,0.72)' },
  pillText: { color: INK, fontSize: 15, fontWeight: '600' },
});
