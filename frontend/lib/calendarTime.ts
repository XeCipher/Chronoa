// frontend/lib/calendarTime.ts
import { addDays, format, startOfDay } from "date-fns";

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