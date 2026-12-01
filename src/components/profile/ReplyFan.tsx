import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, findNodeHandle, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { useTheme } from '../../theme';
import { useT } from '../../i18n/store';
import { Text } from '../ui/Text';
import { CachedImage } from '../ui/CachedImage';
import { FormattedText } from '../ui/FormattedText';
import { CARD_EDGE_RIGHT } from '../navigation/cardDismissEdges';
import { isCutoutCapableUrl } from '../../utils/mediaKind';
import { triggerHaptic } from '../../utils/haptics';
import { useConnectivityStore } from '../../services/connectivityMonitor';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';
import { heldReplyKey, holdShared, type HeldItem } from '../../store/profileHoldStore';
import { useHoldToMenu } from './holdGesture';

/**
 * «Ответы» as a fan of cards, the way the owner's reference lays a post's photos out: one card
 * upright in the middle, its neighbours tilted out to the sides behind it. A sideways drag moves the
 * fan; a tap on the middle card opens its thread, a tap on a side card brings it to the middle, and
 * holding the middle card opens its menu (ProfilePostMenu.tsx). A card is the reply and nothing
 * else: its sticker or GIF, or its text. With three replies or more the fan opens on the second one,
 * so it opens balanced, the newest on the left.
 *
 * COST. Only the cards within two places of the middle are mounted, so thirty replies are five cards.
 * The fan's position is one shared value, moved by the pan on the UI thread; React renders again only
 * when another card comes to the middle (the stacking order and the mounted window change). Only the
 * middle card's GIF or sticker plays, and only while the tab and the screen are on show.
 *
 * GESTURES. A pushed profile closes with a swipe to the right from anywhere (CardDismissSurface,
 * 12 pt). The fan claims a sideways drag at 8 pt, so on the fan the fan wins; at the first card it
 * claims only drags to the left, so a swipe to the right there still closes the profile, the way a
 * paged view hands over to the swipe back at its first page. It stays out of the right-edge strip
 * that closes the profile with a swipe to the left. A vertical drag fails it at 12 pt and stays the
 * page's scroll.
 *
 * The hold on the middle card is the profile's hold-and-slide (holdGesture.ts): once it has opened the
 * menu the finger can slide onto a button and let go there. A hold that activates cancels this fan's pan
 * for that touch (RNGH cancels every gesture of the touch that had not activated yet), so a sideways
 * slide toward a button never moves the fan; the pan also does nothing while a hold is open (`active`),
 * as it did with the old `held` flag. Before 400 ms the pan wins as it always did: 8 pt sideways
 * activates it and cancels the hold, which would itself fail at 10 pt.
 */

export interface ReplyFanCard {
  id: string;
  postId: string;
  /** A GIF or sticker URL, or null for a text reply. */
  gif: string | null;
  body: string;
}

/** Cards mounted on each side of the middle one. The second ones are hidden, ready to come in. */
const WINDOW = 2;
const SPRING = { damping: 20, stiffness: 190, mass: 0.8 };
const RADIUS = 22;
/** A card's corners: its hold menu lights it with the same ones (ProfilePostMenu.tsx). */
export const REPLY_CARD_RADIUS = RADIUS;
/** Room above and below the cards for the corners of the tilted ones. */
const STAGE_PAD = 30;
const TEXT_PAD_H = 18;
const TEXT_PAD_V = 22;
/** Sideways travel that takes the drag: under the profile's own 12 pt (see GESTURES). */
const CLAIM_X = 8;
const FAIL_Y = 12;
const ACTIVATE = [{ name: 'activate' }];

