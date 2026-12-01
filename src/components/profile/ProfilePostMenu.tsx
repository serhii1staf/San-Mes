/**
 * Long-press menu for what a profile shows: a post card («Публикации»), a photo («Медиа») and a reply
 * card («Ответы»). It is the liquid radial menu (BlobMenu.tsx), opened where the item was held:
 *
 *   post, own:          Copy · Edit · Share · Copy link · Delete
 *   post, someone's:    Copy · Share · Copy link · Report · Block
 *   photo, own:         Save · Share · Copy link · Edit · Delete (the post it is in)
 *   photo, someone's:   Save · Share · Copy link · Report
 *   reply, own:         Open · Copy · Delete
 *   reply, someone's:   Open · Copy · Report · Block
 *
 * Copy is left out when there is no text. Report and Block must stay reachable on everything that is
 * not ours (App Review 1.2). Report opens the list of reasons (ActionMenu) once the menu has gone.
 *
 * A deleted post or reply leaves the cached page at once (`dropProfilePost`, `dropProfileReply`)
 * instead of staying on screen until the page has been fetched again.
 *
 * ── WHAT IS HELD IS THE SUBJECT, AND THE FINGER CAN SLIDE (Nov 2026) ────────────────────────────────
 *
 * Reported: the menu "looks too awful": nothing showed which item it was for, so it read as a menu
 * about nothing. Asked for the chat's behaviour: the held container highlighted, shown whole when it is
 * partly scrolled under the tabs or the tab bar ("high or low"), and the finger that held it able to
 * slide onto an item without lifting.
 *
 *   • Everything except the held item dims, more than before (`DIM_*`; it was 0.42 everywhere), and the
 *     item stays lit in a cut-out with its own corners (CutoutDim.tsx). The cut-out is clipped to the
 *     band the page is seen in, so the pinned tabs and the tab bar never show through it.
 *   • The item lifts a little, and one partly out of the band is shown whole: a copy of it moves into
 *     the band and goes back on the close, the live item hidden meanwhile (HeldItemLayer.tsx). Without
 *     a copy in time the cut-out is what stays, the item unlifted.
 *   • The buttons pour out of the item's edge that faces the free space, under the finger (BlobMenu).
 *   • Sliding onto a button grows it and shows its name; letting go there runs it (holdGesture.ts).
 *     Letting go anywhere else leaves the menu open, and taps work as they did.
 *
 * Drawn at the app root by ProfileHoldHost, over the tab bar, not in a Modal (profileHoldStore.ts
 * says why): the touch that opened the menu must keep reaching the gesture it started in.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, BackHandler, StyleSheet, View, useWindowDimensions } from 'react-native';
import Reanimated, { useAnimatedStyle, useReducedMotion, useSharedValue } from 'react-native-reanimated';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { ModalStatusBar } from '../ui/ModalStatusBar';
import { ActionMenu, type ActionMenuItem } from '../ui/ActionMenu';
import { BlobMenu, type BlobMenuHandle, type BlobMenuItem } from '../ui/BlobMenu';
import { CutoutDim, type Cutout } from '../ui/CutoutDim';
import { HeldItemLayer, type HeldItemHandle } from './HeldItemLayer';
import { useTheme } from '../../theme';
import { useT } from '../../i18n/store';
import { triggerHaptic } from '../../utils/haptics';
import { UI_RUNTIME_MAPPERS } from '../../utils/workletGuards';
import {
  closeProfileHold,
  holdShared,
  setProfileHeldHidden,
  setSlidePick,
  type HoldRect,
  type ProfileHoldRequest,
} from '../../store/profileHoldStore';
import { showToast } from '../../store/toastStore';
import { openPostShareSheet } from '../../store/shareSheetStore';
import { useBlockedUsersStore } from '../../store/blockedUsersStore';
import { buildPostShareUrl } from '../../utils/appLinks';
import { stripMarkers } from '../../utils/previewText';
import { deleteComment, deletePost } from '../../lib/supabase';
import { submitReport } from '../../services/moderation';
import { saveImageToGallery } from '../../services/saveImageToGallery';
import {
  dropProfilePost,
  dropProfileReply,
  rememberPostForEdit,
  type ProfilePost,
  type ProfileReply,
} from '../../services/profilePosts';

export type ProfileMenuTarget =
  | { kind: 'post'; post: ProfilePost }
  | { kind: 'media'; post: ProfilePost; url: string }
  /** `text` is the reply's own text, empty for a GIF or a sticker. */
  | { kind: 'reply'; reply: ProfileReply; text: string };

