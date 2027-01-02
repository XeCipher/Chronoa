// frontend/lib/calendarTime.ts
import { addDays, format, startOfDay } from "date-fns";

export type WeekStartDay = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAY_FULL_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const WEEKDAY_SHORT_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAY_NARROW_LABELS = ["S", "M", "T", "W", "T", "F", "S"] as const;

export function isValidWeekStartDay(value: unknown): value is WeekStartDay {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

export function getOrderedWeekdayLabels<T extends readonly string[]>(
  labels: T,
  weekStartsOn: WeekStartDay
): string[] {
  return Array.from({ length: 7 }, (_, i) => labels[(weekStartsOn + i) % 7]);
}

export function getMonthGridOffset(year: number, month: number, weekStartsOn: WeekStartDay): number {
  return (new Date(year, month, 1).getDay() - weekStartsOn + 7) % 7;
}

/**
 * Resolves the intended local [startDay, endDay] calendar dates for an all-day event.
 *
 * Chronoa persists all-day events as UTC timestamps representing local 00:00:00.000 to
 * 23:59:59.999 in the creator's timezone. When travelling across timezones (e.g. India
 * UTC+5:30 to Japan UTC+9:00), snapping the start timestamp to its nearest local midnight
 * keeps the event locked to its original calendar dates instead of spilling into an extra day.
 */
export function getAllDayDateRange(
  startIso: string,
  endIso: string
): { startDay: Date; endDay: Date } {
  const rawStart = new Date(startIso);
  const rawEnd = new Date(endIso);

  const durationMs = Math.max(0, rawEnd.getTime() - rawStart.getTime());
  const numDays = Math.max(1, Math.round(durationMs / 86400000));

  const startMidnight = startOfDay(rawStart);
  const msSinceMidnight = rawStart.getTime() - startMidnight.getTime();
  const startDay = msSinceMidnight > 12 * 60 * 60 * 1000 ? addDays(startMidnight, 1) : startMidnight;
  const endDay = addDays(startDay, numDays - 1);

  return { startDay, endDay };
}

export function getVisualEventEnd(start: Date, end: Date, isAllDay: boolean): Date {
  if (
    !isAllDay &&
    end > start &&
    end.getHours() === 0 &&
    end.getMinutes() === 0 &&
    end.getSeconds() === 0 &&
    end.getMilliseconds() === 0
  ) {
    return new Date(end.getTime() - 1);
  }
  return end;
}

export function getEventLocalDayRange(event: {
  start_time: string;
  end_time: string;
  is_all_day: boolean;
}): { startDay: Date; endDay: Date; startStr: string; endStr: string } {
  if (event.is_all_day) {
    const { startDay, endDay } = getAllDayDateRange(event.start_time, event.end_time);
    return {
      startDay,
      endDay,
      startStr: format(startDay, "yyyy-MM-dd"),
      endStr: format(endDay, "yyyy-MM-dd"),
    };
  }

  const start = new Date(event.start_time);
  const visualEnd = getVisualEventEnd(start, new Date(event.end_time), event.is_all_day);
  const startDay = startOfDay(start);
  const endDay = startOfDay(visualEnd);

  return {
    startDay,
    endDay,
    startStr: format(startDay, "yyyy-MM-dd"),
    endStr: format(endDay, "yyyy-MM-dd"),
  };
}