/** Where a card sits `d` places from the middle: out to the side, a little down and turned, smaller, and gone past the first place. */
function cardPose(d: number, step: number) {
  'worklet';
  const a = Math.abs(d);
  return {
    opacity: interpolate(a, [1, 1.8], [1, 0], Extrapolation.CLAMP),
    transform: [
      { translateX: interpolate(d, [-2, -1, 0, 1, 2], [-1.3 * step, -step, 0, step, 1.3 * step], Extrapolation.CLAMP) },
      { translateY: interpolate(a, [0, 1, 2], [0, 10, 18], Extrapolation.CLAMP) },
      { rotate: `${interpolate(d, [-2, -1, 0, 1, 2], [-12, -8, 0, 8, 12], Extrapolation.CLAMP)}deg` },
      { scale: interpolate(a, [0, 1, 2], [1, 0.9, 0.82], Extrapolation.CLAMP) },
    ],
  };
}

export const ReplyFan = memo(function ReplyFan({
  cards,
  onOpen,
  onHold,
  playing,
}: {
  cards: ReplyFanCard[];
  onOpen: (postId: string) => void;
  /** The middle card was held: where it is, where the finger is, and its view for the menu's snapshot. */
  onHold?: (card: ReplyFanCard, held: HeldItem) => void;
  /** The tab is the selected one: the middle card's GIF or sticker may play. */
  playing: boolean;
}) {
  const theme = useTheme();
  const t = useT();
  const focused = useIsFocused();
  const { width } = useWindowDimensions();
  // Half the screen wide, so the tilted neighbours fit inside it on a phone: about 200 x 260 pt.
  const cardW = Math.min(Math.round(width * 0.5), 230);
  const cardH = Math.round(cardW * 1.3);
  const step = Math.round(cardW * 0.44);
  const last = cards.length - 1;
  const home = cards.length >= 3 ? 1 : 0;

  const [front, setFront] = useState(home);
  const pos = useSharedValue(home);
  const start = useSharedValue(0);
  // A card's hold has opened its menu and the finger is still down (holdGesture.ts): the fan stays where
  // it is until the finger is lifted.
  const held = holdShared().active;
  const frontRef = useRef(front);
  const cardsRef = useRef(cards);
  const onOpenRef = useRef(onOpen);
  const onHoldRef = useRef(onHold);
  // Until the reader moves the fan, a refreshed page opens balanced again instead of following a card.
  const touchedRef = useRef(false);
  useLayoutEffect(() => {
    cardsRef.current = cards;
    onOpenRef.current = onOpen;
    onHoldRef.current = onHold;
  });

  const onFront = useCallback((i: number) => {
    frontRef.current = i;
    setFront(i);
  }, []);
  const markTouched = useCallback(() => {
    touchedRef.current = true;
  }, []);
  const tick = useCallback(() => triggerHaptic('selection'), []);

  // React renders again when another card comes to the middle, not on every frame of the drag.
  useAnimatedReaction(
    () => Math.max(0, Math.min(last, Math.round(pos.value))),
    (now, prev) => {
      if (now !== prev) runOnJS(onFront)(now);
    },
    [last],
  );

  // A refreshed page (a new reply on top, one deleted) keeps the card the reader is on in the middle.
  const seenRef = useRef({ cards, front });
  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = { cards, front };
    if (seen.cards === cards) return;
    let next = home;
    if (touchedRef.current) {
      const id = seen.cards[seen.front]?.id;
      const found = id ? cards.findIndex((c) => c.id === id) : -1;
      next = found >= 0 ? found : Math.min(seen.front, cards.length - 1);
    }
    if (next !== front) {
      pos.value = next;
      onFront(next);
    }
  }, [cards, front, home, pos, onFront]);

  const onTap = useCallback((i: number) => {
    const card = cardsRef.current[i];
    if (!card) return;
    if (i === frontRef.current) {
      onOpenRef.current(card.postId);
      return;
    }
    touchedRef.current = true;
    triggerHaptic('light');
    pos.value = withSpring(i, SPRING);
  }, [pos]);
  const onHoldCard = useCallback((i: number, heldItem: HeldItem) => {
    const card = cardsRef.current[i];
    if (card && i === frontRef.current) onHoldRef.current?.(card, heldItem);
  }, []);

  const atStart = front === 0;
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ right: -CARD_EDGE_RIGHT })
        .activeOffsetX(atStart ? [-CLAIM_X, 9999] : [-CLAIM_X, CLAIM_X])
        .failOffsetY([-FAIL_Y, FAIL_Y])
        .onStart((e) => {
          if (held.value) return;
          // From where the fan is now (it may still be settling), without the travel that claimed it.
          start.value = pos.value + e.translationX / step;
          runOnJS(markTouched)();
        })
        .onUpdate((e) => {
          if (held.value) return;
          const raw = start.value - e.translationX / step;
          // A little give past either end, like a scroll view's edge.
          pos.value = raw < 0 ? raw * 0.25 : raw > last ? last + (raw - last) * 0.25 : raw;
        })
        .onEnd((e) => {
          if (held.value) return;
          const from = Math.round(start.value);
          // A flick carries on, up to two cards.
          const flung = Math.round(pos.value - (e.velocityX / step) * 0.15);
          const target = Math.max(0, Math.min(last, Math.max(from - 2, Math.min(from + 2, flung))));
          pos.value = withSpring(target, { ...SPRING, velocity: -e.velocityX / step });
          if (target !== from) runOnJS(tick)();
        }),
    [atStart, step, last, pos, start, held, markTouched, tick],
  );

  const lo = Math.max(0, front - WINDOW);
  const hi = Math.min(last, front + WINDOW);
  const order: number[] = [];
  for (let i = lo; i <= hi; i++) order.push(i);
  // The farthest first, so the middle card is drawn last, on top.
  order.sort((a, b) => Math.abs(b - front) - Math.abs(a - front));

  const surface = theme.colors.background.elevated;
  const border = theme.isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.07)';
  // The cards behind are shaded a little, which is most of what makes them read as behind.
  const shade = theme.isDark ? 0.32 : 0.08;
  const live = playing && focused;
  const stickerLabel = t('profile.reply_sticker');

  return (
    <GestureDetector gesture={pan}>
      <View style={[styles.stage, { height: cardH + STAGE_PAD * 2 }]}>
        {order.map((i) => (
          <FanCard
            key={cards[i].id}
            index={i}
            rest={i - front}
            card={cards[i]}
            pos={pos}
            step={step}
            width={cardW}
            height={cardH}
            surface={surface}
            border={border}
            shade={shade}
            isFront={i === front}
            reachable={Math.abs(i - front) <= 1}
            playing={live && i === front}
            stickerLabel={stickerLabel}
            onTap={onTap}
            onHold={onHold ? onHoldCard : undefined}
          />
        ))}
      </View>
    </GestureDetector>
  );
});

