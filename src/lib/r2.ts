// Cloudflare R2 upload client (proxied through our Vercel function).
//
// IMPORTANT: this module contains NO secrets. The R2 API token is held only
// by our Vercel function (/api/r2-upload), so a decompiled APK can't write
// arbitrary objects into the bucket.
//
// Files are served via the bucket's public hostname (pub-*.r2.dev) sitting
// behind Cloudflare's CDN, so reads cost zero egress forever — the whole
// point of moving image hosting off Supabase.

// Pure module, no dependencies of its own, so a static import here cannot create
// a cycle — and the error path must be able to classify without an await.
import { classifyUploadFailure, type UploadFailureReason } from './uploadFailure';

const UPLOAD_ENDPOINT = 'https://san-m-app.com/api/r2-upload';

/**
 * Upload timeout. Generous compared to the 8 s API-client default because the body
 * can be up to 4 MB on a slow uplink — but FINITE, which is the point: without it a
 * captive portal leaves the promise unresolved forever (see the note at the call
 * site).
 */
const UPLOAD_TIMEOUT_MS = 45000;

type UploadPrefix = 'posts' | 'avatars' | 'banners' | 'chat';

interface UploadResult {
  url: string | null;
  /**
   * Short, non-leaking summary for logs and for legacy call sites.
   *
   * This used to be `upload failed (${status}) ${detail}` where `detail` was the
   * raw response body — which is how `{"error":"unauthorised"}` ended up in a
   * user-facing alert. The body is no longer interpolated anywhere.
   */
  error: string | null;
  /**
   * Machine-readable cause. Prefer this over `error` at any call site that shows
   * something to the user or decides whether to retry.
   */
  reason?: UploadFailureReason;
}

const PREFIX_BY_KEY: Record<string, UploadPrefix> = {
  chat: 'chat',
  avatars: 'avatars',
  banners: 'banners',
};

function detectContentType(uri: string): { contentType: string; ext: string } {
  const q = uri.indexOf('?');
  const cleanUri = q >= 0 ? uri.slice(0, q) : uri;
  const dot = cleanUri.lastIndexOf('.');
  const rawExt = dot >= 0 ? cleanUri.slice(dot + 1).toLowerCase() : 'jpg';
  switch (rawExt) {
    case 'jpg':
    case 'jpeg':
      return { contentType: 'image/jpeg', ext: 'jpg' };
    case 'png':
      return { contentType: 'image/png', ext: 'png' };
    case 'webp':
      return { contentType: 'image/webp', ext: 'webp' };
    case 'gif':
      return { contentType: 'image/gif', ext: 'gif' };
    case 'heic':
      return { contentType: 'image/heic', ext: 'heic' };
    default:
      return { contentType: 'image/jpeg', ext: 'jpg' };
  }
}

/**
 * Backwards-compatible flag for the supabase fallback path. The actual gating
 * is done server-side: if R2 env vars are missing, the upload endpoint
 * returns 503 and the caller falls back to Supabase Storage.
 */
export function isR2PublicConfigured(): boolean {
  return true;
}

// ── THE FILE GOES UP FROM DISK, NOT THROUGH JS ────────────────────────────────
//
// The fetch path below moves the whole file through the JS thread twice: React
// Native reads `file://` into a blob and base64-decodes it to make the buffer,
// then base64-encodes the buffer again for its networking module. A 1-4 MB photo
// held the JS thread for hundreds of ms to seconds, so nothing answered while a
// banner, avatar, chat or post photo uploaded. The legacy expo-file-system upload
// task sends the file natively: same URL, method, headers and raw bytes.
//
// This ships over the air, so the module is loaded guarded (as expo-screen-capture
// is in src/hooks/useScreenCaptureGuard.ts). Without it, or for a URI it cannot
// read (`content://`, `ph://`), the upload takes the fetch path as before.

/**
 * The part of `expo-file-system/legacy` used here. Typed locally, not imported: that entry
 * resolves to the package's TypeScript source, which tsc would then check as ours.
 */
interface NativeUploadTask {
  uploadAsync(): Promise<{ status: number; body?: string | null } | null | undefined>;
  cancelAsync(): Promise<void>;
}

interface LegacyFileSystem {
  getInfoAsync(uri: string): Promise<{ exists: boolean; isDirectory?: boolean; size?: number }>;
  createUploadTask(
    url: string,
    fileUri: string,
    options: { httpMethod: 'POST'; uploadType: number; sessionType: number; headers: Record<string, string> },
  ): NativeUploadTask;
  FileSystemUploadType: { BINARY_CONTENT: number };
  FileSystemSessionType: { FOREGROUND: number };
}

