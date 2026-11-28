/**
 * Hold menu for the San AI and music chats: Copy, Delete and Share. Delete only removes the entry
 * from this device's saved history; nothing is sent anywhere.
 *
 * It is the user chat's menu (`MessageContextMenu`): the same `ActionMenu` card, on the right of the
 * screen (`align="end"`), the held item lifted 1.04 in a cut-out of the dim, the iOS blur with a
 * snapshot of the held item above it (`captureHeld`; the live item is hidden while the snapshot is
 * up), and the lit cut-out clipped to the band between the header and the composer.
 *
 * ── PRESS-DRAG-RELEASE, AS IN THE USER CHAT (Nov 2026) ───────────────────────
 *
 * Reported: in the user chat one can hold a message and, without lifting the finger, slide onto an
 * action and let go; here the slide scrolled the chat behind. The hold was a `Pressable`, whose
 * long press ends the touch's part in the menu: the list kept the finger. Now the hold is the user
 * chat's gesture (`useMessageGestures`): an RNGH `LongPress` that, once active, keeps the finger
 * from the list, reads the zones `ActionMenu` publishes and highlights the action under the finger;
 * a release over one, after the finger has moved (`DRAG_ARM_DISTANCE`), runs it. The limits are the
 * same: 20 pt of travel before the menu opens fails the hold (a scroll), none after.
 *
 * The menu is an in-screen overlay, not a `Modal`, as in the user chat: the finger that opened it
 * stays on the screen's window, and the zones and the finger are measured against the same root.
 *
 * `HeldView` wraps a whole entry (the bubble with its cards, chips and lists), so every entry can be
 * held and removed, not only text.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, findNodeHandle, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, { makeMutable, runOnJS, useAnimatedStyle, withSpring } from 'react-native-reanimated';
import { triggerHaptic } from '../../utils/haptics';
import { ActionMenu, type ActionMenuAnchor, type ActionMenuHandle, type ActionMenuItem, type ActionMenuZone } from '../ui/ActionMenu';
import { LongMessageCopy } from '../ui/MessageContextMenu';
import { useT } from '../../i18n/store';

export type LocalHoldAction = 'copy' | 'delete' | 'share';

export interface LocalHoldTarget {
  id: string;
  /** Text for Copy and Share; empty hides both. */
  text: string;
  /** The held view's rect in page coordinates. */
  anchor: ActionMenuAnchor;
  /** Native tag of the held view, for the snapshot. */
  node: number | null;
  /** The bubble's look, for the copy of a text too tall to be shown whole (as the user chat's). */
  look?: HoldLook;
  /** A copy of an entry too tall to be shown whole, when it is not a text (the music chat's tracks). */
  renderCopy?: HoldCopy;
}

export interface HoldLook {
  color: string;
  textColor: string;
  radius: number;
}

/** Drawn above the card for an item too tall to be shown whole (`longPreview` in ActionMenu). */
export type HoldCopy = (maxHeight: number, close: () => void) => React.ReactNode;

export interface HoldOptions {
  look?: HoldLook;
  /** Points at the top of the view that are not part of the item (a child's margin). */
  topInset?: number;
  renderCopy?: HoldCopy;
}

export type HoldHandler = (id: string, text: string, view: View | null, opts?: HoldOptions) => void;

// ── THE HELD ITEM LIFTS, AS IN THE USER CHAT (Nov 2026) ──────────────────────────────────────────
//
// Reported: a held theme preview "появляется и исчезает не так, как обычный текст". In the user chat
// the held bubble itself scales to 1.04 on `LIFT_SPRING` inside the lit cut-out (`liftStyle` in
// useMessageGestures) and settles back as the menu closes; the menu's cut-out grows by the same
// 1.04. Here nothing lifted the item: the cut-out grew around a still item, and only an iOS snapshot
// (when one was taken and shown) lifted. Now `LiftView` lifts the held item the same way, on the
// same spring, and follows the same rules: not while a snapshot or a long copy stands in for it
// (`planned`, `still`), again if the snapshot fails, and back to 1 as the close starts.
const LIFT_SPRING = { damping: 15, stiffness: 260, mass: 0.7 };
const holdLiftId = makeMutable('');

