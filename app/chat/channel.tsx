/**
 * The official San channel: the app's own news, every feature from the first build on
 * (`src/data/officialChannel.ts`), read-only.
 *
 * ── A CHAT, NOT A FEED OF CARDS (Nov 2026) ───────────────────────────────────────────────────────
 *
 * Reported: the card version (a coloured glow, an emoji tile and a dot before every line) "слишком
 * выглядит, как будто это сделал искусственный интеллект". Asked from the start: one-to-one the
 * chat with a person. So it is drawn with that chat's own parts (app/chat/[id].tsx):
 *  - its header: the round back button, the name centred in a 44 pt pill with a status line under
 *    it, the round avatar on the right (here the app icon, as in San AI);
 *  - its day chips, labelled by the same `formatDaySeparator` («Сегодня», «Вчера», «28 ноября»);
 *  - its incoming bubble: the incoming colours from Appearance, the chat's radius and text size, the
 *    4 pt corner on the tail side, the time outside the bubble;
 *  - and each post is plain message text: the title in bold, then the items, one per line.
 * The page stays black with the app's wordmark faint behind the posts (asked).
 *
 * Holding a post opens the chat's hold menu (`LocalHoldMenu`: Copy and Share, slide onto an action
 * without lifting); there is no Delete, the posts are the app's. At the bottom, where a composer
 * would be, one blurred pill adds the channel to the chat list or takes it out
 * (`officialChannelStore`). Nothing here touches the network.
 */
import React, { useCallback, useMemo, useRef } from 'react';
import { FlatList, Image, Pressable, Share, StyleSheet, Text as RNText, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { HeldView, LiftView, LocalHoldMenu, useLocalHold, type HoldHandler, type HoldLook, type LocalHoldAction, type LocalHoldTarget } from '../../src/components/chat/LocalHoldMenu';
import { BlurView } from '../../src/components/ui/AppBlurView';
import { Text } from '../../src/components/ui';
import { FormattedText } from '../../src/components/ui/FormattedText';
import { VerifiedBadge } from '../../src/components/ui/VerifiedBadge';
import { GlassBg, NativeGlassView, useLiquidGlassActive } from '../../src/components/ui/LiquidGlass';
import { bottomScrimColorsStrong, headerScrimHeights, SCRIM_LOCATIONS } from '../../src/theme/scrim';
import { useTheme } from '../../src/theme';
import { CHANNEL_POSTS, channelPostIso, channelPostText, type ChannelPost } from '../../src/data/officialChannel';
import { setOfficialChannelInList, useOfficialChannelInList } from '../../src/store/officialChannelStore';
import { useChatSettingsStore, GLOBAL_CHAT_SETTINGS_KEY, DEFAULT_CHAT_SETTINGS } from '../../src/store/chatSettingsStore';
import { useSettingsStore } from '../../src/store/settingsStore';
import { readableTextOn, withOpacity } from '../../src/constants/bubbleColors';
import { formatDaySeparator } from '../../src/utils/chatDaySeparators';
import { useI18nStore, useT } from '../../src/i18n/store';
import { showToast } from '../../src/store/toastStore';
import { triggerHaptic } from '../../src/utils/haptics';
import { useScreenMountMark } from '../../src/hooks/useScreenMountMark';
import { useBrowserBandHeight } from '../../src/lib/browserWidget';

const APP_ICON = require('../../assets/icon.png');
// The page is black whatever the theme (asked), so the chrome on it is the dark variant.
const PAGE = '#000000';
const INK = '#FFFFFF';
const INK_SOFT = 'rgba(255,255,255,0.62)';
const FLAT_FILL = '#1C1C1E';
const FLAT_EDGE = 'rgba(255,255,255,0.12)';
const PILL_H = 48;
// The user chat's row geometry (META_ROW_MARGIN, metaOutsideCol: 34 + 6 + 6).
const ROW_MARGIN = 16;
const META_COL = 46;

interface BubbleLook {
  solid: string;
  gradient: string[] | null;
  text: string;
  radius: number;
  fontSize: number;
  fontFamily?: string;
  hold: HoldLook;
}

const ChannelMessage = React.memo(function ChannelMessage({ post, locale, dayLabel, look, maxWidth, onHold, hidden }: {
  post: ChannelPost;
  locale: string;
  dayLabel: string | null;
  look: BubbleLook;
  maxWidth: number;
  onHold: HoldHandler;
  hidden: boolean;
}) {
  const bubbleRef = useRef<View>(null);
  return (
    <View>
      {dayLabel ? (
        <View style={styles.dayRow} pointerEvents="none">
          <View style={styles.dayChip}>
            <Text variant="caption" weight="semibold" color={INK_SOFT} style={styles.dayText} numberOfLines={1}>{dayLabel}</Text>
          </View>
        </View>
      ) : null}
      <View style={styles.row}>
        <HeldView
          id={post.id}
          text={channelPostText(post, locale, false)}
          onHold={onHold}
          anchorRef={bubbleRef}
          look={look.hold}
          style={[styles.bubbleBox, { maxWidth }]}
        >
          <LiftView
            ref={bubbleRef}
            id={post.id}
            style={[
              styles.bubble,
              {
                backgroundColor: look.gradient ? 'transparent' : look.solid,
                borderRadius: look.radius,
                borderBottomLeftRadius: 4,
                overflow: look.gradient ? 'hidden' : undefined,
              },
              hidden ? styles.hidden : null,
            ]}
          >
            {look.gradient ? (
              <LinearGradient colors={look.gradient as any} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} pointerEvents="none" />
            ) : null}
            <FormattedText color={look.text} linkColor={look.text} style={{ fontSize: look.fontSize, fontFamily: look.fontFamily }}>
              {channelPostText(post, locale)}
            </FormattedText>
          </LiftView>
        </HeldView>
        <View style={styles.metaCol}>
          <Text variant="caption" color={INK_SOFT} style={styles.time}>{post.time}</Text>
        </View>
      </View>
    </View>
  );
});

