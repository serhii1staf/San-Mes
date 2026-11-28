/**
 * The two mini-app menus of the San AI chat: the «Команды» drawer over the input, and the card with
 * the user's mini-apps that «Управление» puts in the conversation.
 *
 * ── WHY (Nov 2026) ────────────────────────────────────────────────────────────────────────────────
 *
 * Asked: the theme previews in this chat were redone and look «солидно, модно»; do the same for the
 * mini-app menus, and make the commands menu slide up from below and settle over the input field
 * smoothly. The drawer was a conditional render with no motion at all (its comment said
 * LayoutAnimation; nothing ever configured it), and both menus were flat lists in 16 pt boxes with a
 * 1 pt border.
 *
 * Now they share the look of `ThemePreviewCard` (AiActionPreview.tsx): 24 pt continuous corners, a
 * hairline edge, a soft glow of the accent from the top, round tinted tiles for icons, and the same
 * rows of title over a quieter description.
 *
 * The drawer is opaque and sits in a clipped window of exactly its final rectangle. It slides up
 * from below the window's bottom edge on a spring and back down faster than it came, on the native
 * driver. There is no opacity: a fade let the transcript show through the menu and left a cut-off
 * remnant of text at unmount. With liquid glass on (iOS) this also keeps the glass alive (an alpha
 * on a glass view or its parent discards the glass).
 */
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text as RNText, View, type LayoutChangeEvent } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme';
import { Text } from '../ui/Text';
import { GlassBg } from '../ui/LiquidGlass';
import { emojiTextStyle } from '../ui/emojiText';

export interface AiCommand {
  id: string;
  icon: string;
  label: string;
  description: string;
}

/** Until the menu has been measured, how far down it waits: out of its window whatever its height. */
const PARKED = 600;

export const AiCommandsMenu = memo(function AiCommandsMenu({
  open,
  commands,
  onPick,
  glass,
}: {
  open: boolean;
  commands: AiCommand[];
  onPick: (id: string) => void;
  glass: boolean;
}) {
  const theme = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(false);
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    setHeight((prev) => (prev === h ? prev : h));
  }, []);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (unmountTimer.current) { clearTimeout(unmountTimer.current); unmountTimer.current = null; }
    if (open) {
      setMounted(true);
      Animated.spring(progress, { toValue: 1, damping: 28, stiffness: 320, mass: 0.9, useNativeDriver: true }).start();
      return;
    }
    Animated.timing(progress, { toValue: 0, duration: 190, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
    // Backstop: an animation that is interrupted never reports `finished`, and a menu that stays mounted
    // after it has gone is what is left on screen.
    unmountTimer.current = setTimeout(() => setMounted(false), 400);
  }, [open, progress]);
  useEffect(() => () => { if (unmountTimer.current) clearTimeout(unmountTimer.current); }, []);

  if (!mounted) return null;

  const accent = theme.colors.accent.primary;
  const line = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';
  // ── IT COMES OUT OF A SLIT, IT DOES NOT FADE (Nov 2026) ────────────────────────────────────────────
  //
  // Reported: the menu left with an artefact, some text staying behind. It faded: a surface at partial
  // alpha shows the messages under it, so while it rose and while it went, the transcript's text
  // printed through the menu's, and at the end of the close what had not yet faded was cut off at once.
  //
  // Now the menu is opaque the whole way. It sits in a window that is exactly its final rectangle,
  // clipped, and slides up inside it from below the window's bottom edge (the top of the input), and
  // back down into it: nothing is seen outside the window, nothing is translucent, and it has left
  // completely by the time it is unmounted. No opacity also keeps a glass surface alive.
  const slide = progress.interpolate({ inputRange: [0, 1], outputRange: [height > 0 ? height + 2 : PARKED, 0] });

  return (
    <View pointerEvents="box-none" style={styles.window}>
      <Animated.View
        onLayout={onLayout}
        pointerEvents={open ? 'auto' : 'none'}
        style={[styles.menu, { borderColor: line }, !glass && { backgroundColor: theme.colors.background.elevated }, { transform: [{ translateY: slide }] }]}
      >
      {glass ? <GlassBg borderRadius={24} colorScheme={theme.isDark ? 'dark' : 'light'} /> : null}
      <LinearGradient pointerEvents="none" colors={[accent + '26', accent + '00']} style={styles.glow} />
      {commands.map((c, i) => (
        <Pressable
          key={c.id}
          onPress={() => onPick(c.id)}
          accessibilityRole="button"
          accessibilityLabel={c.label}
          style={({ pressed }) => [styles.cmdRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line }, pressed && { backgroundColor: accent + '14' }]}
        >
          <View style={[styles.tile, { backgroundColor: accent + '24' }]}>
            <Feather name={c.icon as never} size={18} color={accent} />
          </View>
          <View style={styles.cmdText}>
            <Text weight="semibold" numberOfLines={2} style={styles.cmdLabel}>{c.label}</Text>
            <Text numberOfLines={2} color={theme.colors.text.tertiary} style={styles.cmdDesc}>{c.description}</Text>
          </View>
          <Feather name="chevron-right" size={18} color={theme.colors.text.tertiary} />
        </Pressable>
      ))}
      </Animated.View>
    </View>
  );
});