/** A view that lifts to 1.04 while it is the held item (see above). Measurable and snapshottable. */
export const LiftView = React.forwardRef<View, { id: string; style?: StyleProp<ViewStyle>; children?: React.ReactNode }>(
  function LiftView({ id, style, children }, ref) {
    const lift = useAnimatedStyle(() => ({
      // Always a transform, so the first lift springs from 1 rather than jumping to its target.
      transform: [{ scale: withSpring(holdLiftId.value === id ? 1.04 : 1, LIFT_SPRING) }],
    }));
    return (
      <Reanimated.View ref={ref as never} collapsable={false} style={[style, lift]}>
        {children}
      </Reanimated.View>
    );
  },
);

// Same numbers as useMessageGestures (see "LETTING GO WITHOUT MOVING CHOOSES NOTHING" there).
const DRAG_ARM_DISTANCE = 12;
const HOLD_SLOP = 20;
const NO_DISTANCE_LIMIT = 100000;

// Only one hold can be in progress, so these are module-level, like the user chat's hold points.
const holdZones = makeMutable<ActionMenuZone[]>([]);
const holdHovered = makeMutable('');
const holdDrag = makeMutable(false);
const holdDownX = makeMutable(0);
const holdDownY = makeMutable(0);
const holdStartX = makeMutable(0);
const holdStartY = makeMutable(0);
const holdArmed = makeMutable(false);
/** The open menu's handler for an action chosen by sliding onto it. */
const dragSink: { current: ((action: string) => void) | null } = { current: null };

function fireDrag(action: string) {
  dragSink.current?.(action);
}

export function useLocalHold() {
  const [target, setTarget] = useState<LocalHoldTarget | null>(null);
  // The id of the entry whose snapshot is up: the live one is hidden under it.
  const [hiddenId, setHiddenId] = useState('');
  const open = useCallback<HoldHandler>((id, text, view, opts) => {
    if (!view) return;
    const topInset = opts?.topInset ?? 0;
    // `measure`'s page position, not `measureInWindow`: on Android the latter is minus the status
    // bar, and the finger's coordinates are the root view's, as `measure`'s are.
    view.measure((_x, _y, width, height, x, y) => {
      setTarget({
        id,
        text,
        anchor: { x, y: y + topInset, width, height: Math.max(1, height - topInset) },
        node: findNodeHandle(view),
        look: opts?.look,
        renderCopy: opts?.renderCopy,
      });
    });
  }, []);
  const close = useCallback(() => {
    setTarget(null);
    setHiddenId('');
  }, []);
  const onPreview = useCallback((state: 'planned' | 'shown' | 'failed' | 'gone' | 'still', id: string) => {
    setHiddenId(state === 'shown' ? id : '');
  }, []);
  return { target, open, close, hiddenId, onPreview };
}

