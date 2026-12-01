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
 * Inside a Modal so it covers the tab bar, like the comments menu.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Modal } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { ModalStatusBar } from '../ui/ModalStatusBar';
import { ActionMenu, type ActionMenuHandle, type ActionMenuItem } from '../ui/ActionMenu';
import { BlobMenu, type BlobMenuHandle, type BlobMenuItem } from '../ui/BlobMenu';
import { useT } from '../../i18n/store';
import { triggerHaptic } from '../../utils/haptics';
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

// The share sheet is a Modal of its own; two RN Modals presented at once on iOS end with the second
// never appearing. So it opens a moment after this one has been dismissed.
const AFTER_MODAL_MS = 350;

export function ProfilePostMenu({
  target,
  origin,
  isOwn,
  profileId,
  authorName,
  onClose,
}: {
  target: ProfileMenuTarget;
  /** Where the item was held, in window coordinates. */
  origin: { x: number; y: number };
  isOwn: boolean;
  /** The profile on screen: the author of its posts and of its replies. */
  profileId: string;
  authorName: string;
  onClose: () => void;
}) {
  const t = useT();
  const [step, setStep] = useState<'menu' | 'report'>('menu');
  const nextStep = useRef<'report' | null>(null);
  const blobRef = useRef<BlobMenuHandle>(null);
  const listRef = useRef<ActionMenuHandle>(null);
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
          setTimeout(() => router.push({ pathname: '/comments/[id]', params: { id: postId } }), AFTER_MODAL_MS);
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
        if (post) setTimeout(() => openPostShareSheet(post.id, text), AFTER_MODAL_MS);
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
          setTimeout(() => router.push({ pathname: '/post/new', params: { editId: post.id } } as any), AFTER_MODAL_MS);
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

  const onRequestClose = useCallback(() => {
    if (step === 'menu') blobRef.current?.dismiss();
    else listRef.current?.dismiss();
  }, [step]);

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onRequestClose}>
      <ModalStatusBar />
      {step === 'menu' ? (
        <BlobMenu<Action>
          ref={blobRef}
          origin={origin}
          items={items}
          onWillSelect={onWillSelect}
          onSelect={onSelect}
          onClose={onFirstClosed}
        />
      ) : (
        <ActionMenu<ReportCat>
          ref={listRef}
          anchor={null}
          align="left"
          title={t('report.title')}
          items={reasons}
          onSelect={onReason}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}
