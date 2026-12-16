export type Clock = {
  /** `YYYY-MM-DD`. */
  day(ms: number): string;
  /** “Tuesday, October 27, 2026”. */
  longDate(ms: number): string;
  /** “Oct 27”, with the year when it isn’t `now`’s. */
  shortDate(ms: number, now?: number): string;
  /** “7:30 AM”. */
  timeOfDay(ms: number): string;
  /** `UTC-05:00`, or the computer’s zone name. */
  zone: string;
  /** Days follow the backup’s own offset, not the computer’s zone. */
  fromBackup: boolean;
};

const OFFSET_AT_END = /(Z|[+-]\d{2}:\d{2})$/;

const pad = (value: number) => String(value).padStart(2, '0');

function offsetMinutes(text: string): number {
  if (text === 'Z') return 0;
  const sign = text.startsWith('-') ? -1 : 1;
  const [hours = 0, minutes = 0] = text.slice(1).split(':').map(Number);
  return sign * (hours * 60 + minutes);
}

function offsetText(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const size = Math.abs(minutes);
  return `${sign}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}

function computerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'this computer';
}

/** `offset` in minutes east of UTC; `null` reads the computer’s own zone. */
function buildClock(offset: number | null): Clock {
  const fromBackup = offset !== null;
  const shift = (offset ?? 0) * 60_000;
  const timeZone = fromBackup ? 'UTC' : undefined;
  const at = (ms: number) => new Date(ms + shift);
  const year = (ms: number) => (fromBackup ? at(ms).getUTCFullYear() : at(ms).getFullYear());

  return {
    day(ms) {
      const date = at(ms);
      if (fromBackup) return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    },
    longDate(ms) {
      return at(ms).toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone,
      });
    },
    shortDate(ms, now = Date.now()) {
      const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone };
      if (year(ms) !== year(now)) options.year = 'numeric';
      return at(ms).toLocaleDateString('en-US', options);
    },
    timeOfDay(ms) {
      return at(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
    },
    zone: offset === null ? computerZone() : `UTC${offsetText(offset)}`,
    fromBackup,
  };
}

/** The computer’s zone when it had the backup’s offset when the backup was made, else the backup’s offset. */
export function clockFor(backupCreatedAt: string | null): Clock {
  const made = backupCreatedAt ? Date.parse(backupCreatedAt) : Number.NaN;
  const match = backupCreatedAt?.match(OFFSET_AT_END);
  if (!match || Number.isNaN(made)) return buildClock(null);
  const offset = offsetMinutes(match[1]!);
  if (-new Date(made).getTimezoneOffset() === offset) return buildClock(null);
  return buildClock(offset);
}

export function zoneSentence(clock: Clock): string {
  if (clock.fromBackup) return `Days and times are shown in the time zone this backup was made in (${clock.zone}).`;
  return `Days and times are shown in this computer’s time zone (${clock.zone}).`;
}