/** A whole entry that can be held: opens the menu, and the same finger can slide onto an action. */
export function HeldView({ id, text, onHold, hidden, anchorRef, anchorTopInset, look, renderCopy, style, children }: {
  id: string;
  text: string;
  onHold: HoldHandler;
  /** Hides this whole view while its snapshot is up; with `anchorRef`, the caller hides the anchor. */
  hidden?: boolean;
  /**
   * The part that is lit, lifted and snapshotted, when it is not the whole entry. The hold works
   * anywhere on the entry, but asked: holding a reply with a theme lit «San AI», «Готово», the
   * preview and the icon carousel, and only the preview should be. See ai.tsx `MessageBubble`.
   */
  anchorRef?: React.RefObject<View | null>;
  /** See `HoldHandler`. */
  anchorTopInset?: number;
  look?: HoldLook;
  renderCopy?: HoldCopy;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const ref = useRef<View>(null);
  // The latest props for the JS callback, so the gesture itself can stay the same object.
  const latest = useRef({ id, text, onHold, anchorRef, anchorTopInset, look, renderCopy });
  latest.current = { id, text, onHold, anchorRef, anchorTopInset, look, renderCopy };
  const start = useCallback(() => {
    const { id: i, text: s, onHold: h, anchorRef: a, anchorTopInset: inset, look: l, renderCopy: rc } = latest.current;
    triggerHaptic('medium');
    h(i, s, a?.current ?? ref.current, { look: l, topInset: a?.current ? inset : 0, renderCopy: rc });
  }, []);
  const gesture = React.useMemo(
    () =>
      Gesture.LongPress()
        .minDuration(300)
        .maxDistance(NO_DISTANCE_LIMIT)
        .shouldCancelWhenOutside(false)
        .onTouchesDown((e) => {
          'worklet';
          const touch = e.allTouches[0];
          if (!touch) return;
          holdDownX.value = touch.absoluteX;
          holdDownY.value = touch.absoluteY;
        })
        .onStart((e) => {
          'worklet';
          holdDrag.value = true;
          holdHovered.value = '';
          holdStartX.value = e.absoluteX;
          holdStartY.value = e.absoluteY;
          holdArmed.value = false;
          runOnJS(start)();
        })
        .onTouchesMove((e, manager) => {
          'worklet';
          const touch = e.allTouches[0];
          if (!touch) return;
          const x = touch.absoluteX;
          const y = touch.absoluteY;
          if (!holdDrag.value) {
            // Not open yet: a finger that travels is a scroll, not a hold.
            const dx = x - holdDownX.value;
            const dy = y - holdDownY.value;
            if (dx * dx + dy * dy > HOLD_SLOP * HOLD_SLOP) manager.fail();
            return;
          }
          if (!holdArmed.value) {
            const dx = x - holdStartX.value;
            const dy = y - holdStartY.value;
            if (dx * dx + dy * dy < DRAG_ARM_DISTANCE * DRAG_ARM_DISTANCE) return;
            holdArmed.value = true;
          }
          const zones = holdZones.value;
          let found = '';
          for (let i = 0; i < zones.length; i++) {
            const z = zones[i];
            if (y >= z.top && y <= z.bottom && (z.left === undefined || z.right === undefined || (x >= z.left && x <= z.right))) {
              found = z.id;
              break;
            }
          }
          if (found !== holdHovered.value) {
            holdHovered.value = found;
            if (found !== '') runOnJS(triggerHaptic)('light');
          }
        })
        .onEnd((_e, success) => {
          'worklet';
          if (!success || !holdArmed.value) return;
          const action = holdHovered.value;
          if (action !== '') runOnJS(fireDrag)(action);
        })
        .onFinalize(() => {
          'worklet';
          holdDrag.value = false;
          holdHovered.value = '';
          holdArmed.value = false;
        }),
    [start],
  );
  return (
    <GestureDetector gesture={gesture}>
      {anchorRef ? (
        // The anchor inside lifts (a `LiftView` the caller places); the entry itself stays.
        <View ref={ref} collapsable={false} style={style}>
          {children}
        </View>
      ) : (
        <LiftView ref={ref} id={id} style={[style, hidden ? styles.hidden : null]}>
          {children}
        </LiftView>
      )}
    </GestureDetector>
  );
}

interface Props {
  target: LocalHoldTarget | null;
  onClose: () => void;
  onAction: (action: LocalHoldAction, target: LocalHoldTarget) => void;
  onPreview: (state: 'planned' | 'shown' | 'failed' | 'gone' | 'still', id: string) => void;
  /** Height of the screen's header: the lit cut-out stops there. */
  topInset: number;
  /** Height of the composer area at the bottom: the lit cut-out stops above it. */
  bottomInset: number;
  radius?: number;
  /** Off for the official channel: its posts are the app's, not the user's history. */
  canDelete?: boolean;
}

export function LocalHoldMenu({ target, onClose, onAction, onPreview, topInset, bottomInset, radius = 20, canDelete = true }: Props) {
  const t = useT();
  const { height: H } = useWindowDimensions();
  const menuRef = useRef<ActionMenuHandle>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const open = !!target;
  // Set by the menu's own mount effect (it runs before this one) when a snapshot or a long copy
  // stands in for the item, which then must not lift (see "THE HELD ITEM LIFTS").
  const standIn = useRef(false);
  const heldKey = target?.id ?? '';
  useEffect(() => {
    if (!heldKey) return;
    // On the frame after the mount, with the menu's own open (see "THE OPEN STARTS ON THE FRAME
    // AFTER THE MOUNT" in ActionMenu).
    const raf = requestAnimationFrame(() => {
      if (!standIn.current) holdLiftId.value = heldKey;
    });
    return () => {
      cancelAnimationFrame(raf);
      standIn.current = false;
      holdLiftId.value = '';
    };
  }, [heldKey]);
  const handlePreview = useCallback((state: 'planned' | 'shown' | 'failed' | 'gone' | 'still') => {
    const id = targetRef.current?.id ?? '';
    if (state === 'planned' || state === 'still') {
      standIn.current = true;
      holdLiftId.value = '';
    } else if (state === 'failed') {
      // Back to the lit cut-out over the live item, lifted as before.
      standIn.current = false;
      holdLiftId.value = id;
    }
    onPreview(state, id);
  }, [onPreview]);
  // The item settles back as the close starts, with the card.
  const handleClosing = useCallback(() => {
    holdLiftId.value = '';
  }, []);
  useEffect(() => {
    if (!open) return;
    // A slide onto an action: the card animates out, then the action runs (as in the user chat).
    dragSink.current = (action: string) => {
      const tg = targetRef.current;
      if (!tg) return;
      const run = () => onActionRef.current(action as LocalHoldAction, tg);
      if (menuRef.current) menuRef.current.dismiss(run);
      else run();
    };
    // Android back closes the card with its animation.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      menuRef.current?.dismiss();
      return true;
    });
    return () => {
      dragSink.current = null;
      sub.remove();
      holdZones.value = [];
    };
  }, [open]);
  if (!target) return null;
  const hasText = !!target.text.trim();
  const top: ActionMenuItem<LocalHoldAction>[] = [];
  if (hasText) top.push({ id: 'copy', icon: { set: 'feather', name: 'copy' }, label: t('common.copy') });
  if (canDelete) top.push({ id: 'delete', icon: { set: 'feather', name: 'trash-2' }, label: t('common.delete'), destructive: true });
  // A row under the cells, as the user chat has its list: the system share sheet, nothing is sent by us.
  const items: ActionMenuItem<LocalHoldAction>[] = hasText
    ? [{ id: 'share', icon: { set: 'feather', name: 'share' }, label: t('common.share') }]
    : [];
  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <ActionMenu<LocalHoldAction>
        ref={menuRef}
        anchor={target.anchor}
        spotlightRadius={radius}
        spotlightBounds={{ top: topInset, bottom: H - bottomInset }}
        spotlightLift={1.04}
        captureHeld={() => target.node}
        // A text too tall to be shown whole opens as the user chat's scrolled copy above the card,
        // not as a snapshot of the whole bubble (that is what made a long reply slow to open).
        longPreview={target.renderCopy ?? (target.look ? (maxHeight, closeCopy) => (
          <LongMessageCopy
            message={{ text: target.text, imageUrls: [] }}
            maxHeight={maxHeight}
            color={target.look!.color}
            textColor={target.look!.textColor}
            radius={target.look!.radius}
            fontSize={14}
            onTap={closeCopy}
          />
        ) : undefined)}
        onHeldPreview={handlePreview}
        onClosing={handleClosing}
        blurBackdrop
        align="end"
        top={top}
        items={items}
        onSelect={(id) => onAction(id, target)}
        onClose={onClose}
        zones={holdZones}
        hovered={holdHovered}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 1000, elevation: 1000 },
});
