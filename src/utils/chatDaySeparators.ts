// ── Day separators for the chat transcript ──────────────────────────────────
//
// Telegram-style: a small centred date chip is drawn above the first message of
// each calendar day, so scrolling back through history stays oriented.
//
// Everything here is pure and takes an injectable `now`, so the boundary rules
// (which are the whole risk surface) are unit-testable without a clock.
//
// CORRECTNESS NOTES — these are the parts that quietly break if done naively:
//
//   * Days are LOCAL, never UTC. Two messages 10 minutes apart can belong to
//     different calendar days for the user while sharing a UTC date (and vice
//     versa). Using `getFullYear/getMonth/getDate` resolves in the device's own
//     zone, which is what the user sees on the clock.
//   * Because the day is taken from the LOCAL time (the timestamp shifted by the
//     zone's offset at that instant, see `localDayNumber`) rather than by dividing
//     the raw UTC timestamp by 86 400 000, DST transitions (23- and 25-hour days)
//     and half-hour/45-minute offset zones (India, Nepal, parts of Australia) all
//     work without special cases.
//   * "Today"/"Yesterday" are computed by comparing local days, not by
//     differencing milliseconds — a 25-hour DST day would otherwise report a
//     message from yesterday evening as two days ago.
//   * Unparseable / missing timestamps never produce a chip and never throw.

/** A stable, sortable local-calendar-day key: `YYYY-M-D` in the device's zone. */
export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Parse an ISO string, returning null for anything unusable. */
function parseIso(iso: string | undefined | null): Date | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