/** The user chat's header, with the channel's name and the app icon. */
function ChannelHeader({ title, subtitle }: { title: string; subtitle: string }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const glassActive = useLiquidGlassActive();
  const goBack = useCallback(() => {
    triggerHaptic('light');
    router.back();
  }, []);
  const name = (
    <>
      <View style={styles.nameRow}>
        <Text variant="caption" weight="semibold" numberOfLines={1} color={INK} style={styles.name}>{title}</Text>
        <VerifiedBadge size={13} />
      </View>
      <Text variant="caption" numberOfLines={1} color={INK_SOFT} style={styles.status}>{subtitle}</Text>
    </>
  );
  return (
    <View style={[styles.header, { paddingTop: insets.top }]} pointerEvents="box-none">
      <Pressable onPress={goBack} hitSlop={6} style={styles.round} accessibilityRole="button" accessibilityLabel={t('common.back')}>
        {glassActive ? (
          <NativeGlassView glassStyle="regular" colorScheme="dark" style={styles.roundFill}>
            <MaterialIcons name="chevron-left" size={30} color={INK} />
          </NativeGlassView>
        ) : (
          <View style={[styles.roundFill, styles.flat]}>
            <MaterialIcons name="chevron-left" size={30} color={INK} />
          </View>
        )}
      </Pressable>
      <View style={styles.titleWrap} pointerEvents="none">
        {glassActive ? (
          <View style={[styles.titlePill, { overflow: 'hidden' }]}>
            <GlassBg borderRadius={22} glassStyle="regular" control colorScheme="dark" interactive={false} />
            {name}
          </View>
        ) : (
          <View style={[styles.titlePill, styles.flat]}>{name}</View>
        )}
      </View>
      {/* The icon is black, like the page: the hairline is what shows the circle, as on the back button. */}
      <View style={[styles.round, styles.avatarRing]} pointerEvents="none">
        <Image source={APP_ICON} style={styles.avatar} />
      </View>
    </View>
  );
}

