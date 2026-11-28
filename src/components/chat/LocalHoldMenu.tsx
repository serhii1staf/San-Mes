/**
 * Hold menu for the San AI and music chats: Copy and Delete. Delete only removes the entry from this
 * device's saved history; nothing is sent anywhere. Same card as the user chat (`ActionMenu`), inside
 * a `Modal` like `CommentContextMenu`.
 *
 * `useLocalHold` measures the held view in window coordinates and opens the menu next to it.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Modal, Pressable, type StyleProp, type View, type ViewStyle } from 'react-native';
import { triggerHaptic } from '../../utils/haptics';
import { ModalStatusBar } from '../ui/ModalStatusBar';
import { ActionMenu, type ActionMenuAnchor, type ActionMenuHandle, type ActionMenuItem } from '../ui/ActionMenu';
import { useT } from '../../i18n/store';

export type LocalHoldAction = 'copy' | 'delete';

export interface LocalHoldTarget {
  id: string;
  /** Text for Copy; empty hides the Copy cell. */
  text: string;
  /** The held view's rect in window coordinates. */
  anchor: ActionMenuAnchor;
}

export function useLocalHold() {
  const [target, setTarget] = useState<LocalHoldTarget | null>(null);
  const open = useCallback((id: string, text: string, view: View | null) => {
    if (!view) return;
    // `measure`'s page position, not `measureInWindow`: on Android the latter is minus the status
    // bar, which put the lit cut-out above the held item (see the note in ActionMenu's zones).
    view.measure((_x, _y, width, height, x, y) => {
      triggerHaptic('medium');
      setTarget({ id, text, anchor: { x, y, width, height } });
    });
  }, []);
  const close = useCallback(() => setTarget(null), []);
  return { target, open, close };
}

/** A pressable wrapper that reports its window rect on long-press. */
export function HeldView({ id, text, onHold, style, children }: {
  id: string;
  text: string;
  onHold: (id: string, text: string, view: View | null) => void;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const ref = useRef<View>(null);
  return (
    <Pressable ref={ref} delayLongPress={300} onLongPress={() => onHold(id, text, ref.current)} style={style}>
      {children}
    </Pressable>
  );
}

interface Props {
  target: LocalHoldTarget | null;
  onClose: () => void;
  onAction: (action: LocalHoldAction, target: LocalHoldTarget) => void;
}

export function LocalHoldMenu({ target, onClose, onAction }: Props) {
  const t = useT();
  const menuRef = useRef<ActionMenuHandle>(null);
  if (!target) return null;
  const top: ActionMenuItem<LocalHoldAction>[] = [];
  if (target.text.trim()) top.push({ id: 'copy', icon: { set: 'feather', name: 'copy' }, label: t('common.copy') });
  top.push({ id: 'delete', icon: { set: 'feather', name: 'trash-2' }, label: t('common.delete'), destructive: true });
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
        spotlightRadius={16}
        align="left"
        top={top}
        items={[]}
        onSelect={(id) => onAction(id, target)}
        onClose={onClose}
      />
    </Modal>
  );
}
