import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import {
  clearAuthToken,
  getAuthToken,
  me as authMe,
  setAuthToken,
} from '../services/authClient';
// ── THE SIGNED-IN USER IS KNOWN BEFORE THE FIRST RENDER (Nov 2026) ───────────────────────────────
//
// With AsyncStorage the user arrived a native round trip after launch. The root layout's ready
// effect (app/_layout.tsx) could then run first and call `setCacheAccount(undefined)`, so the session
// read and wrote the `anon` cache until the next account change. From MMKV the store is hydrated
// inside `create()`. The first launch after this change still reads AsyncStorage once (and copies it
// into MMKV), exactly as before; see syncPersistStorage.
import { syncPersistStorage } from './syncPersistStorage';

export interface UserLink {
  type: string;
  url: string;
}

export interface User {
  id: string;
  username: string;
  displayName: string;
  emoji: string;
  avatar?: string;
  bio?: string;
  pin?: string;
  deviceKey?: string;
  links?: UserLink[];
  bannerUrl?: string;
  themeId?: string;
  badge?: string;
  is_verified?: boolean;
  /** Owner-controlled flag: when true, viewers can't screenshot/record this account's profile & chats. */
  screenshots_disabled?: boolean;
}

interface AuthStoreState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  hasHydrated: boolean;
  setHasHydrated: (hydrated: boolean) => void;
  login: (user: User, token?: string) => void;
  logout: () => void;
  setLoading: (loading: boolean) => void;
  updateProfile: (updates: Partial<User>) => void;
  /**
   * Re-hydrate the user object from the Worker's `/v1/auth/me` if a
   * token is in MMKV. Called once on app boot from the root layout.
   * Returns `true` when the user is authenticated, `false` otherwise.
   */
  restoreSession: () => Promise<boolean>;
}

/**
 * Field-by-field equality for two user records. A key that is missing counts as `undefined`: the
 * persisted copy went through JSON, which drops `undefined` fields. `links` is compared by value.
 */
function sameUser(a: User | null | undefined, b: User): boolean {
  if (!a) return false;
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const k of keys) {
    const p = x[k];
    const q = y[k];
    if (Object.is(p, q)) continue;
    if (p && q && typeof p === 'object' && typeof q === 'object' && JSON.stringify(p) === JSON.stringify(q)) continue;
    return false;
  }
  return true;
}

