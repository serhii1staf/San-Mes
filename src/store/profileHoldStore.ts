import { create } from 'zustand';
import { makeMutable, type SharedValue } from 'react-native-reanimated';
import type { ProfileMenuTarget } from '../components/profile/ProfilePostMenu';

/**
 * The one open hold menu of a profile (a post card, a photo in «Медиа», the middle reply card), and
 * the state its hold-and-slide gesture shares with it.
 *
 * ── WHY A STORE AND A HOST, NOT A MODAL ─────────────────────────────────────────────────────────────
 *
 * The menu was an RN `Modal` mounted by ProfileContentTabs. A Modal is another window on Android and a
 * presented view controller on iOS, and the touch that opened the menu has to keep reaching the held
 * item's gesture after the menu is on screen: that is what lets the finger slide onto a button and let
 * go there, as in the chat. So the item only describes what to show, here, and `ProfileHoldHost`
 * (mounted once at the app root, next to ChatPeekHost) draws it as a plain overlay in the same root
 * view, over the tab bar. The touch keeps going to the gesture it started in: RNGH routes a touch to
 * the handlers it found when the finger went down, whatever is drawn over them later. See
 * src/store/chatPeekStore.ts for the other reason the chat list's menu left its Modal.
 *
 * `key` increments per open, so a new hold always mounts a fresh menu.
 */

/** A rect in the root view's coordinates: what `measure` reports, and what the gestures report. */
export interface HoldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A held item as a list hands it up to open its menu: its rect and the finger (root-view coordinates),
 * and, for a snapshot, its view (a native tag or a host instance, as react-native-view-shot takes).
 */
export interface HeldItem {
  rect: HoldRect;
  finger: { x: number; y: number };
  capture?: () => unknown;
}

/**
 * What the menu draws in the held item's place, lifted, and moved into view when part of the item is
 * hidden (HeldItemLayer.tsx). `plate` is what is behind the item on the page: a post card has no
 * background of its own, so its snapshot is drawn on the page's colour.
 *
 *   shot   a snapshot of the item's own view (react-native-view-shot);
 *   image  the photo itself, for a cell of «Медиа», which is nothing but that photo;
 *   none   nothing: the item stays lit where it is.
 */
export type HeldLook =
  | { kind: 'shot'; capture: () => unknown; plate: string }
  | { kind: 'image'; uri: string; proxyWidth: number; plate: string }
  | { kind: 'none' };

export interface ProfileHoldRequest {
  key: number;
  target: ProfileMenuTarget;
  /** The held item's rect when it was held. */
  rect: HoldRect;
  /** Its own corner radius: post card 28, photo 10, reply card 22. */
  radius: number;
  /** Where the finger is: the menu opens out of the item's edge under it. */
  finger: { x: number; y: number };
  /** The band the page's items are seen in: under the pinned tabs, above the tab bar. */
  band: { top: number; bottom: number };
  look: HeldLook;
  /** The live item, hidden while the menu shows it moved (see `hiddenKey`). */
  itemKey: string;
  isOwn: boolean;
  /** The profile on screen: the author of its posts and of its replies. */
  profileId: string;
  authorName: string;
}

interface ProfileHoldState {
  request: ProfileHoldRequest | null;
  /**
   * The item whose copy the menu has moved away from it, so that only one of the two is on screen.
   * Read by the item itself (`useProfileItemHidden`), so only that item renders again.
   */
  hiddenKey: string | null;
}

export const useProfileHoldStore = create<ProfileHoldState>(() => ({ request: null, hiddenKey: null }));

let nextKey = 1;

export function openProfileHold(req: Omit<ProfileHoldRequest, 'key'>): void {
  setHiddenShared('');
  useProfileHoldStore.setState({ request: { ...req, key: nextKey++ }, hiddenKey: null });
}

/**
 * Clears only if `key` is still the open one, so a late close cannot end a newer menu. The menu and the
 * item's hidden state go in one update, so the item comes back in the same commit that removes the
 * menu's copy of it.
 */
export function closeProfileHold(key: number): void {
  if (useProfileHoldStore.getState().request?.key !== key) return;
  setHiddenShared('');
  useProfileHoldStore.setState({ request: null, hiddenKey: null });
}

export function setProfileHeldHidden(itemKey: string | null): void {
  setHiddenShared(itemKey ?? '');
  if (useProfileHoldStore.getState().hiddenKey !== itemKey) useProfileHoldStore.setState({ hiddenKey: itemKey });
}

/** True while the menu shows this item's copy somewhere else. Only the item whose answer changes renders. */
export function useProfileItemHidden(itemKey: string): boolean {
  return useProfileHoldStore((s) => s.hiddenKey === itemKey);
}

export const heldPostKey = (postId: string) => `post:${postId}`;
export const heldMediaKey = (url: string) => `media:${url}`;
export const heldReplyKey = (replyId: string) => `reply:${replyId}`;

// ── WHAT THE GESTURE AND THE MENU SHARE ON THE UI THREAD ──────────────────────────────────────────
//
// Module-level, like the chat's (useMessageGestures): only one hold can be in progress. Created on first
// use, not at import, so loading this module (the root host does at launch) costs nothing.
export interface HoldShared {
  /** A hold has opened its menu and the finger is still down. */
  active: SharedValue<boolean>;
  /** The finger has moved far enough since the menu opened for a release to choose a button. */
  armed: SharedValue<boolean>;
  downX: SharedValue<number>;
  downY: SharedValue<number>;
  startX: SharedValue<number>;
  startY: SharedValue<number>;
  /** The button under the finger, -1 for none. */
  hovered: SharedValue<number>;
  /** The open menu's buttons as [x, y, x, y, …] (their centres), empty while none is open. */
  zones: SharedValue<number[]>;
  /** `hiddenKey` again, for an item drawn by Reanimated (the reply cards), which hides in its own style. */
  hidden: SharedValue<string>;
}

let shared: HoldShared | null = null;

export function holdShared(): HoldShared {
  if (!shared) {
    shared = {
      active: makeMutable(false),
      armed: makeMutable(false),
      downX: makeMutable(0),
      downY: makeMutable(0),
      startX: makeMutable(0),
      startY: makeMutable(0),
      hovered: makeMutable(-1),
      zones: makeMutable<number[]>([]),
      hidden: makeMutable(''),
    };
  }
  return shared;
}

// The last value written, so the shared value is written only when it changes and never read back on
// this thread (a read from JS waits for the UI thread; see src/utils/workletGuards.ts).
let hiddenNow = '';
function setHiddenShared(key: string): void {
  if (hiddenNow === key) return;
  hiddenNow = key;
  holdShared().hidden.set(key);
}

let slidePick: ((index: number) => void) | null = null;

/** The open menu's own pick, for a finger lifted over one of its buttons. Returns its removal. */
export function setSlidePick(fn: (index: number) => void): () => void {
  slidePick = fn;
  return () => {
    if (slidePick === fn) slidePick = null;
  };
}

/** Scheduled by the hold gesture when the finger is lifted over button `index`. */
export function pickFromSlide(index: number): void {
  slidePick?.(index);
}
