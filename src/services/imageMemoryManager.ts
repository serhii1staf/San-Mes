// imageMemoryManager
// ------------------
// Survive memory pressure on weak devices when the user scrolls through a LOT
// of heavy images/GIFs (image-rich chats, comment threads, profiles with
// thousands of photos).
//
// THE PROBLEM
// expo-image keeps an in-memory cache of DECODED bitmaps so re-showing an image
// is instant (no re-decode). That cache is bounded by the OS, but on a weak
// device a marathon scroll session through thousands of distinct photos can
// still grow native memory faster than the OS reclaims it — and Android/iOS
// respond by OOM-killing the whole app. That's the "приложение умирает при
// высоких нагрузках" the user is worried about.
//
// THE FIX (documented, framework-native — no extra dependency)
// React Native's `AppState` emits a `memoryWarning` event that maps to the
// platform low-memory callbacks:
//   • iOS    → UIApplicationDidReceiveMemoryWarningNotification
//   • Android→ onTrimMemory(TRIM_MEMORY_RUNNING_LOW / _CRITICAL)
// When that fires we drop ONLY expo-image's in-memory bitmap cache via
// `Image.clearMemoryCache()`. The DISK cache (the downloaded WebP bytes) is
// kept, so every image the user scrolls back to re-decodes from local disk in
// a few ms — a brief, cache-fast repaint instead of a crash. This is the exact
// trade the platform wants: shed reclaimable memory the instant the OS asks,
// so our process is NOT the one chosen for termination.
//
// We also shed the memory cache when the app is BACKGROUNDED for a while: a
// backgrounded app holding a big bitmap cache is the prime OOM-kill candidate,
// and the user can't see any image anyway, so there's zero UX cost to freeing
// it. We wait a few seconds so a quick app-switch-and-return doesn't pay a
// re-decode.
//
// PROACTIVE CEILING
// If this expo-image version exposes a programmatic memory-cache-limit API
// (feature-detected at runtime — the method name has varied across SDKs), we
// set a single generous cap (96 MB). expo-image 3.x has none, and needs none:
// both of its native caches are already bounded LRUs (see "NO TIMED TRIM").
//
// Everything here is best-effort and fully guarded — a failure to clear the
// cache or to apply the cap must never take the app down, and must never break
// image loading. Disk cache, downloads, and the proxy are all untouched.

import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';
import { Image } from 'expo-image';

// ── NO TIMED TRIM ───────────────────────────────────────────────────────────
//
// There used to be a fallback here that wiped the whole decoded-bitmap cache every 2 minutes of
// foreground use, on the theory that the cache grows without bound. It does not, on either
// platform, and the wipe is what made images "reload": after each one, every avatar, banner, photo
// and GIF that a recycled cell or a newly opened screen asked for decoded again from disk, and
// showed its placeholder first.
//
//   • iOS: SDWebImage's memory cache evicts under memory pressure on its own. The timer was
//     already off there for that reason.
//   • Android: expo-image builds Glide with its defaults (ExpoImageAppGlideModule only sets the log
//     level), so the memory cache is an LRU sized by Glide's MemorySizeCalculator, a couple of
//     screens of bitmaps capped by the app's memory class. Glide also registers itself for
//     onTrimMemory and empties or halves that cache when the OS asks.
//
// The memoryWarning and background handlers below stay: they cost nothing while the app is in use.

// Coalesce bursts: the OS can fire `memoryWarning` several times in quick
// succession (one per trim level). Clearing more than once per window is
// wasted work and could thrash the cache the user is actively scrolling.
const CLEAR_THROTTLE_MS = 4000;
// How long the app must stay backgrounded before we proactively shed the
// bitmap cache. Short enough to free memory before the OS gets aggressive,
// long enough that a quick tab-out-tab-in keeps images warm.
const BACKGROUND_CLEAR_DELAY_MS = 8000;

// Explicit in-memory bitmap-cache ceiling. Generous on purpose: big enough to
// hold a healthy working set (so the visible scroll region never re-decodes),
// small enough to keep native memory bounded on weaker devices so we don't heat
// up or get jetsam-killed. ~96 MB of decoded bitmaps is a conservative cap that
// comfortably covers a screenful-plus of photos/GIFs while leaving headroom.
const MEMORY_CACHE_LIMIT_BYTES = 96 * 1024 * 1024;

