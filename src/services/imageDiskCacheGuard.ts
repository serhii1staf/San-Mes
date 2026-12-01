// imageDiskCacheGuard — proactively cap expo-image's on-disk cache size.
//
// Why this exists
// ---------------
// expo-image with `cachePolicy="memory-disk"` keeps decoded images on disk and
// has NO built-in size cap. Over weeks of heavy image scrolling that on-disk
// cache grows unbounded until the device runs low on storage and the app starts
// crashing — at which point only a reinstall reclaims the space. We cap it
// proactively so that never happens.
//
// We REUSE the already-shipped, fully-guarded primitives in `imageCacheStore`
// (measure / clear / measurability check) — this module only adds the policy:
// "if the on-disk image cache is over the cap, clear it".
//
// Tradeoff behind the cap value
// ------------------------------
// Clearing the whole cache when over the cap is cheap for the USER: every image
// is served through our CDN image proxy (weserv) and re-downloads on demand the
// next time it scrolls into view. So a clear costs a one-time re-fetch per
// visible image, not data loss. That makes a conservative cap safe.
//
// Why clear-ALL instead of an LRU trim
// ------------------------------------
// expo-image exposes no partial / LRU disk-trim API on the SDK 54 native
// binary — only `clearDiskCache()` (all-or-nothing). So "clear everything once
// we exceed the cap" is the correct pragmatic approach: it bounds worst-case
// disk usage with the only lever the platform gives us. The cache simply
// re-warms from the CDN as the user keeps using the app.

//
// When it runs
// ------------
// Measuring is NOT cheap: `Directory.size` walks the cache directories synchronously on the JS
// thread. On the Android emulator a 31 MB cache took 335-414 ms, and it ran in the launch's idle
// phase, before the navigator had drawn the chat list, so it delayed the first screen by that much.
// The walk grows with the number of cached files, so a phone with a full cache paid more.
//
// So the check waits for the first time the app goes to the background (nobody is looking, and a
// blocked JS thread costs nothing there) and runs at most once a day. The cache grows by what the user
// scrolls through, so a daily check bounds it just as well as a check on every launch did.
import { AppState, type AppStateStatus } from 'react-native';
import {
  measureImageCacheBytes,
  clearImageCache,
  isImageCacheMeasurable,
} from './imageCacheStore';
import { kvGetStringRawSync, kvSetStringRaw } from './kvStore';

/**
 * Hard cap for expo-image's on-disk cache. 400 MB is conservative: large
 * enough that normal use never trips it (so we don't thrash the cache and pay
 * needless re-downloads), but small enough that it can never grow into the
 * storage-exhaustion / crash territory we're guarding against. Images
 * re-download cheaply via the CDN proxy on demand, so clearing when over this
 * cap is safe and low-cost.
 */
export const MAX_IMAGE_DISK_CACHE_BYTES = 400 * 1024 * 1024; // 400 MB

// Run at most once per app session. Even if some future caller invokes this
// again, we no-op after the first attempt — measuring the disk repeatedly
// would be wasted work.
let hasRunThisSession = false;

/**
 * Enforce the on-disk image-cache cap. Best-effort and fully guarded — a
 * failure here must NEVER throw to the caller (a crash here would be worse
 * than an oversized cache). Normally reached through `scheduleImageDiskCacheCap`.
 *
 * Behaviour:
 *   • Older binary where measurement isn't possible → no-op.
 *   • Cache size unmeasurable right now (null) → no-op.
 *   • Over the cap → clear the whole expo-image disk + memory cache.
 *   • At/under the cap → leave it alone.
 */
export async function enforceImageDiskCacheCap(): Promise<void> {
  if (hasRunThisSession) return;
  hasRunThisSession = true;

  try {
    // Older native binary that can't size the disk cache — nothing we can
    // safely do, so leave the cache untouched.
    if (!isImageCacheMeasurable()) return;

    // Pass [] — we only need the total, so rely on the known cache-dir names
    // rather than probing specific URLs.
    const bytes = await measureImageCacheBytes([]);

    // null = genuinely unmeasurable on this binary right now. Don't guess; a
    // blind clear could throw away a healthy cache for no reason.
    if (bytes === null) return;

    if (bytes > MAX_IMAGE_DISK_CACHE_BYTES) {
      await clearImageCache();
    }
  } catch {
    // Swallow everything — this is a best-effort maintenance task and must
    // never surface an error to the caller.
  }
}

/** Device-wide, not per account: the image cache is shared by every account on the device. */
const LAST_CHECK_KEY = '@san:image_disk_cache_checked_at';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
let scheduled = false;

/**
 * Arrange for `enforceImageDiskCacheCap` to run the next time the app goes to the background, unless
 * it ran within the last day. Call once at launch; later calls are no-ops. Never throws.
 */
export function scheduleImageDiskCacheCap(): void {
  if (scheduled) return;
  scheduled = true;
  try {
    const last = Number(kvGetStringRawSync(LAST_CHECK_KEY) || 0);
    const now = Date.now();
    // `last <= now`: a clock set back must not postpone the check indefinitely.
    if (Number.isFinite(last) && last <= now && now - last < CHECK_INTERVAL_MS) return;
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next !== 'background') return;
      sub.remove();
      enforceImageDiskCacheCap()
        .finally(() => {
          // After the check, so an app killed mid-way tries again next time. Without MMKV this is a
          // no-op and the check simply runs on the first background of every launch.
          try { kvSetStringRaw(LAST_CHECK_KEY, String(Date.now())); } catch {}
        })
        .catch(() => {});
    });
  } catch {
    // AppState or storage unavailable: skip the check this launch rather than risk the startup path.
  }
}
