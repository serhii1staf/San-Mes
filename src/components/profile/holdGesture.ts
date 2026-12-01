/**
 * The hold that opens a profile item's menu (ProfilePostMenu.tsx), and the slide onto its buttons
 * without lifting the finger, as in the chat (src/hooks/useMessageGestures.ts, which this follows).
 *
 * ── ONE GESTURE PER LIST, NOT PER ITEM ───────────────────────────────────────────────────────────────
 *
 * The post cards and the photo cells were Pressables with `onLongPress`, which runs on the JS thread and
 * cannot follow the finger once the menu is open. A gesture per item would mean a native handler and a
 * set of worklets serialised to the UI runtime for every card and every cell the page mounts (thirty
 * posts, and three photos a row in «Медиа»), all for a menu that is opened now and then. So «Публикации»
 * and «Медиа» each have ONE of these around their items, and the JS side finds which item is under the
 * finger when a hold starts (ProfileContentTabs.tsx). The reply cards already had a gesture each (only
 * the middle one holds), and use this in place of their old hold (ReplyFan.tsx).
 *
 * The items' Pressables stay: a tap is theirs, exactly as before. When this hold activates, RNGH cancels
 * the JS responder, so the Pressable under the finger does not also fire on release.
 *
 * ── THE FINGER, BEFORE AND AFTER THE MENU OPENS ──────────────────────────────────────────────────────
 *
 *   • Before (400 ms, the Pressables' old `delayLongPress`): a finger that travels more than 10 pt is a
 *     scroll or a swipe and fails the hold, by hand in `onTouchesMove` (HOLD_SLOP; the same 10 pt after
 *     which a Pressable used to drop its long press). RNGH's own `maxDistance` and
 *     `shouldCancelWhenOutside` are switched off: in RNGH 2.28 both also cancel an ACTIVE long press, and
 *     a cancel would end the slide halfway (the chat's note "THE HOLD LASTS UNTIL THE FINGER LIFTS").
 *   • After: the finger can go anywhere. Once it has moved ARM_DISTANCE from where the menu opened, the
 *     button under it (the nearest centre within HIT_RADIUS, from `zones`, which the menu writes) is
 *     `hovered`; the menu grows it and shows its name, and each new one gets a light haptic. Lifting the
 *     finger over a button runs it (`pickFromSlide`). Lifting it anywhere else, or without having
 *     moved, chooses nothing: the menu stays open for a tap.
 *
 * Once this hold is ACTIVE, every other gesture on the same touch that had not activated yet is
 * cancelled (RNGH's orchestrator on Android, `makeActive`; UIKit's exclusivity on iOS, as RNGH declines
 * to recognise alongside other recognisers it was not told about): the page's scroll, the reply fan's
 * sideways pan, the pushed profile's swipe-to-close. None of them can take the slide.
 *
 * Everything per frame is here, on the UI thread. The JS thread hears from it once when the hold starts
 * (`onHold`), once per change of button (the haptic) and once on release over a button.
 */
import { useMemo } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { holdShared, pickFromSlide } from '../../store/profileHoldStore';
import { triggerHaptic } from '../../utils/haptics';

const HOLD_MS = 400;
const HOLD_SLOP = 10;
/** As in the chat: letting go without having moved chooses nothing. */
const ARM_DISTANCE = 12;
/** For RNGH's own distance check, which must never cancel an open hold (see above). */
const NO_DISTANCE_LIMIT = 100000;
/** A button counts as under the finger within this distance of its centre: its 25 pt radius and a thumb's margin. */
const HIT_RADIUS = 37;

/**
 * @param onHold Runs on the JS thread when the hold activates, with the finger in root-view coordinates
 *   (the same ones `measure` reports). Undefined, or `enabled` false, and the gesture does nothing.
 */
export function useHoldToMenu(onHold: ((x: number, y: number) => void) | undefined, enabled = true) {
  return useMemo(() => {
    const { active, armed, downX, downY, startX, startY, hovered, zones } = holdShared();
    return Gesture.LongPress()
      .enabled(enabled && !!onHold)
      .minDuration(HOLD_MS)
      .maxDistance(NO_DISTANCE_LIMIT)
      .shouldCancelWhenOutside(false)
      .onTouchesDown((e) => {
        'worklet';
        const touch = e.allTouches[0];
        if (!touch) return;
        downX.set(touch.absoluteX);
        downY.set(touch.absoluteY);
      })
      .onStart((e) => {
        'worklet';
        active.set(true);
        armed.set(false);
        hovered.set(-1);
        startX.set(e.absoluteX);
        startY.set(e.absoluteY);
        if (onHold) scheduleOnRN(onHold, e.absoluteX, e.absoluteY);
      })
      .onTouchesMove((e, manager) => {
        'worklet';
        const touch = e.allTouches[0];
        if (!touch) return;
        const x = touch.absoluteX;
        const y = touch.absoluteY;
        if (!active.get()) {
          // The menu is not open yet: a finger that travels is a scroll or a swipe, not a hold.
          const dx = x - downX.get();
          const dy = y - downY.get();
          if (dx * dx + dy * dy > HOLD_SLOP * HOLD_SLOP) manager.fail();
          return;
        }
        if (!armed.get()) {
          const dx = x - startX.get();
          const dy = y - startY.get();
          if (dx * dx + dy * dy < ARM_DISTANCE * ARM_DISTANCE) return;
          armed.set(true);
        }
        const z = zones.get();
        let found = -1;
        let best = HIT_RADIUS * HIT_RADIUS;
        for (let i = 0; i + 1 < z.length; i += 2) {
          const dx = x - z[i];
          const dy = y - z[i + 1];
          const d = dx * dx + dy * dy;
          if (d <= best) {
            best = d;
            found = i / 2;
          }
        }
        if (found !== hovered.get()) {
          hovered.set(found);
          if (found >= 0) scheduleOnRN(triggerHaptic, 'light');
        }
      })
      .onEnd((_e, success) => {
        'worklet';
        // A release over a button, after the finger moved. A cancelled hold (the system took the touch)
        // chooses nothing.
        if (!success || !armed.get()) return;
        const i = hovered.get();
        if (i >= 0) scheduleOnRN(pickFromSlide, i);
      })
      .onFinalize(() => {
        'worklet';
        // Also runs for every touch on the list that never became a hold (taps, scrolls): those have
        // nothing to reset, and a write would wake whatever reads these values.
        if (!active.get()) return;
        active.set(false);
        armed.set(false);
        if (hovered.get() !== -1) hovered.set(-1);
      });
  }, [onHold, enabled]);
}