export interface DaySeparatorInput {
  id: string;
  /** ISO timestamp of the message. */
  createdAt?: string;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/**
 * One `Date` reused by `localDayNumber` and `absoluteLabel`, so turning a timestamp into a day
 * allocates nothing. Sharing it is safe: both are synchronous and read it straight after setting it.
 */
const scratchDate = new Date(0);

/**
 * The local calendar day of `ms`, as a whole number of days since 1970-01-01 in the device's zone.
 *
 * It groups exactly like `localDayKey`, by definition rather than by luck. The spec derives
 * `getFullYear`/`getMonth`/`getDate` from `Day(LocalTime(t))` = floor(LocalTime(t) / msPerDay), and
 * defines `getTimezoneOffset()` as `(t - LocalTime(t)) / msPerMinute`; this computes that same
 * floor. So two timestamps have equal Y/M/D exactly when this number is equal, DST days and
 * half-hour zones included. Later days get larger numbers, which is what lets `buildDayLabels` test
 * "this year" with two comparisons.
 *
 * Against `localDayKey` it does one local-time conversion instead of three, allocates neither a
 * `Date` nor a key string, and the walk compares numbers instead of strings.
 */
function localDayNumber(ms: number): number {
  scratchDate.setTime(ms);
  return Math.floor((ms - scratchDate.getTimezoneOffset() * MS_PER_MINUTE) / MS_PER_DAY);
}

/**
 * Per-message day cache.
 *
 * WHY THIS EXISTS
 *
 * The day pass (`buildDayLabels` in the chat screen, `buildDaySeparators` here) is recomputed on
 * EVERY change to a conversation's message array, and in `app/chat/[id].tsx` that array changes
 * constantly: every send (a photo send writes it about three times — optimistic add, server-id
 * reconcile, upload-URL swap), every realtime arrival, every edit, every delete, every history-poll
 * merge, every older page loaded, every photo-heal pass. Once the user has opened search or jumped to
 * an old reply, the full history is in the store, so each of those recomputes walked up to a
 * thousand messages.
 *
 * And per message the walk did the expensive part of date handling: `Date.parse` on an ISO string,
 * a `Date` allocation, three getter calls and a template-string allocation for the key. None of it
 * cheap in Hermes, and all of it repeated for messages whose timestamp had not changed — which is
 * every message except the one that just arrived.
 *
 * A message's day is a pure function of its immutable `createdAt`, so it can be cached against the
 * message object itself. The walk still visits every row (it has to — a separator depends on the
 * row before it), but each visit becomes a WeakMap lookup and a number comparison instead of parsing
 * a date.
 *
 * A WeakMap keyed on the message object is the right cache here: entries disappear with the messages
 * themselves, so a long session moving through many conversations cannot accumulate anything, and
 * there is no key to invalidate. Writers that rebuild rows with `.map(m => ({ ...m }))` produce new
 * objects and correctly miss the cache — which is what we want, since a rebuilt row may carry a new
 * timestamp.
 */
const dayCache = new WeakMap<object, number>();

/** `localDayNumber` for a message, memoized on the message object. `NaN` = unusable timestamp. */
function cachedDay(m: DaySeparatorInput): number {
  // `m` is always an object in practice, but a primitive would throw on WeakMap.get — and a
  // day-separator pass must never be the thing that takes a chat screen down.
  if (typeof m !== 'object' || m === null) return NaN;
  const hit = dayCache.get(m);
  // `undefined` means "not cached"; `NaN` is a cached negative (unusable timestamp), which must
  // NOT be recomputed on every pass either — a transcript full of malformed rows would otherwise
  // keep paying the full `Date.parse` cost forever.
  if (hit !== undefined) return hit;
  // Same acceptance as `parseIso`: empty or missing is unusable, and so is anything `Date.parse`
  // cannot read.
  const ms = m.createdAt ? Date.parse(m.createdAt) : NaN;
  const day = Number.isFinite(ms) ? localDayNumber(ms) : NaN;
  dayCache.set(m, day);
  return day;
}

/**
 * Given messages in OLDEST → NEWEST order, return the ids that begin a new local
 * calendar day, mapped to the timestamp to render.
 *
 * The first message with a usable timestamp always gets a chip — the top of the
 * loaded transcript should state its date rather than leaving the oldest visible
 * day unlabelled.
 *
 * Messages with unusable timestamps are skipped entirely: they neither get a chip
 * nor break the run of the day around them.
 */
export function buildDaySeparators(
  messages: readonly DaySeparatorInput[],
): Map<string, string> {
  const out = new Map<string, string>();
  let prevDay = NaN;

  for (const m of messages) {
    const day = cachedDay(m);
    // Unusable timestamp (NaN, the only value not equal to itself): no chip, and the run of the
    // day around it is not broken.
    if (day !== day) continue;
    if (day !== prevDay) {
      out.set(m.id, m.createdAt as string);
      prevDay = day;
    }
  }

  return out;
}

export type DayRelation = 'today' | 'yesterday' | 'thisYear' | 'olderYear';

/**
 * Classify a timestamp relative to `now`, by LOCAL day. Split out from the
 * formatting so the (locale-dependent) label rendering and the (locale-agnostic)
 * date logic can be tested separately.
 */
export function classifyDay(iso: string, now: number): DayRelation | null {
  const d = parseIso(iso);
  if (!d) return null;

  const nowDate = new Date(now);
  if (localDayKey(d) === localDayKey(nowDate)) return 'today';

  // Yesterday = the local day before today. Derived by stepping the DATE
  // component back one, which `Date` normalises across month/year ends, so this
  // is correct on the 1st of a month, on Jan 1st, and across DST shifts.
  const y = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1);
  if (localDayKey(d) === localDayKey(y)) return 'yesterday';

  return d.getFullYear() === nowDate.getFullYear() ? 'thisYear' : 'olderYear';
}

/**
 * `Intl` availability guard.
 *
 * Hermes can be built without full ICU, in which case `Intl.DateTimeFormat`
 * either is missing or silently ignores the locale. Probing once and caching the
 * answer keeps the label locale-correct on every device that CAN do it, and
 * falls back to a deterministic numeric format everywhere else, instead of
 * throwing on a device we cannot test from here.
 */
