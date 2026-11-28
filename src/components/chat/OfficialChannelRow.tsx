/**
 * The official channel's row at the top of the chat list, shown once the channel was added from its
 * own screen (`officialChannelStore`). Drawn like a conversation row (44 pt avatar, name with the
 * badge, the newest post's title under it, the row's padding), with the app icon as the avatar.
 * A tap opens the channel; a hold offers to take it out of the list again.
 */
import React, { memo, useCallback } from 'react';
import { Alert, Image, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTheme } from '../../theme';
import { useI18nStore, useT } from '../../i18n/store';
import { triggerHaptic } from '../../utils/haptics';
import { Text } from '../ui/Text';
import { VerifiedBadge } from '../ui/VerifiedBadge';
import { LATEST_CHANNEL_POST } from '../../data/officialChannel';
import { setOfficialChannelInList } from '../../store/officialChannelStore';

const APP_ICON = require('../../../assets/icon.png');

export const OfficialChannelRow = memo(function OfficialChannelRow() {
  const theme = useTheme();
  const t = useT();
  const locale = useI18nStore((s) => s.locale);
  const preview = locale === 'ru' ? LATEST_CHANNEL_POST.ru.title : LATEST_CHANNEL_POST.en.title;
  const openChannel = useCallback(() => router.push('/chat/channel' as any), []);
  const askRemove = useCallback(() => {
    triggerHaptic('medium');
    Alert.alert(t('channel.remove_confirm'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('channel.remove'), style: 'destructive', onPress: () => setOfficialChannelInList(false) },
    ]);
  }, [t]);
  return (
    <Pressable
      onPress={openChannel}
      onLongPress={askRemove}
      delayLongPress={250}
      style={({ pressed }) => [styles.row, { paddingHorizontal: theme.spacing.base }, pressed ? { backgroundColor: theme.colors.background.secondary } : null]}
    >
      <Image source={APP_ICON} style={styles.avatar} />
      <View style={styles.text}>
        <View style={styles.nameRow}>
          <Text variant="body" weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>{t('channel.title')}</Text>
          <VerifiedBadge size={13} />
        </View>
        <Text variant="caption" color={theme.colors.text.secondary} numberOfLines={1} style={styles.preview}>{preview}</Text>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#000' },
  text: { flex: 1, marginLeft: 12 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  preview: { marginTop: 2 },
});