const FanCard = memo(function FanCard({
  index,
  rest,
  card,
  pos,
  step,
  width,
  height,
  surface,
  border,
  shade,
  isFront,
  reachable,
  playing,
  stickerLabel,
  onTap,
  onHold,
}: {
  index: number;
  /** Places from the middle when it rendered: its pose for the first run on the JS thread. */
  rest: number;
  card: ReplyFanCard;
  pos: SharedValue<number>;
  step: number;
  width: number;
  height: number;
  surface: string;
  border: string;
  shade: number;
  isFront: boolean;
  /** The middle card and the two beside it; the hidden ones take no touches. */
  reachable: boolean;
  playing: boolean;
  stickerLabel: string;
  onTap: (index: number) => void;
  /** Only the middle card opens a menu when held. */
  onHold?: (index: number, held: HeldItem) => void;
}) {
  // The first run is on the JS thread, where reading `pos` waits for the UI thread (workletGuards.ts),
  // so it poses the card where it rests. `rest` is left out of the dependencies: only that run reads it.
  //
  // While its hold menu shows this card moved into view (HeldItemLayer.tsx), the card is hidden, here
  // and not by a static opacity, which this style's own `opacity` would override. No render for it.
  const hidden = holdShared().hidden;
  const key = heldReplyKey(card.id);
  const pose = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return cardPose(rest, step);
    const p = cardPose(index - pos.value, step);
    return hidden.get() === key ? { ...p, opacity: 0 } : p;
  }, [index, step, key]);
  const shadeStyle = useAnimatedStyle(() => {
    const d = UI_RUNTIME_MAPPERS && !globalThis._WORKLET ? rest : index - pos.value;
    return { opacity: interpolate(Math.abs(d), [0, 1], [0, shade], Extrapolation.CLAMP) };
  }, [index, shade]);
  // A Pressable would take the touch from the fan's pan on Android, so the tap and the hold are
  // gestures too. The hold comes first: a tap is a touch that was lifted before it. The hold is the
  // profile's hold-and-slide (holdGesture.ts); when it starts, the card is measured for its menu.
  const canHold = isFront && !!onHold;
  const faceRef = useRef<View>(null);
  const holdHere = useCallback((x: number, y: number) => {
    const node = faceRef.current;
    if (!node || !onHold) return;
    node.measure((_fx, _fy, w, h, px, py) => {
      if (!(w > 0 && h > 0)) return;
      onHold(index, { rect: { x: px, y: py, width: w, height: h }, finger: { x, y }, capture: () => findNodeHandle(node) });
    });
  }, [onHold, index]);
  const hold = useHoldToMenu(onHold ? holdHere : undefined, canHold);
  const gesture = useMemo(() => {
    const tap = Gesture.Tap()
      .maxDistance(10)
      .onEnd((_e, ok) => {
        if (ok) runOnJS(onTap)(index);
      });
    if (!onHold) return tap;
    return Gesture.Exclusive(hold, tap);
  }, [onTap, onHold, hold, index]);
  const onAction = useCallback(() => onTap(index), [onTap, index]);
  const cutout = !!card.gif && isCutoutCapableUrl(card.gif);
  return (
    <Reanimated.View
      pointerEvents={reachable ? 'auto' : 'none'}
      accessibilityElementsHidden={!reachable}
      importantForAccessibility={reachable ? 'auto' : 'no-hide-descendants'}
      style={[styles.card, { width, height, marginLeft: -width / 2, marginTop: -height / 2, backgroundColor: surface }, pose]}
    >
      {/* Measured and snapshotted for the hold menu: the card's whole face, on the card's surface,
          which the menu draws under the snapshot (`plate`). `collapsable={false}`: it has a ref. */}
      <View ref={faceRef} collapsable={false} style={[styles.face, { borderColor: border }]}>
        {card.gif ? (
          <MediaFace uri={card.gif} cutout={cutout} playing={playing} />
        ) : card.body ? (
          <TextFace body={card.body} height={height} />
        ) : (
          <EmptyFace />
        )}
        <Reanimated.View pointerEvents="none" style={[styles.shade, shadeStyle]} />
      </View>
      <GestureDetector gesture={gesture}>
        <View
          style={StyleSheet.absoluteFill}
          accessible
          accessibilityRole="button"
          accessibilityLabel={card.gif ? (cutout ? stickerLabel : 'GIF') : card.body || undefined}
          accessibilityState={{ selected: isFront }}
          accessibilityActions={ACTIVATE}
          onAccessibilityAction={onAction}
        />
      </GestureDetector>
    </Reanimated.View>
  );
});