let intlUsable: boolean | null = null;
function canUseIntl(): boolean {
  if (intlUsable !== null) return intlUsable;
  try {
    intlUsable =
      typeof Intl !== 'undefined' &&
      typeof Intl.DateTimeFormat === 'function' &&
      // A formatter that produces SOMETHING for a known date.
      new Intl.DateTimeFormat('en', { month: 'long', day: 'numeric' }).format(
        new Date(0),
      ).length > 0;
  } catch {
    intlUsable = false;
  }
  return intlUsable;
}

/** Cache formatters per locale+shape — constructing one is not cheap. */
const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatterFor(locale: string, withYear: boolean): Intl.DateTimeFormat | null {
  if (!canUseIntl()) return null;
  const cacheKey = `${locale}|${withYear ? 'y' : 'n'}`;
  const hit = formatterCache.get(cacheKey);
  if (hit) return hit;
  try {
    const f = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(withYear ? { year: 'numeric' } : {}),
    });
    formatterCache.set(cacheKey, f);
    return f;
  } catch {
    // An unknown/malformed locale tag must not take the chip down with it.
    return null;
  }
}

/**
 * Month names for the app's two locales, spelled as `Intl` prints them in a day-and-month date.
 *
 * ── WHY RU AND EN NO LONGER GO THROUGH `Intl` ─────────────────────────────────
 *
 * The first `Intl.DateTimeFormat` built for a locale in a session loads that locale's data, and in
 * Hermes that is native work on the JS thread: on the Android emulator the first Russian formatter
 * took about 651 ms. The chat's day pass could build three of them: the 'en' probe in `canUseIntl`,
 * the day-and-month formatter, and, the first time a chat showed a day from an earlier year, the
 * with-year one. The launch prewarm only ever built the first two, so every session paid for the
 * third inside a chat, and a chat opened in the first ~3 s after launch paid for all three. The
 * owner's phone exports show long tasks of 592 ms and 645 ms with `chat.dayLabels(451)` and
 * `chat.dayLabels(69)` as the last marks before them; the rest of the pass is per-row and per-chip
 * work of milliseconds to tens of milliseconds, so a formatter build is the one candidate of that
 * size inside it. On top of that the pass called `format()` once per chip on every change to the
 * message array, and on Android each `format()` is a call into Java (see `formatMessageTime` in
 * mockData.ts: 13.7 ms of one chat open).
 *
 * The app has exactly two locales (`Locale` in src/i18n/store.ts), and for them the chip's two
 * shapes are fixed CLDR patterns:
 *
 *   ru  { day, month: 'long' }          d MMMM           5 января
 *   ru  { day, month: 'long', year }    d MMMM y 'г'.    5 января 2024 г.
 *   en  { day, month: 'long' }          MMMM d           January 5
 *   en  { day, month: 'long', year }    MMMM d, y        January 5, 2024
 *
 * Russian uses the genitive forms here («января»); the nominative «январь» is the stand-alone form,
 * which a date with a day in it never uses. Every space is a plain U+0020. Hermes asks the platform
 * for the same skeletons (Android: ICU4J `DateFormat.getPatternInstance`; iOS: NSDateFormatter
 * `setLocalizedDateFormatFromTemplate:`). Checked character for character against Node 24's ICU 77 /
 * CLDR 47 for all twelve months in both shapes; not checked on a device, which this repo cannot run.
 *
 * Every other locale still goes through `Intl`, unchanged (`formatterFor` above).
 */
const RU_MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const EN_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Whether `locale` gets the names above. Only where `Intl` exists at all, so a Hermes build without
 * it keeps printing the numeric fallback it always printed. The check is two `typeof`s, not a
 * formatter.
 */
let intlPresent: boolean | null = null;
function hasBuiltInNames(locale: string): boolean {
  if (locale !== 'ru' && locale !== 'en') return false;
  if (intlPresent === null) {
    intlPresent = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function';
  }
  return intlPresent;
}

