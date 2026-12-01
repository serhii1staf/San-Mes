import React, { useCallback, useEffect, useRef } from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import type { LayoutChangeEvent, TextInputProps, TextStyle } from 'react-native';
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';

/**
 * The magnifier and the placeholder of a search field, centred in it the way Telegram does it.
 *
 * Idle (empty, not focused) the icon and the placeholder sit in the middle of the field as one group.
 * On focus, or while there is text, the group slides to the left edge, where the text is typed; it
 * slides back when the field is left empty.
 *
 * Renders three children into the field's own row, which keeps its padding, colours and trailing
 * buttons: the group (absolutely positioned, under the input, touches pass through it), a slot of the
 * icon's width where the icon used to be, so the input stays exactly where it was, and the input.
 *
 * ── NO RE-RENDER FOR THE MOVE ──────────────────────────────────────────────────────────────────
 *
 * The move is one shared value animated on the UI thread. Focus is kept in a ref, so focusing the
 * field renders nothing: on the Search tab a render at that moment is what used to push the field's
 * first keyboard frame out of the keyboard's own animation. The widths come from `onLayout`, written
 * to shared values, and only change with the field's width or the placeholder.
 *
 * ── THE FIRST FRAME NEEDS NO MEASUREMENT ───────────────────────────────────────────────────────
 *
 * The group is laid out where it starts (centred by flex, or at the left for a field that mounts
 * focused or with text), so it is in the right place before anything is measured, and the transform
 * is the distance from there. Until the group first moves the style is `{}`: nothing is written to
 * the view at rest (see `useMessageGestures` on why a written prop costs something in every commit).
 */

/** The move. Short and decelerating, as the system search fields do it. */
const MOVE = { duration: 200, easing: Easing.out(Easing.cubic) };

export type CenteredSearchInputProps = TextInputProps & {
  value: string;
  placeholder: string;
  /** The placeholder's colour. The native placeholder is kept, transparent, for screen readers. */
  placeholderTextColor: string;
  /** The field's magnifier as it was in the row. Icon glyphs are 1 em wide, so its slot is `iconSize`. */
  icon: React.ReactNode;
  iconSize: number;
  /** The space between the icon and the input in the row (the row's `gap`, or the input's margin). */
  iconGap: number;
  /** The row's left padding: where the icon sits when the group is at the left. */
  insetLeft: number;
  /**
   * For a field whose height animates (the chat list squashes its field on scroll): 0 = full height,
   * 1 = flat. A group centred by layout would then change its frame every scroll frame, and each
   * change is a layout event sent to JS, so the group takes a fixed box of the resting height instead
   * and follows the field's centre with a transform. `height` is the field's resting height, border
   * included; `border` its border width.
   */
  squash?: { progress: SharedValue<number>; height: number; border: number };
  /**
   * Milliseconds to wait before going back to the centre. For a field that is unmounted right after
   * it loses focus, so the group does not start to move just before it disappears.
   */
  recentreDelay?: number;
};