let legacyFileSystem: LegacyFileSystem | null | undefined;

function loadLegacyFileSystem(): LegacyFileSystem | null {
  if (legacyFileSystem !== undefined) return legacyFileSystem;
  legacyFileSystem = null;
  try {
    // The package swaps in an empty shim when the native module is missing, so the
    // check is on the native module itself.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireOptionalNativeModule } = require('expo-modules-core');
    const native = requireOptionalNativeModule('ExponentFileSystem');
    if (
      typeof native?.getInfoAsync !== 'function' ||
      typeof native?.uploadTaskStartAsync !== 'function' ||
      typeof native?.networkTaskCancelAsync !== 'function'
    ) {
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('expo-file-system/legacy');
    if (
      typeof fs?.getInfoAsync === 'function' &&
      typeof fs?.createUploadTask === 'function' &&
      fs?.FileSystemUploadType &&
      fs?.FileSystemSessionType
    ) {
      legacyFileSystem = fs as LegacyFileSystem;
    }
  } catch {
    legacyFileSystem = null;
  }
  return legacyFileSystem;
}

type DiskOutcome =
  | { kind: 'response'; status: number; body: string | null }
  | { kind: 'timeout' }
  | { kind: 'network' };

/**
 * `uploadToR2` without the bytes entering JS. `null` when it cannot be done here, before
 * anything is sent (no native module, not a `file://` URI, no such file): the caller then
 * takes the fetch path. Every other outcome maps to the same result the fetch path gives.
 */
async function uploadFromDisk(localUri: string, url: string, contentType: string): Promise<UploadResult | null> {
  if (!/^file:\/\//i.test(localUri)) return null;
  const fs = loadLegacyFileSystem();
  if (!fs) return null;

  // The empty-file check, from the size on disk instead of the bytes.
  let size: number;
  try {
    const info = await fs.getInfoAsync(localUri);
    if (!info?.exists || info.isDirectory || typeof info.size !== 'number') return null;
    size = info.size;
  } catch {
    return null;
  }
  if (size === 0) {
    return { url: null, error: 'empty file' };
  }

  // As on the fetch path: lazily, and read at call time.
  const { getAuthToken } = await import('../services/authClient');
  const token = getAuthToken();
  if (!token) {
    return { url: null, error: 'not signed in', reason: 'not_signed_in' };
  }

  let task: NativeUploadTask;
  try {
    task = fs.createUploadTask(url, localUri, {
      httpMethod: 'POST',
      uploadType: fs.FileSystemUploadType.BINARY_CONTENT,
      // iOS: a background session never fails on a dead connection, it waits, so being
      // offline would surface only as the timeout. Android has one kind of session.
      sessionType: fs.FileSystemSessionType.FOREGROUND,
      headers: { 'Content-Type': contentType, Authorization: `Bearer ${token}` },
    });
    if (typeof task?.uploadAsync !== 'function' || typeof task?.cancelAsync !== 'function') return null;
  } catch {
    return null;
  }

  const cancel = () => {
    try {
      task.cancelAsync().catch(() => {});
    } catch {}
  };
  const outcome = await new Promise<DiskOutcome>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = (o: DiskOutcome) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(o);
    };
    // The fetch path's timeout. Settled here, not when the native side confirms the cancel,
    // so it holds even if the cancel never reports back.
    timer = setTimeout(() => {
      cancel();
      settle({ kind: 'timeout' });
    }, UPLOAD_TIMEOUT_MS);
    task.uploadAsync().then(
      // `null` is a cancelled task. Only the timer cancels, and it settles first, so here the
      // request was dropped without a response.
      (res) => settle(res ? { kind: 'response', status: res.status, body: res.body ?? null } : { kind: 'network' }),
      () => {
        // A transport failure. The rejection leaves the module's progress listener
        // registered, and the cancel removes it.
        cancel();
        settle({ kind: 'network' });
      },
    );
  });

  if (outcome.kind === 'timeout') {
    return {
      url: null,
      error: 'upload timed out',
      reason: classifyUploadFailure({ status: null, transportError: 'abort', token }),
    };
  }
  if (outcome.kind === 'network') {
    return {
      url: null,
      error: 'network error',
      reason: classifyUploadFailure({ status: null, transportError: 'network', token }),
    };
  }
  const ok = outcome.status >= 200 && outcome.status < 300;
  if (!ok) {
    // The status only, never the body (see the fetch path).
    const reason = classifyUploadFailure({ status: outcome.status, token });
    return { url: null, error: `upload failed (${outcome.status})`, reason };
  }
  // Like `res.json()`: a body that is not JSON throws into the caller's catch.
  const data = JSON.parse(outcome.body ?? '') as { url?: string } | null;
  if (!data?.url) {
    return { url: null, error: 'malformed response', reason: 'server_error' };
  }
  return { url: data.url, error: null };
}