type Action = 'open' | 'copy' | 'edit' | 'save' | 'share' | 'link' | 'delete' | 'report' | 'block';

const REPORT_CATS = ['spam', 'harassment', 'violence', 'misinformation', 'fraud', 'copyright', 'other'] as const;
type ReportCat = (typeof REPORT_CATS)[number];

// The share sheet, the editor and a thread used to open 350 ms after the menu had gone: the menu was a
// Modal then, and two RN Modals presented at once on iOS end with the second never appearing. It is a
// plain overlay now (no presented view controller), so they open as soon as it has gone.

// The dim around the held item: noticeably more than the 0.42 it was, so that only the item reads as
// lit. Less on the light theme, where the same alpha turns the whole page grey.
const DIM_DARK = 0.62;
const DIM_LIGHT = 0.5;
// The lift: the chat's 1.04 on anything up to 300 pt wide, about 6 pt on each side of a wider post card.
const MAX_LIFT = 1.04;
const LIFT_GROW = 12;
// A copy moved into the band stays this far inside it.
const BAND_MARGIN = 10;

/**
 * Where the held item is shown while the menu is open: lifted where it is when it is seen whole, else
 * moved whole into the band (the least distance that does it). Decided once, when the menu opens.
 */
function planHeld(rect: HoldRect, band: { top: number; bottom: number }, reduceMotion: boolean) {
  const lift = reduceMotion ? 1 : Math.min(MAX_LIFT, 1 + LIFT_GROW / Math.max(1, rect.width));
  const whole = rect.y >= band.top - 1 && rect.y + rect.height <= band.bottom + 1;
  if (whole) return { top: rect.y, lift, moves: false };
  const pad = (rect.height * (lift - 1)) / 2 + BAND_MARGIN;
  const lo = band.top + pad;
  const hi = band.bottom - pad - rect.height;
  // Taller than the band: from its top, the rest still clipped.
  const top = hi < lo ? lo : Math.max(lo, Math.min(hi, rect.y));
  return { top, lift, moves: Math.abs(top - rect.y) > 0.5 };
}

