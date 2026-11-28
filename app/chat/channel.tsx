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
const BUBBLE = '#1C1C1E';
const INK = '#FFFFFF';
const INK_SOFT = 'rgba(255,255,255,0.62)';
const PILL_H = 48;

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
  const text = `${copy.title}\n\n${copy.body}`;
  return (
    <View style={styles.entry}>
      <View style={styles.dateChip}>
        <RNText style={styles.dateText}>{formatDate(post.date, locale)}</RNText>
      </View>
      <HeldView
        id={post.id}
        text={text}
        onHold={onHold}
        anchorRef={bubbleRef}
        look={{ color: BUBBLE, textColor: INK, radius: 18 }}
        style={styles.held}
      >
        <LiftView ref={bubbleRef} id={post.id} style={[styles.bubble, hidden ? styles.hidden : null]}>
          <RNText style={styles.title}>{copy.title}</RNText>
          <RNText style={styles.body}>{copy.body}</RNText>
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
  dateChip: { alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.10)', marginBottom: 8 },
  dateText: { color: INK_SOFT, fontSize: 12, fontWeight: '600' },
  held: { alignSelf: 'flex-start', maxWidth: '86%' },
  bubble: { backgroundColor: BUBBLE, borderRadius: 18, borderBottomLeftRadius: 6, paddingHorizontal: 14, paddingVertical: 10 },
  hidden: { opacity: 0 },
  title: { color: INK, fontSize: 15, fontWeight: '700', marginBottom: 4 },
  body: { color: INK, fontSize: 14, lineHeight: 20 },
  bottom: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  bottomFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  topFade: { position: 'absolute', left: 0, right: 0, top: 0 },
  pillPress: { borderRadius: PILL_H / 2, overflow: 'hidden' },
  pill: { height: PILL_H, borderRadius: PILL_H / 2, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: 'rgba(44,44,48,0.72)' },
  pillText: { color: INK, fontSize: 15, fontWeight: '600' },
});