/**
 * Upload a local file URI to R2 by streaming its bytes through our Vercel
 * function. The server picks the final object key and returns the public URL.
 */
export async function uploadToR2(
  localUri: string,
  legacyKey: string,
  forcedContentType?: string,
): Promise<UploadResult> {
  try {
    const detected = detectContentType(localUri);
    const contentType = forcedContentType || detected.contentType;
    const ext = detected.ext;

    // Derive bucket prefix from the legacy key arg so existing call sites
    // (chat/<file>.jpg, etc.) keep landing in the right folder.
    const firstSegment = legacyKey.split('/')[0]?.toLowerCase() || '';
    const prefix: UploadPrefix = PREFIX_BY_KEY[firstSegment] || 'posts';
    // One URL for both paths below, so the native upload cannot drift from the fetch one.
    const url = `${UPLOAD_ENDPOINT}?prefix=${prefix}&ext=${ext}&type=${encodeURIComponent(contentType)}`;

    // From disk when this binary can; `null` means the fetch path below.
    const fromDisk = await uploadFromDisk(localUri, url, contentType);
    if (fromDisk) return fromDisk;

    // Read the local file as bytes. fetch() on file:// works in RN.
    const fileRes = await fetch(localUri);
    const arrayBuffer = await fileRes.arrayBuffer();
    // (local read — no timeout needed, there is no network involved)
    if (arrayBuffer.byteLength === 0) {
      return { url: null, error: 'empty file' };
    }

    // The upload endpoint now requires a Worker-issued JWT — it used to accept
    // anonymous writes, which made the bucket free file hosting for anyone who knew
    // the URL. Imported lazily so this module keeps no import cycle with the auth
    // client, and read at call time so a token refreshed mid-session is picked up.
    const { getAuthToken } = await import('../services/authClient');
    const token = getAuthToken();
    if (!token) {
      return { url: null, error: 'not signed in', reason: 'not_signed_in' };
    }

    // ── Timeout ──────────────────────────────────────────────────────────────
    // This upload had NO timeout, and it is the worst place in the app to be
    // missing one: on a captive portal (airplane mode with a hotspot, hotel Wi-Fi,
    // a throttled mobile network) the socket is accepted and never answered, so the
    // await never settles. `offlineQueue.uploadImageWithRetry` wraps this in three
    // attempts, so a `create_post` mutation could sit in a permanently unresolved
    // promise chain and the post would never settle either way — no success, no
    // failure, no retry.
    //
    // 45 s rather than the API client's 8 s: this is up to 4 MB of body on a
    // possibly-slow uplink, so the budget has to cover a genuinely slow success.
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': contentType, Authorization: `Bearer ${token}` },
        body: arrayBuffer as any,
        signal: controller.signal,
      });
    } catch (e: any) {
      // An abort surfaces as a distinct, actionable error so the retry logic in
      // `offlineQueue` can back off instead of treating it as a permanent failure.
      if (e?.name === 'AbortError') {
        return {
          url: null,
          error: 'upload timed out',
          reason: classifyUploadFailure({ status: null, transportError: 'abort', token }),
        };
      }
      // Any other throw from `fetch` is a transport failure, not an HTTP result.
      // Classifying it as `offline` lets the caller queue it rather than showing a
      // dead end; previously it escaped to the outer catch and became the opaque
      // `e?.message`.
      return {
        url: null,
        error: 'network error',
        reason: classifyUploadFailure({ status: null, transportError: 'network', token }),
      };
    } finally {
      clearTimeout(abortTimer);
    }

    if (!res.ok) {
      // The response body is deliberately NOT read into the returned error. It is
      // what put `{"error":"unauthorised"}` in front of the user. The status code
      // plus the token's own `exp` is everything the classifier needs.
      const reason = classifyUploadFailure({ status: res.status, token });
      return { url: null, error: `upload failed (${res.status})`, reason };
    }

    const data = (await res.json()) as { url?: string };
    if (!data?.url) {
      return { url: null, error: 'malformed response', reason: 'server_error' };
    }
    return { url: data.url, error: null };
  } catch (e: any) {
    // Reached only for failures outside the network call itself — reading the
    // local file, or parsing the success body.
    return { url: null, error: e?.message || 'Unknown error', reason: 'server_error' };
  }
}