/**
 * Absolute labels already built, per locale and shape (`${locale}|n`, `${locale}|y`), keyed by local
 * day number. A label is a pure function of those three, so it is made once per day per session
 * rather than once per chip per update. A 1000-message chat spans a few hundred days at most; past
 * `LABEL_CACHE_MAX` entries a map is cleared and refilled on demand, so it cannot grow without limit.
 */
const labelCache = new Map<string, Map<number, string>>();
const LABEL_CACHE_MAX = 4000;

function labelsFor(locale: string, withYear: boolean): Map<number, string> {
  const key = withYear ? `${locale}|y` : `${locale}|n`;
  let labels = labelCache.get(key);
  if (!labels) {
    labels = new Map<number, string>();
    labelCache.set(key, labels);
  } else if (labels.size > LABEL_CACHE_MAX) {
    labels.clear();
  }
  return labels;
}

/**
 * "5 января", "January 5, 2024": the absolute label for local day `day`, from `labels` when it has
 * been built before. `iso` is the message the chip sits on; only the `Intl` path reads it, only on a
 * miss, and it formats it exactly as `formatDaySeparator` always did.
 */
function absoluteLabel(
  day: number,
  iso: string,
  locale: string,
  withYear: boolean,
  labels: Map<number, string>,
): string {
  const hit = labels.get(day);
  if (hit !== undefined) return hit;
  let label: string;
  if (hasBuiltInNames(locale)) {
    // `day * MS_PER_DAY` is UTC midnight of a date whose UTC fields ARE the local calendar fields
    // (that is how `localDayNumber` made the number), so the UTC getters read the local Y/M/D with
    // no zone arithmetic.
    scratchDate.setTime(day * MS_PER_DAY);
    const d = scratchDate.getUTCDate();
    const month = scratchDate.getUTCMonth();
    const year = scratchDate.getUTCFullYear();
    if (locale === 'ru') {
      label = withYear ? `${d} ${RU_MONTHS_GENITIVE[month]} ${year} г.` : `${d} ${RU_MONTHS_GENITIVE[month]}`;
    } else {
      label = withYear ? `${EN_MONTHS[month]} ${d}, ${year}` : `${EN_MONTHS[month]} ${d}`;
    }
  } else {
    const date = new Date(Date.parse(iso));
    const formatter = formatterFor(locale, withYear);
    if (formatter) {
      label = formatter.format(date);
    } else {
      // Fallback: no ICU. Deterministic and unambiguous, if not localized.
      const dd = date.getDate();
      const mm = date.getMonth() + 1;
      label = withYear ? `${dd}.${mm}.${date.getFullYear()}` : `${dd}.${mm}`;
    }
  }
  labels.set(day, label);
  return label;
}

/**
 * Human label for a day-separator chip.
 *
 * `t` supplies the localized "Today"/"Yesterday" strings (they live in the app
 * dictionary, not in `Intl`). Absolute dates follow the active locale's own
 * pattern, spelled out above for ru and en and through `Intl.DateTimeFormat`
 * for any other locale, and the year is only shown when the message is from a
 * different year, which is what keeps the chip short.
 *
 * app/settings/devices.tsx formats its dates with this too.
 *
 * Returns null when the timestamp is unusable, so callers render no chip.
 */
export function formatDaySeparator(
  iso: string,
  now: number,
  locale: string,
  t: (key: string, fallback?: string) => string,
): string | null {
  const relation = classifyDay(iso, now);
  if (!relation) return null;

  if (relation === 'today') return t('chat.day.today', 'Сегодня');
  if (relation === 'yesterday') return t('chat.day.yesterday', 'Вчера');

  // `classifyDay` returned a relation, so the timestamp parses.
  const withYear = relation === 'olderYear';
  return absoluteLabel(localDayNumber(Date.parse(iso)), iso, locale, withYear, labelsFor(locale, withYear));
}

