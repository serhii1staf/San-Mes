/**
 * Hold menu for the San AI and music chats: Copy and Delete. Delete only removes the entry from this
 * device's saved history; nothing is sent anywhere.
 *
 * It is the user chat's menu (`MessageContextMenu`): the same `ActionMenu` card with the same
 * options. On the right of the screen (`align="end"`), the held item lifted 1.04 in a cut-out of the
 * dim, the iOS blur behind it with the held item shown above it as a snapshot (`captureHeld`; the
 * live item is hidden while the snapshot is up, `hiddenId`), and the lit cut-out clipped to the band
 * between the header and the composer. It stays in a `Modal` (these screens host no other modals).
 *
 * `useLocalHold` measures the held view and opens the menu next to it.
 */
import React, { useCallback, useRef, useState } from 'react';
import { findNodeHandle, Modal, Pressable, useWindowDimensions, type StyleProp, type View, type ViewStyle } from 'react-native';
import { triggerHaptic } from '../../utils/haptics';
import { ModalStatusBar } from '../ui/ModalStatusBar';
import { ActionMenu, type ActionMenuAnchor, type ActionMenuHandle, type ActionMenuItem } from '../ui/ActionMenu';
import { useT } from '../../i18n/store';

export type LocalHoldAction = 'copy' | 'delete' | 'share';

export interface LocalHoldTarget {
  id: string;
  /** Text for Copy; empty hides the Copy cell. */
  text: string;
  /** The held view's rect in page coordinates. */
  anchor: ActionMenuAnchor;
  /** Native tag of the held view, for the snapshot. */
  node: number | null;
}

export function useLocalHold() {
  const [target, setTarget] = useState<LocalHoldTarget | null>(null);
  // The id of the item whose snapshot is up: the live one is hidden under it.
  const [hiddenId, setHiddenId] = useState('');
  const open = useCallback((id: string, text: string, view: View | null) => {
    if (!view) return;
    // `measure`'s page position, not `measureInWindow`: on Android the latter is minus the status
    // bar, which put the lit cut-out above the held item (see the note in ActionMenu's zones).
    view.measure((_x, _y, width, height, x, y) => {
      triggerHaptic('medium');
      setTarget({ id, text, anchor: { x, y, width, height }, node: findNodeHandle(view) });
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

/** A pressable wrapper that reports its rect on long-press and hides while its snapshot is up. */
export function HeldView({ id, text, onHold, hidden, style, children }: {
  id: string;
  text: string;
  onHold: (id: string, text: string, view: View | null) => void;
  hidden?: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const ref = useRef<View>(null);
  return (
    <Pressable
      ref={ref}
      delayLongPress={300}
      onLongPress={() => onHold(id, text, ref.current)}
      style={[style, hidden ? { opacity: 0 } : null]}
    >
      {children}
    </Pressable>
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
}

export function LocalHoldMenu({ target, onClose, onAction, onPreview, topInset, bottomInset, radius = 20 }: Props) {
  const t = useT();
  const { height: H } = useWindowDimensions();
  const menuRef = useRef<ActionMenuHandle>(null);
  if (!target) return null;
  const top: ActionMenuItem<LocalHoldAction>[] = [];
  if (target.text.trim()) top.push({ id: 'copy', icon: { set: 'feather', name: 'copy' }, label: t('common.copy') });
  top.push({ id: 'delete', icon: { set: 'feather', name: 'trash-2' }, label: t('common.delete'), destructive: true });
  // A row under the cells, as the user chat has its list: the system share sheet, nothing is sent by us.
  const items: ActionMenuItem<LocalHoldAction>[] = target.text.trim()
    ? [{ id: 'share', icon: { set: 'feather', name: 'share' }, label: t('common.share') }]
    : [];
  const close = () => {
    if (menuRef.current) menuRef.current.dismiss();
    else onClose();
  };
  return (
    <Modal visible transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <ModalStatusBar />
      <ActionMenu<LocalHoldAction>
        ref={menuRef}
        anchor={target.anchor}
        spotlightRadius={radius}
        spotlightBounds={{ top: topInset, bottom: H - bottomInset }}
        spotlightLift={1.04}
        captureHeld={() => target.node}
        onHeldPreview={(state) => onPreview(state, target.id)}
        blurBackdrop
        align="end"
        top={top}
        items={items}
        onSelect={(id) => onAction(id, target)}
        onClose={onClose}
      />
    </Modal>
  );
}