let installed = false;
let lastClearAt = 0;
let backgroundTimer: ReturnType<typeof setTimeout> | null = null;

function clearImageMemory(reason: string): void {
  const now = Date.now();
  if (now - lastClearAt < CLEAR_THROTTLE_MS) return;
  lastClearAt = now;
  try {
    // Static, async; only the in-MEMORY decoded-bitmap cache. Disk bytes stay,
    // so visible images repaint from disk fast. Swallow rejection — a failed
    // clear must never surface as an unhandled promise / crash.
    const p = Image.clearMemoryCache();
    if (p && typeof (p as any).catch === 'function') (p as any).catch(() => {});
  } catch {
    // expo-image native module unavailable on this build — no-op.
  }
  // `reason` is intentionally unused at runtime (kept for call-site clarity /
  // future perf-monitor wiring). Referenced here to satisfy noUnusedParameters
  // without changing behavior.
  void reason;
}

function clearBackgroundTimer(): void {
  if (backgroundTimer != null) {
    clearTimeout(backgroundTimer);
    backgroundTimer = null;
  }
}

/**
 * Best-effort attempt to set an explicit in-memory bitmap-cache ceiling so a
 * long media-heavy session can't grow expo-image's decoded-bitmap cache
 * unbounded. The exact method name has differed across expo-image / SDK
 * versions, so we feature-detect a few known spellings at runtime instead of
 * importing a (possibly non-existent) symbol — keeping the build safe.
 *
 * Returns `true` if a cap API was found AND invoked without throwing.
 * Never throws; a missing/odd API simply yields `false` (graceful no-op).
 */
function tryApplyMemoryCacheLimit(): boolean {
  try {
    // `Image` is the expo-image class; cap APIs (if any) live as static methods.
    const img = Image as unknown as Record<string, unknown>;
    // Known / plausible spellings across versions. First one that's a function
    // wins. Each is invoked with the byte ceiling.
    const candidates = [
      'setMemoryCacheLimit',
      'setMaxMemoryCacheSize',
      'setMemoryCacheSizeLimit',
      'setMemoryCacheCapacity',
    ];
    for (const name of candidates) {
      const fn = img[name];
      if (typeof fn === 'function') {
        const result = (fn as (bytes: number) => unknown).call(Image, MEMORY_CACHE_LIMIT_BYTES);
        // Some variants may return a promise — swallow any async rejection so a
        // failed cap never surfaces as an unhandled rejection / crash.
        if (result && typeof (result as { catch?: unknown }).catch === 'function') {
          (result as Promise<unknown>).catch(() => {});
        }
        return true;
      }
    }
  } catch {
    // Native module unavailable or API misbehaved — fall through to `false`.
  }
  return false;
}

/**
 * Install the global image-memory pressure handlers ONCE at app start. Returns
 * a disposer (kept for symmetry / tests; the app root mounts this for the whole
 * session and never tears it down). Idempotent — a second call is a no-op.
 */
export function installImageMemoryManager(): () => void {
  if (installed) return () => {};
  installed = true;

  const subs: NativeEventSubscription[] = [];

  // 0) Proactive CEILING, where expo-image offers one. Fully feature-detected.
  tryApplyMemoryCacheLimit();

  // 1) Real OS low-memory signal — the precise OOM-prevention hook.
  try {
    subs.push(AppState.addEventListener('memoryWarning', () => clearImageMemory('memoryWarning')));
  } catch {
    // Older/edge RN where the event type isn't supported — ignore.
  }

  // 2) Proactive shed while backgrounded (after a grace delay so a quick
  //    app-switch-and-return keeps the visible images warm).
  try {
    subs.push(
      AppState.addEventListener('change', (next: AppStateStatus) => {
        if (next === 'background') {
          clearBackgroundTimer();
          backgroundTimer = setTimeout(() => clearImageMemory('background'), BACKGROUND_CLEAR_DELAY_MS);
        } else {
          // Returned to foreground (or inactive) before the timer fired — keep
          // the cache so the user's current screen doesn't re-decode.
          clearBackgroundTimer();
        }
      }),
    );
  } catch {
    // ignore
  }

  return () => {
    clearBackgroundTimer();
    for (const s of subs) { try { s.remove(); } catch {} }
    installed = false;
  };
}