/**
 * A sticker on the card's surface, or a GIF filling the card; a short note once it cannot be loaded.
 *
 * Stickers imported before their bytes were kept on our side point at a Telegram path that expires,
 * and a cut-out that fails is invisible. One that failed while the phone was offline is loaded again
 * when the connection comes back (the image is remounted: `attempt` is its key), as in the thread.
 * Only a failed one subscribes.
 */
const MediaFace = memo(function MediaFace({ uri, cutout, playing }: { uri: string; cutout: boolean; playing: boolean }) {
  const theme = useTheme();
  const t = useT();
  const [failed, setFailed] = useState(false);
  const onFailed = useCallback(() => setFailed(true), []);
  const online = useConnectivityStore((s) => (failed ? s.isOnline : true));
  const [attempt, setAttempt] = useState(0);
  const wasOnlineRef = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnlineRef.current;
    wasOnlineRef.current = online;
    if (cameBack && failed) {
      setFailed(false);
      setAttempt((n) => n + 1);
    }
  }, [online, failed]);
  if (failed) {
    return (
      <View style={styles.center} pointerEvents="none">
        <Feather name="image" size={26} color={theme.colors.text.tertiary} />
        {cutout ? (
          <Text variant="caption" color={theme.colors.text.tertiary} align="center">{t('stickers.unavailable')}</Text>
        ) : null}
      </View>
    );
  }
  return (
    <CachedImage
      key={attempt}
      uri={uri}
      style={cutout ? styles.sticker : styles.cover}
      resizeMode={cutout ? 'contain' : 'cover'}
      autoplay={playing}
      onFailed={onFailed}
    />
  );
});

