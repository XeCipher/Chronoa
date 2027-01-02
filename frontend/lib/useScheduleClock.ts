// frontend/lib/useScheduleClock.ts
"use client";

import { useEffect, useState } from "react";
import { addDays, startOfDay } from "date-fns";
import { CalendarEvent } from "@/types/app.types";
import { getEventLocalDayRange } from "@/lib/calendarTime";

const MIN_TIMEOUT_MS = 50;
// Cap wait so system clock changes, DST shifts, or sleeping tabs always catch up quickly
const MAX_TIMEOUT_MS = 60_000;

export function getEventDisplayBounds(event: CalendarEvent): { startMs: number; endMs: number } {
  if (event.is_all_day) {
    const { startDay, endDay } = getEventLocalDayRange(event);
    return {
      startMs: startDay.getTime(),
      endMs: startOfDay(addDays(endDay, 1)).getTime(),
    };
  }
  return {
    startMs: new Date(event.start_time).getTime(),
    endMs: new Date(event.end_time).getTime(),
  };
}

function getNextBoundaryDelay(events: CalendarEvent[], nowMs: number): number {
  let nextBoundaryMs = startOfDay(addDays(new Date(nowMs), 1)).getTime();

  for (const event of events) {
    const { startMs, endMs } = getEventDisplayBounds(event);
    if (startMs > nowMs && startMs < nextBoundaryMs) {
      nextBoundaryMs = startMs;
    }
    if (endMs > nowMs && endMs < nextBoundaryMs) {
      nextBoundaryMs = endMs;
    }
  }

  // Add a tiny buffer so Date.now() is strictly past the event boundary when the timer fires
  const delay = nextBoundaryMs - nowMs + MIN_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(delay, MAX_TIMEOUT_MS));
}

export function useScheduleClock(events: CalendarEvent[]): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const delay = getNextBoundaryDelay(events, nowMs);
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delay);

    return () => clearTimeout(timer);
  }, [events, nowMs]);

  useEffect(() => {
    const syncNow = () => {
      if (document.visibilityState === "visible") {
        setNowMs(Date.now());
      }
    };

    window.addEventListener("focus", syncNow);
    window.addEventListener("online", syncNow);
    window.addEventListener("pageshow", syncNow);
    document.addEventListener("visibilitychange", syncNow);

    return () => {
      window.removeEventListener("focus", syncNow);
      window.removeEventListener("online", syncNow);
      window.removeEventListener("pageshow", syncNow);
      document.removeEventListener("visibilitychange", syncNow);
    };
  }, []);

  return nowMs;
}