export interface AiMiniApp {
  id: string;
  name: string;
  emoji: string;
  description?: string | null;
}

/**
 * The user's mini-apps as one card: a header with the count, a row per app with a round action each
 * for share, edit and delete (delete in red). Empty, it is a card with a hint instead of a bare line.
 */
export const MiniAppManageCard = memo(function MiniAppManageCard({
  apps,
  title,
  emptyText,
  labels,
  onShare,
  onEdit,
  onDelete,
}: {
  apps: AiMiniApp[];
  title: string;
  emptyText: string;
  labels: { share: string; edit: string; delete: string };
  onShare: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const theme = useTheme();
  const accent = theme.colors.accent.primary;
  const line = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';
  const quiet = theme.isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)';

  return (
    <View style={[styles.card, { backgroundColor: theme.colors.background.elevated, borderColor: line }]}>
      <LinearGradient pointerEvents="none" colors={[accent + '22', accent + '00']} style={styles.glow} />
      {apps.length === 0 ? (
        <View style={styles.empty}>
          <View style={[styles.tile, { backgroundColor: accent + '24' }]}>
            <Feather name="grid" size={18} color={accent} />
          </View>
          <Text color={theme.colors.text.secondary} style={styles.emptyText}>{emptyText}</Text>
        </View>
      ) : (
        <>
          <View style={styles.header}>
            <Text weight="semibold" color={theme.colors.text.tertiary} style={styles.headerTitle}>{title}</Text>
            <View style={[styles.count, { backgroundColor: accent + '24' }]}>
              {/* A plain RN Text with a line height equal to its own size and no font padding: the app's
                  Text carries a taller line box (and Android's font padding on top), which put the digits
                  below the middle of the pill. */}
              <RNText allowFontScaling={false} style={[styles.countText, { color: accent }]}>{apps.length}</RNText>
            </View>
          </View>
          {apps.map((app, i) => (
            <View key={app.id} style={[styles.appRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line }]}>
              <View style={[styles.appTile, { backgroundColor: accent + '1F' }]}>
                <RNText style={emojiTextStyle(22)} allowFontScaling={false}>{app.emoji}</RNText>
              </View>
              <View style={styles.cmdText}>
                <Text weight="semibold" numberOfLines={1} style={styles.cmdLabel}>{app.name}</Text>
                {app.description ? <Text numberOfLines={1} color={theme.colors.text.tertiary} style={styles.cmdDesc}>{app.description}</Text> : null}
              </View>
              <Pressable onPress={() => onShare(app.id)} accessibilityRole="button" accessibilityLabel={labels.share} hitSlop={4} style={[styles.round, { backgroundColor: quiet }]}>
                <Feather name="share" size={14} color={theme.colors.text.primary} />
              </Pressable>
              <Pressable onPress={() => onEdit(app.id)} accessibilityRole="button" accessibilityLabel={labels.edit} hitSlop={4} style={[styles.round, { backgroundColor: quiet }]}>
                <Feather name="edit-2" size={14} color={theme.colors.text.primary} />
              </Pressable>
              <Pressable onPress={() => onDelete(app.id)} accessibilityRole="button" accessibilityLabel={labels.delete} hitSlop={4} style={[styles.round, { backgroundColor: 'rgba(255,69,58,0.14)' }]}>
                <Feather name="trash-2" size={14} color="#FF453A" />
              </Pressable>
            </View>
          ))}
        </>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  // The window the menu slides in: its final rectangle, clipped, with the gap above the input.
  window: { marginBottom: 10, borderRadius: 24, borderCurve: 'continuous', overflow: 'hidden' },
  menu: { borderRadius: 24, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  card: { marginTop: 6, borderRadius: 24, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  glow: { position: 'absolute', left: 0, right: 0, top: 0, height: 90 },
  cmdRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  tile: { width: 40, height: 40, borderRadius: 14, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  cmdText: { flex: 1, minWidth: 0 },
  cmdLabel: { fontSize: 14, lineHeight: 18 },
  cmdDesc: { fontSize: 12, lineHeight: 16, marginTop: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  headerTitle: { fontSize: 11, letterSpacing: 0.4, textTransform: 'uppercase' },
  count: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 12, lineHeight: 14, fontWeight: '700', textAlign: 'center', textAlignVertical: 'center', includeFontPadding: false },
  appRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 14 },
  appTile: { width: 44, height: 44, borderRadius: 15, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', marginRight: 4 },
  round: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  emptyText: { flex: 1, fontSize: 13, lineHeight: 18 },
});