/** Letters or digits of the scripts people write here: a short reply without any is emoji. */
const LETTERS = /[0-9A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;

/** The shorter the reply, the larger it is set: a word fills the card, a paragraph reads as one. */
function textLook(body: string): { size: number; line: number; weight: 'regular' | 'medium' | 'semibold' } {
  const n = body.length;
  if (n <= 12 && !LETTERS.test(body)) return { size: 52, line: 62, weight: 'regular' };
  if (n <= 3) return { size: 44, line: 52, weight: 'semibold' };
  if (n <= 10) return { size: 26, line: 32, weight: 'semibold' };
  if (n <= 40) return { size: 21, line: 28, weight: 'semibold' };
  if (n <= 100) return { size: 18, line: 25, weight: 'medium' };
  if (n <= 180) return { size: 16, line: 22, weight: 'regular' };
  return { size: 15, line: 21, weight: 'regular' };
}

const TextFace = memo(function TextFace({ body, height }: { body: string; height: number }) {
  const theme = useTheme();
  const look = textLook(body);
  // As many lines as the card holds, so a long reply ends in an ellipsis instead of under the edge.
  const lines = Math.max(1, Math.floor((height - TEXT_PAD_V * 2) / look.line));
  return (
    <View style={styles.textWrap} pointerEvents="none">
      <FormattedText
        numberOfLines={lines}
        color={theme.colors.text.primary}
        style={{ fontSize: look.size, lineHeight: look.line, fontFamily: theme.fontFamily[look.weight], textAlign: 'center' }}
      >
        {body}
      </FormattedText>
    </View>
  );
});

function EmptyFace() {
  const theme = useTheme();
  return (
    <View style={styles.center} pointerEvents="none">
      <Feather name="message-square" size={28} color={theme.colors.text.tertiary} />
    </View>
  );
}

const styles = StyleSheet.create({
  // Over the page's 16 pt side padding: the tilted cards are inside it, so their outer edges take
  // touches on Android too (it does not deliver touches outside a parent's bounds).
  stage: { marginHorizontal: -16 },
  card: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    borderRadius: RADIUS,
    // An opaque background under the shadow: iOS then draws it from a path instead of offscreen.
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 8 } },
      android: { elevation: 6 },
      default: {},
    }),
  },
  face: { flex: 1, borderRadius: RADIUS, borderWidth: 1, overflow: 'hidden' },
  shade: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  cover: { width: '100%', height: '100%' },
  sticker: { position: 'absolute', left: '14%', right: '14%', top: '14%', bottom: '14%' },
  textWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: TEXT_PAD_H, paddingVertical: TEXT_PAD_V },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16 },
});