/**
 * The chips of a whole transcript: message id → label, for each message that begins a local calendar
 * day. Messages OLDEST → NEWEST.
 *
 * Same ids as `buildDaySeparators` and, for each, the same text as
 * `formatDaySeparator(createdAt, now, locale, t)`. The chat screen used to do exactly that pair, and
 * this is it in one pass. The difference is what an update costs:
 *
 *   • per message: a WeakMap lookup and a number comparison (`cachedDay`), as before;
 *   • per chip: at most four integer comparisons (today, yesterday, this year) and one Map lookup
 *     for the label. The old second step parsed the chip's timestamp twice, allocated four `Date`s
 *     and four key strings, and called `Intl`'s `format()`;
 *   • per call: `t` at most twice, and the today/yesterday/year bounds from one clock reading.
 *
 * So after the first pass of a session, an update builds no label at all unless a day appears that
 * has never been shown before (or the clock has crossed into a new day or year).
 */
export function buildDayLabels(
  messages: readonly DaySeparatorInput[],
  now: number,
  locale: string,
  t: (key: string, fallback?: string) => string,
): Map<string, string> {
  const out = new Map<string, string>();
  // Everything that depends on the clock, once per call. "Yesterday" is built exactly as in
  // `classifyDay` (step the date back one and let `Date` normalise it), so the two cannot disagree
  // on the 1st of a month, on Jan 1st or across a DST change.
  const nowDate = new Date(now);
  const nowYear = nowDate.getFullYear();
  const today = localDayNumber(now);
  const yesterday = localDayNumber(new Date(nowYear, nowDate.getMonth(), nowDate.getDate() - 1).getTime());
  // This year = from local Jan 1st up to, not including, the next Jan 1st. The same answer as
  // comparing `getFullYear()`s, because later days have larger numbers.
  const yearStart = localDayNumber(new Date(nowYear, 0, 1).getTime());
  const nextYearStart = localDayNumber(new Date(nowYear + 1, 0, 1).getTime());
  const sameYearLabels = labelsFor(locale, false);
  const olderYearLabels = labelsFor(locale, true);
  let todayLabel: string | undefined;
  let yesterdayLabel: string | undefined;
  let prevDay = NaN;

  for (const m of messages) {
    const day = cachedDay(m);
    // NaN (unusable timestamp) is skipped without breaking the day's run, as in `buildDaySeparators`.
    if (day !== day || day === prevDay) continue;
    prevDay = day;
    let label: string;
    if (day === today) label = todayLabel ??= t('chat.day.today', 'Сегодня');
    else if (day === yesterday) label = yesterdayLabel ??= t('chat.day.yesterday', 'Вчера');
    else if (day >= yearStart && day < nextYearStart) label = absoluteLabel(day, m.createdAt as string, locale, false, sameYearLabels);
    else label = absoluteLabel(day, m.createdAt as string, locale, true, olderYearLabels);
    // An empty dictionary entry renders no chip, as it always did.
    if (label) out.set(m.id, label);
  }

  return out;
}

/**
 * Build the day-chip formatter (and the Intl probe) now rather than in the first chat opened.
 * Called once, idle, after launch (app/_layout.tsx); see `prewarmShortAgo` for why.
 *
 * For ru and en there is nothing to build any more: their labels are spelled out above. Building a
 * formatter here anyway would only move the cost this file now avoids to three seconds after launch;
 * app/_layout.tsx runs its prewarm steps in separate turns because together they made one ~800 ms
 * task on the Android emulator.
 */
export function prewarmDaySeparators(locale: string): void {
  if (hasBuiltInNames(locale)) return;
  formatterFor(locale, false);
}

/**
 * Test seam: drop the memoized `Intl` probe, the formatter cache and the label cache.
 *
 * The per-message day cache is deliberately NOT cleared here. It is a WeakMap keyed on message
 * objects, so a test that builds fresh message objects (which every test does) cannot see a stale
 * entry — and exposing a clear for it would suggest the cache needs invalidating, which it does not.
 */
export function __resetDaySeparatorCaches(): void {
  intlUsable = null;
  intlPresent = null;
  formatterCache.clear();
  labelCache.clear();
}