export default function OfficialChannelScreen() {
  useScreenMountMark('chat/channel');
  const t = useT();
  const theme = useTheme();
  const locale = useI18nStore((s) => s.locale);
  const insets = useSafeAreaInsets();
  const { width: W } = useWindowDimensions();
  const headerHeight = headerScrimHeights(insets.top, 8).content;
  const bandH = useBrowserBandHeight();
  const inList = useOfficialChannelInList();
  const { target, open, close, hiddenId, onPreview } = useLocalHold();

  // The incoming bubble exactly as the user chat builds it (`MessageBubble`, the `!isOwn` branch).
  const globalSettings = useChatSettingsStore((s) => s.settings[GLOBAL_CHAT_SETTINGS_KEY]);
  const chatBubbleIn = useSettingsStore((s) => s.chatBubbleIn);
  const look = useMemo<BubbleLook>(() => {
    const settings = { ...DEFAULT_CHAT_SETTINGS, ...globalSettings };
    const custom = chatBubbleIn && chatBubbleIn.colors.length > 0 ? chatBubbleIn.colors : null;
    const fill = custom ?? [theme.colors.background.tertiary];
    const opacity = custom ? chatBubbleIn?.opacity ?? 1 : 1;
    const text = custom ? readableTextOn(custom) : theme.colors.text.primary;
    return {
      solid: withOpacity(fill[0], opacity),
      gradient: fill.length > 1 ? fill.map((c) => withOpacity(c, opacity)) : null,
      text,
      radius: settings.bubbleRadius,
      fontSize: settings.fontSize,
      fontFamily: settings.fontFamily === 'mono' ? 'monospace' : settings.fontFamily === 'serif' ? 'serif' : undefined,
      // The long-text copy is drawn over the dim, so an opaque fill.
      hold: { color: fill[0], textColor: text, radius: settings.bubbleRadius },
    };
  }, [globalSettings, chatBubbleIn, theme.colors.background.tertiary, theme.colors.text.primary]);

  // A day chip above the first post of each day, as in the chat.
  const dayLabels = useMemo(() => {
    const now = Date.now();
    const out: Record<string, string | null> = {};
    let prevDay = '';
    for (const post of CHANNEL_POSTS) {
      out[post.id] = post.date !== prevDay ? formatDaySeparator(channelPostIso(post), now, locale, t) : null;
      prevDay = post.date;
    }
    return out;
    // `t` follows the locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  // Inverted: newest at the bottom, where the list starts.
  const data = useMemo(() => [...CHANNEL_POSTS].reverse(), []);
  const bottomPad = insets.bottom + 12 + bandH;
  const reserve = bottomPad + PILL_H + 16;
  const maxWidth = W - ROW_MARGIN * 2 - META_COL;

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
    ({ item }: { item: ChannelPost }) => (
      <ChannelMessage
        post={item}
        locale={locale}
        dayLabel={dayLabels[item.id] ?? null}
        look={look}
        maxWidth={maxWidth}
        onHold={open}
        hidden={hiddenId === item.id}
      />
    ),
    [locale, dayLabels, look, maxWidth, open, hiddenId],
  );

  return (
    <View style={styles.page}>
      {/* The app's wordmark, faint, behind the posts. */}
      <View style={styles.watermark} pointerEvents="none">
        <Image source={APP_ICON} style={styles.watermarkIcon} />
      </View>
      <FlatList
        data={data}
        keyExtractor={(p) => p.id}
        renderItem={renderItem}
        inverted
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={<View style={{ height: reserve }} />}
        ListFooterComponent={<View style={{ height: headerHeight + 8 }} />}
      />
      {/* Solid under the header row, then a fade, so no post shows through behind the name. */}
      <LinearGradient
        colors={[PAGE, PAGE, 'rgba(0,0,0,0)']}
        locations={[0, 0.72, 1]}
        style={[styles.topFade, { height: headerHeight + 28 }]}
        pointerEvents="none"
      />
      <ChannelHeader title={t('channel.title')} subtitle={t('channel.subtitle')} />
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
        radius={look.radius}
        canDelete={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: PAGE },
  watermark: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', opacity: 0.09 },
  watermarkIcon: { width: 220, height: 220, borderRadius: 110 },
  // The user chat's day chip (`dayChipRow` / `dayChip` / `dayChipText`), on black.
  dayRow: { alignItems: 'center', marginVertical: 10 },
  dayChip: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4, overflow: 'hidden', maxWidth: '80%', backgroundColor: 'rgba(255,255,255,0.10)' },
  dayText: { fontSize: 11.5, letterSpacing: 0.2 },
  // `metaRowPeer`, `bubbleBox`, `metaOutsideCol`, `timestampOutside`.
  row: { flexDirection: 'row', alignItems: 'flex-end', marginHorizontal: ROW_MARGIN },
  bubbleBox: { flexShrink: 1, marginBottom: 4 },
  bubble: { paddingHorizontal: 14, paddingVertical: 10 },
  metaCol: { width: 34, flexShrink: 0, alignItems: 'center', justifyContent: 'flex-end', marginHorizontal: 6, paddingBottom: 6 },
  time: { fontSize: 10, lineHeight: 12, opacity: 0.9 },
  hidden: { opacity: 0 },
  // The user chat's header (`headerContent`, `headerRound*`, `headerTitlePill*`, `headerName*`).
  header: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8, gap: 10 },
  round: { width: 44, height: 44, borderRadius: 22 },
  roundFill: { width: '100%', height: '100%', borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  flat: { borderWidth: 1, backgroundColor: FLAT_FILL, borderColor: FLAT_EDGE },
  avatarRing: { overflow: 'hidden', borderWidth: 1, borderColor: FLAT_EDGE, backgroundColor: '#000' },
  avatar: { width: '100%', height: '100%' },
  titleWrap: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center' },
  titlePill: { maxWidth: '100%', minWidth: 120, height: 44, borderRadius: 22, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, maxWidth: '100%' },
  name: { fontSize: 15, lineHeight: 19, flexShrink: 1 },
  status: { fontSize: 12, lineHeight: 15, flexShrink: 1 },
  topFade: { position: 'absolute', left: 0, right: 0, top: 0 },
  bottomFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bottom: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  pillPress: { borderRadius: PILL_H / 2, overflow: 'hidden' },
  pill: { height: PILL_H, borderRadius: PILL_H / 2, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: 'rgba(44,44,48,0.72)' },
  pillText: { color: INK, fontSize: 15, fontWeight: '600' },
});