// Not memoized: every caller passes a new icon element and style array on each render, so a memo
// would never hit.
export function CenteredSearchInput({
  value,
  placeholder,
  placeholderTextColor,
  icon,
  iconSize,
  iconGap,
  insetLeft,
  squash,
  recentreDelay = 0,
  autoFocus,
  style,
  onFocus,
  onBlur,
  ...inputProps
}: CenteredSearchInputProps) {
  const hasText = value.length > 0;
  // Where the group is laid out, fixed for the life of the field (see the note above).
  const startsLeft = useRef(!!autoFocus || hasText).current;
  // 0 = centred, 1 = at the left.
  const progress = useSharedValue(startsLeft ? 1 : 0);
  const moved = useSharedValue(false);
  const boxWidth = useSharedValue(0);
  const groupWidth = useSharedValue(0);
  const focusedRef = useRef(!!autoFocus);
  const hasTextRef = useRef(hasText);
  // The last target, kept on JS: reading `progress.value` here would be a synchronous call into the
  // UI runtime. Also keeps a repeated focus or blur event from restarting the move or its delay.
  const targetRef = useRef(startsLeft ? 1 : 0);

  const settle = useCallback(() => {
    const target = focusedRef.current || hasTextRef.current ? 1 : 0;
    if (target === targetRef.current) return;
    targetRef.current = target;
    progress.value = target === 0 && recentreDelay > 0
      ? withDelay(recentreDelay, withTiming(0, MOVE))
      : withTiming(target, MOVE);
  }, [progress, recentreDelay]);

  // Text cleared by a button while the field is not focused goes back to the centre too.
  useEffect(() => {
    if (hasTextRef.current === hasText) return;
    hasTextRef.current = hasText;
    settle();
  }, [hasText, settle]);

  const handleFocus = useCallback<NonNullable<TextInputProps['onFocus']>>((e) => {
    focusedRef.current = true;
    settle();
    onFocus?.(e);
  }, [settle, onFocus]);

  const handleBlur = useCallback<NonNullable<TextInputProps['onBlur']>>((e) => {
    focusedRef.current = false;
    settle();
    onBlur?.(e);
  }, [settle, onBlur]);

  const onBoxLayout = useCallback((e: LayoutChangeEvent) => {
    boxWidth.value = e.nativeEvent.layout.width;
  }, [boxWidth]);
  const onGroupLayout = useCallback((e: LayoutChangeEvent) => {
    groupWidth.value = e.nativeEvent.layout.width;
  }, [groupWidth]);

  const squashProgress = squash?.progress;
  const squashHeight = squash?.height ?? 0;
  const groupStyle = useAnimatedStyle(() => {
    // The JS-thread first run: the layout already puts the group where it starts.
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return {};
    // Unmeasured, both positions are `insetLeft` and nothing moves.
    const centreX = Math.max(insetLeft, (boxWidth.value - groupWidth.value) / 2);
    const anchorX = startsLeft ? insetLeft : centreX;
    const x = centreX + (insetLeft - centreX) * progress.value - anchorX;
    // The field shrinks from the bottom, so its centre rises by half of what it loses.
    const y = squashProgress ? (-squashHeight / 2) * squashProgress.value : 0;
    if (!moved.value) {
      if (x === 0 && y === 0) return {};
      moved.value = true;
    }
    // Always written once moved: on iOS a prop dropped from a style keeps its last value.
    return { transform: [{ translateX: x }, { translateY: y }] };
  });

  // The placeholder in the input's own font, so it sits where the typed text will start.
  const flat = StyleSheet.flatten(style) ?? {};
  const fontStyle: TextStyle = {
    fontFamily: flat.fontFamily,
    fontSize: flat.fontSize,
    fontWeight: flat.fontWeight,
    fontStyle: flat.fontStyle,
    letterSpacing: flat.letterSpacing,
    includeFontPadding: flat.includeFontPadding,
  };

  return (
    <>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onLayout={onBoxLayout}
        style={[
          styles.box,
          squash ? { top: 0, height: squash.height - 2 * squash.border } : styles.boxFill,
          { paddingHorizontal: insetLeft, alignItems: startsLeft ? 'flex-start' : 'center' },
        ]}
      >
        <Reanimated.View onLayout={onGroupLayout} style={[styles.group, groupStyle]}>
          <View style={[styles.iconSlot, { width: iconSize, marginRight: iconGap }]}>{icon}</View>
          <Text
            numberOfLines={1}
            style={[fontStyle, styles.text, { color: placeholderTextColor }, hasText ? styles.hidden : null]}
          >
            {placeholder}
          </Text>
        </Reanimated.View>
      </View>
      <View style={{ width: iconSize }} />
      <TextInput
        {...inputProps}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        placeholderTextColor="transparent"
        onFocus={handleFocus}
        onBlur={handleBlur}
        // No horizontal padding: Android's text-field theme adds a few dp on each side, which would
        // put the typed text off the placeholder above. iOS has none.
        style={[style, styles.inputNoInset]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  box: { position: 'absolute', left: 0, right: 0, justifyContent: 'center' },
  boxFill: { top: 0, bottom: 0 },
  group: { flexDirection: 'row', alignItems: 'center' },
  iconSlot: { alignItems: 'center' },
  text: { flexShrink: 1 },
  hidden: { opacity: 0 },
  inputNoInset: { paddingHorizontal: 0 },
});
