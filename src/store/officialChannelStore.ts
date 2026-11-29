/**
 * Whether the official channel is in the chat list, per account (the kv store namespaces keys by
 * account). Read straight from the kv store on every render (MMKV reads are synchronous and cheap),
 * so an account switch shows that account's choice without any hydration step; a change notifies
 * every subscribed screen at once.
 */
import { useSyncExternalStore } from 'react';
import { kvGetJSONSync, kvSetJSON } from '../services/kvStore';

const KEY = 'official_channel_in_list';
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function isOfficialChannelInList(): boolean {
  return kvGetJSONSync<boolean>(KEY, false) === true;
}

export function setOfficialChannelInList(value: boolean): void {
  kvSetJSON(KEY, value);
  listeners.forEach((fn) => fn());
}

/**
 * Re-read after the account namespace changes (`setCacheAccount`, at startup and on a switch).
 *
 * The namespace is set in an effect in app/_layout.tsx, after the first render, so the chat list's
 * first read of this flag is under `anon` (false). The list's next render corrects it, which comes
 * at once in practice; this makes it not depend on that. Same as `syncMiniAppsAccount`.
 */
export function syncOfficialChannelAccount(): void {
  listeners.forEach((fn) => fn());
}

export function useOfficialChannelInList(): boolean {
  return useSyncExternalStore(subscribe, isOfficialChannelInList, isOfficialChannelInList);
}