export function ProfilePostMenu({ request }: { request: ProfileHoldRequest }) {
  const { key, target, finger, rect, radius, band, look, itemKey, isOwn, profileId, authorName } = request;
  const t = useT();
  const theme = useTheme();
  const { width: W, height: H } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const [step, setStep] = useState<'menu' | 'report'>('menu');
  const nextStep = useRef<'report' | null>(null);
  const blobRef = useRef<BlobMenuHandle>(null);
  const heldRef = useRef<HeldItemHandle>(null);
  const onClose = useCallback(() => closeProfileHold(key), [key]);
  const post = target.kind === 'reply' ? null : target.post;
  const text = useMemo(
    () => (target.kind === 'reply' ? target.text.trim() : stripMarkers(target.post.content || '').trim()),
    [target],
  );

  const items = useMemo<BlobMenuItem<Action>[]>(() => {
    const out: BlobMenuItem<Action>[] = [];
    const add = (id: Action, icon: BlobMenuItem['icon'], label: string, destructive?: boolean) =>
      out.push({ id, icon, label, destructive });
    if (target.kind === 'reply') {
      add('open', 'message-circle', t('common.open'));
      if (text) add('copy', 'copy', t('common.copy'));
      if (isOwn) {
        add('delete', 'trash-2', t('common.delete'), true);
      } else {
        add('report', 'flag', t('chat.menu.report_short'), true);
        add('block', 'slash', t('block.action'), true);
      }
      return out;
    }
    if (target.kind === 'media') {
      add('save', 'download', t('common.save'));
      add('share', 'send', t('common.share'));
      add('link', 'link', t('post_menu.copy_link'));
      if (isOwn) {
        add('edit', 'edit-2', t('chat.menu.edit_short'));
        add('delete', 'trash-2', t('common.delete'), true);
      } else {
        add('report', 'flag', t('chat.menu.report_short'), true);
      }
      return out;
    }
    if (text) add('copy', 'copy', t('common.copy'));
    if (isOwn) {
      add('edit', 'edit-2', t('chat.menu.edit_short'));
      add('share', 'send', t('common.share'));
      add('link', 'link', t('post_menu.copy_link'));
      add('delete', 'trash-2', t('common.delete'), true);
    } else {
      add('share', 'send', t('common.share'));
      add('link', 'link', t('post_menu.copy_link'));
      add('report', 'flag', t('chat.menu.report_short'), true);
      add('block', 'slash', t('block.action'), true);
    }
    return out;
  }, [target, text, isOwn, t]);

  const reasons = useMemo<ActionMenuItem<ReportCat>[]>(
    () => REPORT_CATS.map((key) => ({ id: key, icon: { set: 'feather', name: key === 'other' ? 'more-horizontal' : 'alert-circle' }, label: t(`report.cat.${key}`) })),
    [t],
  );

  const deleteItem = useCallback(() => {
    if (target.kind === 'reply') {
      const { reply } = target;
      Alert.alert(t('comments.delete_title'), '', [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            triggerHaptic('medium');
            const { error } = await deleteComment(reply.id, profileId, reply.post_id);
            if (error) {
              showToast(error, 'alert-circle');
              return;
            }
            dropProfileReply(profileId, reply.id);
          },
        },
      ]);
      return;
    }
    const p = target.post;
    Alert.alert(t('profile.delete_post_title'), t('profile.delete_post_msg'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          triggerHaptic('medium');
          const { error } = await deletePost(p.id, p.author_id);
          if (error) {
            showToast(error, 'alert-circle');
            return;
          }
          dropProfilePost(p.author_id, p.id);
          showToast(t('toast.post_deleted'), 'check');
        },
      },
    ]);
  }, [target, profileId, t]);

  const onSelect = useCallback((id: Action) => {
    switch (id) {
      case 'open':
        if (target.kind === 'reply') {
          const postId = target.reply.post_id;
          router.push({ pathname: '/comments/[id]', params: { id: postId } });
        }
        break;
      case 'copy':
        void Clipboard.setStringAsync(text);
        showToast(t('toast.copied'), 'check');
        break;
      case 'link':
        if (post) {
          void Clipboard.setStringAsync(buildPostShareUrl(post.id));
          showToast(t('toast.link_copied'), 'link');
        }
        break;
      case 'share':
        if (post) openPostShareSheet(post.id, text);
        break;
      case 'save':
        if (target.kind === 'media') {
          void saveImageToGallery(target.url).then((result) => {
            if (result === 'saved') {
              triggerHaptic('medium');
              showToast(t('swipeable.saved_to_gallery'), 'check');
            } else if (result === 'denied') {
              showToast(t('chat.viewer.save_denied'), 'alert-circle');
            } else {
              showToast(t('swipeable.save_failed'), 'alert-circle');
            }
          });
        }
        break;
      case 'edit':
        // The editor is the new-post screen with `editId`; it saves through PATCH /v1/posts/:id.
        if (post) {
          rememberPostForEdit(post);
          router.push({ pathname: '/post/new', params: { editId: post.id } } as any);
        }
        break;
      case 'delete':
        deleteItem();
        break;
      case 'block':
        Alert.alert(t('block.confirm_title', undefined, { username: authorName }), t('block.confirm_msg'), [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('block.action'),
            style: 'destructive',
            onPress: () => {
              triggerHaptic('medium');
              // A reply on a profile is that profile's own comment.
              useBlockedUsersStore.getState().block(post ? post.author_id : profileId);
              showToast(t('block.toast.blocked'), 'slash');
            },
          },
        ]);
        break;
      case 'report':
        break;
    }
  }, [target, post, text, profileId, authorName, deleteItem, t]);

  // The radial menu has poured back in by the time `onClose` runs. For Report that is the moment to
  // show the reasons in its place; for everything else the whole menu is done.
  const onFirstClosed = useCallback(() => {
    if (nextStep.current === 'report') {
      nextStep.current = null;
      setStep('report');
      return;
    }
    onClose();
  }, [onClose]);

  // Report has to be known when the button is PRESSED, before the close animation ends and
  // `onFirstClosed` decides what comes next.
  const onWillSelect = useCallback((id: Action) => {
    if (id === 'report') nextStep.current = 'report';
  }, []);

  const onReason = useCallback((cat: ReportCat) => {
    triggerHaptic('medium');
    void submitReport(
      target.kind === 'reply'
        ? { targetType: 'comment', targetId: target.reply.id, category: cat }
        : { targetType: 'post', targetId: target.post.id, category: cat },
    );
    showToast(t('toast.report_sent'), 'flag');
  }, [target, t]);

  // ── The held item (see "WHAT IS HELD IS THE SUBJECT") ────────────────────────────────────────────
  const [held] = useState(() => planHeld(rect, band, reduceMotion));
  // Its copy covers it (HeldItemLayer). A moved copy leaves the item's place: the live item is hidden
  // (one render of that item), and the cut-out there closes.
  const [copyShown, setCopyShown] = useState(false);
  const onHeldShown = useCallback(() => {
    setCopyShown(true);
    if (held.moves) setProfileHeldHidden(itemKey);
  }, [held.moves, itemKey]);
  // No copy: the cut-out over the live item is what stays.
  const onHeldFailed = useCallback(() => {}, []);
  const hole = useMemo((): Cutout | 'all' => {
    if (copyShown && held.moves) return 'all';
    const y0 = Math.max(rect.y, band.top);
    const y1 = Math.min(rect.y + rect.height, band.bottom);
    // Next to nothing of it can be seen: dim everything rather than cut a sliver.
    if (y1 - y0 < 8) return 'all';
    const r = Math.max(0, Math.min(radius, rect.width / 2, (y1 - y0) / 2));
    // An edge clipped by the band is the tabs' or the tab bar's edge, not the item's: square.
    return { x: rect.x, w: rect.width, y0, y1, rt: y0 > rect.y + 0.5 ? 0 : r, rb: y1 < rect.y + rect.height - 0.5 ? 0 : r };
  }, [copyShown, held.moves, rect, band, radius]);
  // The item as the menu shows it, lifted and possibly moved: the buttons pour out of its edge.
  const anchor = useMemo(() => {
    const w = rect.width * held.lift;
    const h = rect.height * held.lift;
    return { x: rect.x - (w - rect.width) / 2, y: held.top - (h - rect.height) / 2, width: w, height: h };
  }, [rect, held]);

  // The dim opens and closes with the radial menu, which drives `open`.
  const open = useSharedValue(0);
  const dimStyle = useAnimatedStyle(() => {
    if (UI_RUNTIME_MAPPERS && !globalThis._WORKLET) return { opacity: 0 };
    return { opacity: Math.min(1, Math.max(0, open.get())) };
  });
  const dimColor = `rgba(0,0,0,${theme.isDark ? DIM_DARK : DIM_LIGHT})`;

  // Hold-and-slide: the finger that opened the menu is tracked by the item's gesture (holdGesture.ts),
  // which writes `hovered` from the menu's `zones` and, on a release over a button, asks for it here.
  const hold = holdShared();
  useEffect(() => setSlidePick((i) => blobRef.current?.pick(i)), []);

  // iOS: the status bar fades out while the menu is open and back as the last close starts (see
  // ModalStatusBar). Not between the radial menu and the reasons: that would fade it in and out again.
  const [statusBarBack, setStatusBarBack] = useState(false);
  const onRadialClosing = useCallback(() => {
    heldRef.current?.goBack();
    if (nextStep.current !== 'report') setStatusBarBack(true);
  }, []);
  const onReportClosing = useCallback(() => setStatusBarBack(true), []);

  // Android back closes the radial menu instead of leaving the screen underneath. The reasons (ActionMenu)
  // handle it themselves.
  useEffect(() => {
    if (step !== 'menu') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      blobRef.current?.dismiss();
      return true;
    });
    return () => sub.remove();
  }, [step]);

  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <ModalStatusBar hidden={!statusBarBack} />
      {step === 'menu' ? (
        <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dimClip, dimStyle]}>
          {hole === 'all' ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: dimColor }]} />
          ) : (
            <CutoutDim hole={hole} color={dimColor} W={W} H={H} />
          )}
        </Reanimated.View>
      ) : null}
      {/* Above the dim, under the buttons. It stays for the reasons too, where it sits back over the
          item it hides, until the whole menu has gone (see HeldItemLayer, "THE BAND"). */}
      <HeldItemLayer
        ref={heldRef}
        look={look}
        rect={rect}
        radius={radius}
        band={band}
        top={held.top}
        lift={held.lift}
        reduceMotion={reduceMotion}
        onShown={onHeldShown}
        onFailed={onHeldFailed}
      />
      {step === 'menu' ? (
        <BlobMenu<Action>
          ref={blobRef}
          origin={finger}
          anchor={anchor}
          items={items}
          openProgress={open}
          dim={false}
          hovered={hold.hovered}
          zones={hold.zones}
          onWillSelect={onWillSelect}
          onSelect={onSelect}
          onClosing={onRadialClosing}
          onClose={onFirstClosed}
        />
      ) : (
        <ActionMenu<ReportCat>
          anchor={null}
          align="left"
          title={t('report.title')}
          items={reasons}
          onSelect={onReason}
          onClosing={onReportClosing}
          onClose={onClose}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // The dim's bands reach past the screen's edges (CutoutDim).
  dimClip: { overflow: 'hidden' },
});