export const useAuthStore = create<AuthStoreState>()(
  persist(
    (set, get) => ({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      hasHydrated: false,
      setHasHydrated: (hydrated) => set({ hasHydrated: hydrated }),
      login: (user, token) => {
        // Mirror the JWT into MMKV so apiClient picks it up immediately
        // — zustand-persist writes are async, MMKV is synchronous.
        //
        // Hardening: only write the supplied token when it actually
        // looks like a JWT (a JWS compact serialisation always starts
        // with the base64-encoded `{"` which is the literal `eyJ`).
        // The auth screens previously passed `'token-' + Date.now()`
        // here, which silently clobbered the real JWT that authClient
        // had already saved — every subsequent authed request then
        // 401'd against the Worker and the user got logged straight
        // out. Guarding here means a stray synthetic value can't ever
        // recreate that bug.
        const looksLikeJwt = typeof token === 'string' && token.startsWith('eyJ');
        if (looksLikeJwt) {
          try { setAuthToken(token!); } catch {}
        }
        const persistedToken = getAuthToken();
        set({
          user,
          token: looksLikeJwt ? token! : (persistedToken || token || 'mock-token'),
          isAuthenticated: true,
        });
      },
      logout: () => {
        try { clearAuthToken(); } catch {}
        set({ user: null, token: null, isAuthenticated: false });
      },
      setLoading: (isLoading) => set({ isLoading }),
      updateProfile: (updates) =>
        set((state) => ({
          user: state.user ? { ...state.user, ...updates } : null,
        })),
      restoreSession: async () => {
        const tok = getAuthToken();
        if (!tok) return false;
        try {
          const { profile, error, unauthorised } = await authMe();
          if (error || !profile) {
            // SAFETY: only a GENUINE auth rejection (HTTP 401 / Worker
            // `error === 'unauthorised'`) may wipe the token. Transient
            // or transport failures — timeout, offline, network error,
            // 5xx, bad-json — must KEEP the (still-valid) 30-day token
            // and session intact. restoreSession() runs on boot AND on
            // every foreground, so treating a hiccup as a logout would
            // force a needless PIN re-login. Stay optimistic: cached UI
            // remains usable and the next successful call / foreground
            // revalidates.
            if (unauthorised) {
              try { clearAuthToken(); } catch {}
              set({ user: null, token: null, isAuthenticated: false });
              return false;
            }
            return true;
          }
          const existing = get().user;
          const nextUser: User = {
            id: profile.id,
            username: profile.username,
            displayName: profile.display_name,
            emoji: profile.emoji,
            bio: profile.bio,
            deviceKey: profile.device_key,
            badge: profile.badge || undefined,
            is_verified: !!profile.is_verified,
            bannerUrl: profile.banner_url || undefined,
            themeId: profile.theme_id || undefined,
            // Kept as it is when the answer does not carry the field. A Worker that did not
            // project it is exactly why the switch kept turning itself off: this ran on every
            // launch and foreground and wrote `false` over the owner's choice.
            screenshots_disabled:
              (profile as any).screenshots_disabled != null
                ? !!(profile as any).screenshots_disabled
                : !!existing?.screenshots_disabled,
            links: (profile.links || undefined) as any,
            // Preserve the in-memory PIN if the user already entered
            // one this session — the Worker doesn't send it back.
            pin: existing?.pin,
          };
          // The answer usually matches what is already held. Writing it anyway made a new `user`
          // object on every launch and every foreground: each screen that selects the user
          // re-rendered, and the persisted auth state was serialised and written again.
          const s = get();
          if (!(s.token === tok && s.isAuthenticated && sameUser(existing, nextUser))) {
            set({ user: nextUser, token: tok, isAuthenticated: true });
          }
          // Re-scope the per-account cache + sync throttle to the
          // token's profile id. If the persisted zustand user and the
          // token's user disagree (interrupted account switch / token
          // rotation), the cache namespace may still point at a stale
          // account; this realigns it to the authoritative /me id.
          // Idempotent when already pointing there. Guarded +
          // fire-and-forget so it can never throw or block boot. Note:
          // entityStore.hydrate is intentionally NOT called here — boot
          // already handles hydration.
          try {
            void (async () => {
              try {
                const { setCacheAccount, getCacheAccount } = await import('../services/cacheService');
                const moved = getCacheAccount() !== profile.id;
                setCacheAccount(profile.id);
                // When the namespace pointer just moved, unread counts and read watermarks were read
                // under whatever it was before, so re-read them now — otherwise `reconcile` can run
                // against empty maps and overwrite the real ones. See the header of chatUnreadStore.
                // Only then: this runs on every launch and foreground, the root layout has already
                // re-read them for the account it set, and each re-read hands out new maps, which
                // re-renders every unread badge.
                if (moved) {
                  try {
                    const { useChatUnread } = await import('./chatUnreadStore');
                    useChatUnread.getState().rehydrate();
                  } catch {}
                  try {
                    const { syncMiniAppsAccount } = await import('./miniAppsStore');
                    syncMiniAppsAccount();
                  } catch {}
                }
              } catch {}
              try {
                const { setThrottleAccount } = await import('../services/syncThrottle');
                setThrottleAccount(profile.id);
              } catch {}
            })();
          } catch {}
          return true;
        } catch {
          // Unexpected throw is treated as transient, NOT an auth
          // rejection — keep the existing token/session rather than
          // logging the user out on a hiccup.
          return true;
        }
      },
    }),
    {
      name: 'auth-state',
      storage: createJSONStorage(() => syncPersistStorage),
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isAuthenticated: state.isAuthenticated,
      }),
      onRehydrateStorage: () => (state, error) => {
        if (state) {
          state.setHasHydrated(true);
        } else {
          // Only on a failed read. With a synchronous storage that can happen inside `create()`,
          // before `useAuthStore` is assigned, so the write waits a tick instead of throwing at launch.
          setTimeout(() => useAuthStore.setState({ hasHydrated: true }), 0);
        }
      },
    }
  )
);
