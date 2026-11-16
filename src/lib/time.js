// Time helpers. Storage is always UTC epoch milliseconds; display is IST.
export const IST_TIMEZONE = 'Asia/Kolkata';

const istFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function nowMs() {
  return Date.now();
}

export function isoUtc(ms = nowMs()) {
  return new Date(ms).toISOString();
}

/** "2026-11-16 11:34:02" in IST. */
export function istString(ms = nowMs()) {
  const parts = Object.fromEntries(
    istFormatter
      .formatToParts(new Date(ms))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Day boundary used for daily P&L resets: 00:00 IST. */
export function istDayKey(ms = nowMs()) {
  return istString(ms).slice(0, 10);
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export function minutes(n) {
  return n * 60_000;
}

/** Start of the IST day (UTC+05:30, no DST) as epoch milliseconds. */
export function istDayStartMs(ms = nowMs()) {
  const offset = 5.5 * 3_600_000;
  return Math.floor((ms + offset) / 86_400_000) * 86_400_000 - offset;
}

export function days(n) {
  return n * 86_400_000;
}
