// frontend/components/calendar/TimeGridCalendar.tsx
"use client";

import React, { useMemo, useEffect, useState, useRef, useCallback } from "react";
import {
  eachDayOfInterval,
  format,
  isToday,
  isSameDay,
  startOfDay,
  endOfDay,
  addDays,
  addMinutes,
  differenceInCalendarDays,
} from "date-fns";
import { CalendarEvent } from "@/types/app.types";
import { getAllDayDateRange, getEventLocalDayRange, getVisualEventEnd } from "@/lib/calendarTime";
import { MapPin, Calendar as CalendarIcon } from "lucide-react";

export interface DraftPreviewEvent {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  is_all_day: boolean;
  color: string;
}

export interface TimeGridCalendarProps {
  currentDate: Date;
  events: CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
  onTimeRangeSelected?: (start: Date, end: Date) => void;
  onEventMove?: (event: CalendarEvent, newStart: Date, newEnd: Date, newIsAllDay?: boolean) => void;
  eventColors: Record<string, string>;
  targetScrollTime?: string | null;
  daysCount?: number;
  scrollToNowTrigger?: number;
  // Draft preview mode (used in EventModal when creating or editing events)
  draftEvent?: DraftPreviewEvent | null;
  onDraftChange?: (newStart: Date, newEnd: Date, newIsAllDay?: boolean) => void;
  onDraftGestureChange?: (draft: { start: Date; end: Date; isAllDay: boolean } | null) => void;
  readonlyExisting?: boolean;
  hideHeader?: boolean;
  compact?: boolean;
  scrollBehavior?: "auto" | "smooth";
  scrollTriggerKey?: number;
}

const HOUR_HEIGHT = 64; // Exact 16px per 15-minute slot for crisp snapping
const TOTAL_GRID_HEIGHT = HOUR_HEIGHT * 24;
const PX_PER_MINUTE = HOUR_HEIGHT / 60;
const SNAP_MINUTES = 15;
const MIN_DURATION_MINUTES = 15;
const MINUTES_IN_DAY = 1440;
const DRAG_THRESHOLD_PX = 5;
const TOUCH_LONG_PRESS_MS = 240;
// Keep the current-time line near the top so most of the viewport shows upcoming events
const NOW_VIEWPORT_RATIO = 0.16;

const HOURS = Array.from({ length: 24 }, (_, i) => i);

type CardPaletteEntry = {
  surface: string;
  text: string;
  accent: string;
  ring: string;
  dot: string;
};

// Solid-backed warm surfaces keep dashed grid lines from bleeding behind event titles
const CARD_PALETTE: Record<string, CardPaletteEntry> = {
  amber: {
    surface: "bg-[#f6ede5] dark:bg-[#2b221a] border-[#c2956e]/35 dark:border-[#c2956e]/35",
    text: "text-[#7c5638] dark:text-[#e8c29e]",
    accent: "border-l-[#c2956e] dark:border-l-[#d1a784]",
    ring: "ring-[#c2956e]/65 dark:ring-[#d1a784]/65",
    dot: "bg-[#c2956e] dark:bg-[#d1a784]",
  },
  blue: {
    surface: "bg-[#e8f1fc] dark:bg-[#19263b] border-blue-300/60 dark:border-blue-700/50",
    text: "text-blue-800 dark:text-blue-200",
    accent: "border-l-blue-500 dark:border-l-blue-400",
    ring: "ring-blue-500/60 dark:ring-blue-400/60",
    dot: "bg-blue-500 dark:bg-blue-400",
  },
  purple: {
    surface: "bg-[#f2eafc] dark:bg-[#271b38] border-purple-300/60 dark:border-purple-700/50",
    text: "text-purple-800 dark:text-purple-200",
    accent: "border-l-purple-500 dark:border-l-purple-400",
    ring: "ring-purple-500/60 dark:ring-purple-400/60",
    dot: "bg-purple-500 dark:bg-purple-400",
  },
  rose: {
    surface: "bg-[#fdecef] dark:bg-[#351a20] border-rose-300/60 dark:border-rose-700/50",
    text: "text-rose-800 dark:text-rose-200",
    accent: "border-l-rose-500 dark:border-l-rose-400",
    ring: "ring-rose-500/60 dark:ring-rose-400/60",
    dot: "bg-rose-500 dark:bg-rose-400",
  },
  emerald: {
    surface: "bg-[#e6f7f0] dark:bg-[#142c24] border-emerald-300/60 dark:border-emerald-700/50",
    text: "text-emerald-800 dark:text-emerald-200",
    accent: "border-l-emerald-500 dark:border-l-emerald-400",
    ring: "ring-emerald-500/60 dark:ring-emerald-400/60",
    dot: "bg-emerald-500 dark:bg-emerald-400",
  },
  sage: {
    surface: "bg-[#eaf2eb] dark:bg-[#1c2b20] border-[#7ca982]/40 dark:border-[#7ca982]/35",
    text: "text-[#426648] dark:text-[#a4d1aa]",
    accent: "border-l-[#7ca982] dark:border-l-[#8cbd92]",
    ring: "ring-[#7ca982]/65 dark:ring-[#8cbd92]/65",
    dot: "bg-[#7ca982] dark:bg-[#8cbd92]",
  },
};

export function formatCompactTime(date: Date, includeMeridiem = true): string {
  const h = date.getHours();
  const m = date.getMinutes();
  const hour12 = h % 12 || 12;
  const meridiem = h >= 12 ? "PM" : "AM";
  const timePart = m === 0 ? `${hour12}` : `${hour12}:${String(m).padStart(2, "0")}`;
  return includeMeridiem ? `${timePart} ${meridiem}` : timePart;
}

export function formatMinutesLabel(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % MINUTES_IN_DAY) + MINUTES_IN_DAY) % MINUTES_IN_DAY;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  const hour12 = h % 12 || 12;
  const meridiem = h >= 12 ? "PM" : "AM";
  return m === 0 ? `${hour12} ${meridiem}` : `${hour12}:${String(m).padStart(2, "0")} ${meridiem}`;
}

export function formatTimeRange(start: Date, end: Date): string {
  const visualEnd = getVisualEventEnd(start, end, false);
  const spansMultipleDays = !isSameDay(start, visualEnd);

  if (spansMultipleDays) {
    return `${format(start, "EEE")} ${formatCompactTime(start)} – ${format(visualEnd, "EEE")} ${formatCompactTime(end)}`;
  }

  const startMeridiem = start.getHours() >= 12 ? "PM" : "AM";
  const endMeridiem = end.getHours() >= 12 ? "PM" : "AM";
  if (startMeridiem === endMeridiem) {
    return `${formatCompactTime(start, false)} – ${formatCompactTime(end, true)}`;
  }
  return `${formatCompactTime(start, true)} – ${formatCompactTime(end, true)}`;
}

export function formatDurationLabel(durationMinutes: number): string {
  const mins = Math.max(0, Math.round(durationMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function getTimedOverlaps(
  candidateStart: Date,
  candidateEnd: Date,
  events: CalendarEvent[],
  excludeId?: string | null
): CalendarEvent[] {
  const cStart = candidateStart.getTime();
  const cEnd = Math.max(candidateEnd.getTime(), cStart + MIN_DURATION_MINUTES * 60000);

  return events
    .filter((ev) => {
      if (ev.is_all_day) return false;
      if (excludeId && ev.id === excludeId) return false;
      const eStart = new Date(ev.start_time).getTime();
      const eEnd = Math.max(new Date(ev.end_time).getTime(), eStart + MIN_DURATION_MINUTES * 60000);
      return cStart < eEnd && cEnd > eStart;
    })
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
}

const snapNearest = (minutes: number) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const snapFloor = (minutes: number) => Math.floor(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

const smoothScrollTo = (element: HTMLElement, targetPosition: number, duration: number) => {
  const startPosition = element.scrollTop;
  const distance = targetPosition - startPosition;
  if (Math.abs(distance) < 2) {
    element.scrollTop = targetPosition;
    return;
  }

  let startTime: number | null = null;
  const animation = (currentTime: number) => {
    if (startTime === null) startTime = currentTime;
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const ease = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;
    element.scrollTop = startPosition + distance * ease;
    if (elapsed < duration) {
      requestAnimationFrame(animation);
    }
  };

  requestAnimationFrame(animation);
};

type GestureMode = "move" | "move-allday" | "resize-top" | "resize-bottom" | "create";

type RenderableEvent = CalendarEvent & { _isDraft?: boolean };

interface ActiveGesture {
  mode: GestureMode;
  eventId: string | null;
  isDraft: boolean;
  sourceEvent: RenderableEvent | null;
  pointerType: string;
  startClientX: number;
  startClientY: number;
  currentClientX: number;
  currentClientY: number;
  hasMoved: boolean;
  startedAt: number;
  grabOffsetMinutes: number;
  durationMinutes: number;
  originalStart: Date;
  originalEnd: Date;
  anchorDay: Date;
  anchorMinutes: number;
  segmentIsStart: boolean;
  segmentIsEnd: boolean;
  targetDay: Date;
  targetDayIndex: number;
  previewStart: Date;
  previewEnd: Date;
  overAllDay: boolean;
}

interface PositionedEvent {
  event: RenderableEvent;
  topPx: number;
  heightPx: number;
  startMins: number;
  endMins: number;
  left: string;
  width: string;
  isStart: boolean;
  isEnd: boolean;
}

const getPalette = (color: string) => CARD_PALETTE[color] || CARD_PALETTE.amber;

const toMinutesInDay = (date: Date) => date.getHours() * 60 + date.getMinutes();

export default function TimeGridCalendar({
  currentDate,
  events,
  onEventClick,
  onTimeRangeSelected,
  onEventMove,
  eventColors,
  targetScrollTime = null,
  daysCount = 1,
  scrollToNowTrigger,
  draftEvent = null,
  onDraftChange,
  onDraftGestureChange,
  readonlyExisting = false,
  hideHeader = false,
  compact = false,
  scrollBehavior = "smooth",
  scrollTriggerKey,
}: TimeGridCalendarProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridBodyRef = useRef<HTMLDivElement>(null);
  const allDayRowRef = useRef<HTMLDivElement>(null);
  const hasInitialScrolledRef = useRef(false);
  const lastHandledNowTriggerRef = useRef<number>(scrollToNowTrigger ?? 0);
  const suppressClickUntilRef = useRef(0);

  const [now, setNow] = useState(() => new Date());
  const [activeGesture, setActiveGesture] = useState<ActiveGesture | null>(null);
  const [hoverSlot, setHoverSlot] = useState<{ dayIndex: number; minutes: number } | null>(null);

  const gestureRef = useRef<ActiveGesture | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const days = useMemo(() => {
    const start = startOfDay(currentDate);
    const end = addDays(start, daysCount - 1);
    return eachDayOfInterval({ start, end });
  }, [currentDate, daysCount]);

  // Latest-value refs so global pointer listeners never read stale closures
  const daysRef = useRef(days);
  daysRef.current = days;
  const draftEventRef = useRef(draftEvent);
  draftEventRef.current = draftEvent;
  const callbacksRef = useRef({
    onEventClick,
    onTimeRangeSelected,
    onEventMove,
    onDraftChange,
    onDraftGestureChange,
  });
  callbacksRef.current = {
    onEventClick,
    onTimeRangeSelected,
    onEventMove,
    onDraftChange,
    onDraftGestureChange,
  };

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  // Scroll to target time on mount or explicit trigger (wait until container is actually visible)
  const scrollToTime = useCallback(
    (date: Date, mode: "auto" | "smooth", durationMs = 450, viewportRatio = NOW_VIEWPORT_RATIO) => {
      const scroller = scrollRef.current;
      if (!scroller || scroller.clientHeight <= 0) return false;
      const mins = date.getHours() * 60 + date.getMinutes();
      const maxScroll = Math.max(0, TOTAL_GRID_HEIGHT - scroller.clientHeight);
      const target = clamp(mins * PX_PER_MINUTE - scroller.clientHeight * viewportRatio, 0, maxScroll);
      if (mode === "auto") {
        scroller.scrollTop = target;
      } else {
        smoothScrollTo(scroller, target, durationMs);
      }
      return true;
    },
    []
  );

  useEffect(() => {
    if (!scrollRef.current) return;
    if (scrollTriggerKey !== undefined) {
      if (targetScrollTime) {
        const mode = hasInitialScrolledRef.current ? scrollBehavior : "auto";
        if (scrollToTime(new Date(targetScrollTime), mode, 380, 0.5)) {
          hasInitialScrolledRef.current = true;
        }
      }
      return;
    }

    if (targetScrollTime) {
      const mode = hasInitialScrolledRef.current ? "smooth" : "auto";
      if (scrollToTime(new Date(targetScrollTime), mode, 900, 0.5)) {
        hasInitialScrolledRef.current = true;
      }
      return;
    }

    if (!hasInitialScrolledRef.current) {
      if (scrollToTime(new Date(), "auto", 450, NOW_VIEWPORT_RATIO)) {
        hasInitialScrolledRef.current = true;
      }
    }
  }, [targetScrollTime, scrollBehavior, scrollTriggerKey, scrollToTime]);

  useEffect(() => {
    if (scrollToNowTrigger && scrollToNowTrigger > 0 && scrollToNowTrigger !== lastHandledNowTriggerRef.current) {
      lastHandledNowTriggerRef.current = scrollToNowTrigger;
      scrollToTime(new Date(), "smooth", 450, NOW_VIEWPORT_RATIO);
    }
  }, [scrollToNowTrigger, scrollToTime]);

  const combinedEvents = useMemo<RenderableEvent[]>(() => {
    const list: RenderableEvent[] = [...events];
    if (draftEvent) {
      const safeStart = new Date(draftEvent.start_time);
      const rawEnd = new Date(draftEvent.end_time);
      const safeEnd =
        !draftEvent.is_all_day && rawEnd.getTime() <= safeStart.getTime()
          ? addMinutes(safeStart, MIN_DURATION_MINUTES)
          : rawEnd;

      list.push({
        id: draftEvent.id,
        user_id: "draft",
        title: draftEvent.title.trim() || "New Event",
        description: null,
        start_time: safeStart.toISOString(),
        end_time: safeEnd.toISOString(),
        is_all_day: draftEvent.is_all_day,
        color: draftEvent.color || "amber",
        created_at: safeStart.toISOString(),
        updated_at: safeStart.toISOString(),
        is_readonly: false,
        _isDraft: true,
      });
    }
    return list;
  }, [events, draftEvent]);

  const allDayEvents = useMemo(() => {
    const firstDayStr = format(days[0], "yyyy-MM-dd");
    const lastDayStr = format(days[days.length - 1], "yyyy-MM-dd");
    return combinedEvents
      .filter((e) => e.is_all_day)
      .filter((e) => {
        const { startStr, endStr } = getEventLocalDayRange(e);
        return startStr <= lastDayStr && endStr >= firstDayStr;
      })
      .sort((a, b) => Number(Boolean(b._isDraft)) - Number(Boolean(a._isDraft)));
  }, [combinedEvents, days]);

  const timeEvents = useMemo(() => {
    const rangeStart = startOfDay(days[0]);
    const rangeEnd = endOfDay(days[days.length - 1]);
    return combinedEvents
      .filter((e) => !e.is_all_day)
      .filter((e) => {
        const start = new Date(e.start_time);
        const visualEnd = getVisualEventEnd(start, new Date(e.end_time), false);
        return start <= rangeEnd && visualEnd >= rangeStart;
      });
  }, [combinedEvents, days]);

  const calculateOverlaps = useCallback(
    (day: Date): PositionedEvent[] => {
      const dayStr = format(day, "yyyy-MM-dd");
      const dayEvents = timeEvents
        .filter((e) => {
          const start = new Date(e.start_time);
          const visualEnd = getVisualEventEnd(start, new Date(e.end_time), false);
          return dayStr >= format(start, "yyyy-MM-dd") && dayStr <= format(visualEnd, "yyyy-MM-dd");
        })
        .sort((a, b) => {
          const diff = new Date(a.start_time).getTime() - new Date(b.start_time).getTime();
          if (diff !== 0) return diff;
          return Number(Boolean(a._isDraft)) - Number(Boolean(b._isDraft));
        });

      type ClusterItem = {
        ev: RenderableEvent;
        start: number;
        end: number;
        isStart: boolean;
        isEnd: boolean;
        col: number;
      };

      const clusters: { end: number; events: ClusterItem[] }[] = [];

      dayEvents.forEach((ev) => {
        const start = new Date(ev.start_time);
        const end = new Date(ev.end_time);
        const visualEnd = getVisualEventEnd(start, end, false);
        const isStart = isSameDay(start, day);
        const isEnd = isSameDay(visualEnd, day);

        const evStart = isStart ? toMinutesInDay(start) : 0;
        const rawEvEnd = isSameDay(end, day) ? toMinutesInDay(end) : MINUTES_IN_DAY;
        const evEnd = Math.min(MINUTES_IN_DAY, Math.max(rawEvEnd, evStart + MIN_DURATION_MINUTES));

        const item: ClusterItem = { ev, start: evStart, end: evEnd, isStart, isEnd, col: 0 };

        let added = false;
        for (const cluster of clusters) {
          if (evStart < cluster.end) {
            cluster.events.push(item);
            cluster.end = Math.max(cluster.end, evEnd);
            added = true;
            break;
          }
        }
        if (!added) {
          clusters.push({ end: evEnd, events: [item] });
        }
      });

      const positioned: PositionedEvent[] = [];

      clusters.forEach((cluster) => {
        const cols: ClusterItem[][] = [];
        cluster.events.forEach((item) => {
          let placed = false;
          for (let i = 0; i < cols.length; i++) {
            const last = cols[i][cols[i].length - 1];
            if (item.start >= last.end) {
              item.col = i;
              cols[i].push(item);
              placed = true;
              break;
            }
          }
          if (!placed) {
            item.col = cols.length;
            cols.push([item]);
          }
        });

        const numCols = cols.length;
        const pad = numCols === 1 ? 3 : 2;
        const pct = 100 / numCols;

        cluster.events.forEach((item) => {
          const heightPx = Math.max((item.end - item.start) * PX_PER_MINUTE, MIN_DURATION_MINUTES * PX_PER_MINUTE);
          positioned.push({
            event: item.ev,
            topPx: item.start * PX_PER_MINUTE,
            heightPx,
            startMins: item.start,
            endMins: item.end,
            left: `calc(${pct * item.col}% + ${pad}px)`,
            width: `calc(${pct}% - ${pad * 2}px)`,
            isStart: item.isStart,
            isEnd: item.isEnd,
          });
        });
      });

      return positioned;
    },
    [timeEvents]
  );

  const clientToGridPoint = useCallback((clientX: number, clientY: number) => {
    const bodyEl = gridBodyRef.current;
    if (!bodyEl) return null;
    const rect = bodyEl.getBoundingClientRect();
    const activeDays = daysRef.current;
    if (rect.width <= 0 || activeDays.length === 0) return null;

    const relX = clamp(clientX - rect.left, 0, rect.width - 1);
    const dayIndex = clamp(Math.floor((relX / rect.width) * activeDays.length), 0, activeDays.length - 1);
    const relY = clamp(clientY - rect.top, 0, TOTAL_GRID_HEIGHT);
    const rawMinutes = relY / PX_PER_MINUTE;

    return {
      dayIndex,
      day: activeDays[dayIndex],
      rawMinutes,
    };
  }, []);

  const isPointerOverAllDay = useCallback((clientY: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return false;
    const scrollRect = scroller.getBoundingClientRect();

    if (allDayRowRef.current) {
      const rowRect = allDayRowRef.current.getBoundingClientRect();
      return clientY >= rowRect.top - 16 && clientY <= rowRect.bottom + 4;
    }

    // Only activate the floating All-day target when clearly pulled up into the header area
    return clientY < scrollRect.top - 2 && clientY >= scrollRect.top - 64;
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const updateGesturePosition = useCallback(
    (clientX: number, clientY: number) => {
      const g = gestureRef.current;
      if (!g) return;

      g.currentClientX = clientX;
      g.currentClientY = clientY;

      let justStartedMoving = false;
      const dist = Math.hypot(clientX - g.startClientX, clientY - g.startClientY);
      if (!g.hasMoved) {
        if (g.pointerType === "touch" && (g.mode === "move" || g.mode === "move-allday")) {
          // Before long-press completes, moving cancels drag so native vertical scroll wins
          if (dist > 8) {
            if (longPressTimerRef.current) {
              clearTimeout(longPressTimerRef.current);
              longPressTimerRef.current = null;
            }
            cleanupListenersRef.current?.();
          }
          return;
        }
        if (dist < DRAG_THRESHOLD_PX) return;
        g.hasMoved = true;
        justStartedMoving = true;
        setHoverSlot(null);

        if (g.mode === "resize-top" || g.mode === "resize-bottom") {
          document.body.style.cursor = "ns-resize";
        } else if (g.mode === "move" || g.mode === "move-allday") {
          document.body.style.cursor = "grabbing";
        }
      }

      const pt = clientToGridPoint(clientX, clientY);
      if (!pt) return;

      const prevStartMs = g.previewStart.getTime();
      const prevEndMs = g.previewEnd.getTime();
      const prevAllDay = g.overAllDay;
      const prevDayIdx = g.targetDayIndex;

      if (g.mode === "move") {
        const allowAllDayDrop = Boolean(callbacksRef.current.onEventMove || callbacksRef.current.onDraftChange);
        const overAllDay = allowAllDayDrop && isPointerOverAllDay(clientY);
        g.overAllDay = overAllDay;
        g.targetDayIndex = pt.dayIndex;
        g.targetDay = pt.day;

        if (!overAllDay) {
          const duration = Math.max(MIN_DURATION_MINUTES, g.durationMinutes);
          const maxStart = duration <= MINUTES_IN_DAY ? MINUTES_IN_DAY - duration : MINUTES_IN_DAY - SNAP_MINUTES;
          const snappedStartMins = clamp(snapNearest(pt.rawMinutes - g.grabOffsetMinutes), 0, Math.max(0, maxStart));

          if (g.segmentIsStart) {
            const newStart = addMinutes(startOfDay(pt.day), snappedStartMins);
            g.previewStart = newStart;
            g.previewEnd = addMinutes(newStart, duration);
          } else {
            // Dragging a multi-day continuation slice shifts the whole event by the delta
            const newSliceStart = addMinutes(startOfDay(pt.day), snappedStartMins);
            const deltaMs = newSliceStart.getTime() - startOfDay(g.anchorDay).getTime();
            g.previewStart = new Date(g.originalStart.getTime() + deltaMs);
            g.previewEnd = new Date(g.originalEnd.getTime() + deltaMs);
          }
        }
      } else if (g.mode === "move-allday") {
        const scroller = scrollRef.current;
        const pulledIntoGrid = scroller ? clientY > scroller.getBoundingClientRect().top + 12 : false;
        g.targetDayIndex = pt.dayIndex;
        g.targetDay = pt.day;
        g.overAllDay = !pulledIntoGrid;

        if (pulledIntoGrid) {
          const snappedStartMins = clamp(snapFloor(pt.rawMinutes), 0, MINUTES_IN_DAY - 60);
          const newStart = addMinutes(startOfDay(pt.day), snappedStartMins);
          g.previewStart = newStart;
          g.previewEnd = addMinutes(newStart, 60);
        } else {
          const { startDay, endDay } = getAllDayDateRange(
            g.originalStart.toISOString(),
            g.originalEnd.toISOString()
          );
          const dayDiff = differenceInCalendarDays(startOfDay(pt.day), startOfDay(g.anchorDay));
          g.previewStart = startOfDay(addDays(startDay, dayDiff));
          g.previewEnd = endOfDay(addDays(endDay, dayDiff));
        }
      } else if (g.mode === "resize-bottom") {
        const visualOrigStart = g.originalStart;
        const isMultiDay = !isSameDay(visualOrigStart, getVisualEventEnd(visualOrigStart, g.originalEnd, false));
        const snappedEndMins = clamp(snapNearest(pt.rawMinutes), SNAP_MINUTES, MINUTES_IN_DAY);

        if (!isMultiDay) {
          const startMins = toMinutesInDay(g.originalStart);
          const clampedEndMins = Math.max(startMins + MIN_DURATION_MINUTES, snappedEndMins);
          g.previewStart = g.originalStart;
          g.previewEnd = addMinutes(startOfDay(g.originalStart), clampedEndMins);
        } else {
          const newEnd = addMinutes(startOfDay(g.anchorDay), snappedEndMins);
          const minEnd = addMinutes(g.originalStart, MIN_DURATION_MINUTES);
          g.previewStart = g.originalStart;
          g.previewEnd = newEnd > minEnd ? newEnd : minEnd;
        }
      } else if (g.mode === "resize-top") {
        const isMultiDay = !isSameDay(g.originalStart, getVisualEventEnd(g.originalStart, g.originalEnd, false));
        const snappedStartMins = clamp(snapNearest(pt.rawMinutes), 0, MINUTES_IN_DAY - MIN_DURATION_MINUTES);

        if (!isMultiDay) {
          const endMins =
            g.originalEnd.getHours() === 0 && g.originalEnd.getMinutes() === 0 && g.originalEnd > g.originalStart
              ? MINUTES_IN_DAY
              : toMinutesInDay(g.originalEnd);
          const clampedStartMins = Math.min(endMins - MIN_DURATION_MINUTES, snappedStartMins);
          g.previewStart = addMinutes(startOfDay(g.originalStart), Math.max(0, clampedStartMins));
          g.previewEnd = g.originalEnd;
        } else {
          const newStart = addMinutes(startOfDay(g.anchorDay), snappedStartMins);
          const maxStart = addMinutes(g.originalEnd, -MIN_DURATION_MINUTES);
          g.previewStart = newStart < maxStart ? newStart : maxStart;
          g.previewEnd = g.originalEnd;
        }
      } else if (g.mode === "create") {
        const snappedMins = clamp(snapNearest(pt.rawMinutes), 0, MINUTES_IN_DAY);
        const dayStart = startOfDay(g.anchorDay);

        if (snappedMins >= g.anchorMinutes) {
          const endMins = Math.min(MINUTES_IN_DAY, Math.max(g.anchorMinutes + MIN_DURATION_MINUTES, snappedMins));
          g.previewStart = addMinutes(dayStart, g.anchorMinutes);
          g.previewEnd = addMinutes(dayStart, endMins);
        } else {
          const startMins = Math.max(0, snappedMins);
          const endMins = Math.max(startMins + MIN_DURATION_MINUTES, g.anchorMinutes);
          g.previewStart = addMinutes(dayStart, startMins);
          g.previewEnd = addMinutes(dayStart, Math.min(MINUTES_IN_DAY, endMins));
        }
      }

      const changed =
        prevStartMs !== g.previewStart.getTime() ||
        prevEndMs !== g.previewEnd.getTime() ||
        prevAllDay !== g.overAllDay ||
        prevDayIdx !== g.targetDayIndex;

      if (justStartedMoving || changed) {
        setActiveGesture({ ...g });
        if (g.isDraft && callbacksRef.current.onDraftGestureChange) {
          callbacksRef.current.onDraftGestureChange({
            start: g.previewStart,
            end: g.previewEnd,
            isAllDay: g.overAllDay,
          });
        }
      }
    },
    [clientToGridPoint, isPointerOverAllDay]
  );

  const updateGesturePositionRef = useRef(updateGesturePosition);
  updateGesturePositionRef.current = updateGesturePosition;

  const startAutoScrollLoop = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;
    const step = () => {
      const g = gestureRef.current;
      const scroller = scrollRef.current;
      if (!g || !g.hasMoved || !scroller) {
        autoScrollRafRef.current = null;
        return;
      }

      if (!g.overAllDay) {
        const rect = scroller.getBoundingClientRect();
        const edgeZone = 54;
        const maxSpeed = 14;
        let delta = 0;

        if (g.currentClientY < rect.top + edgeZone && g.currentClientY >= rect.top - 40) {
          const ratio = clamp((rect.top + edgeZone - g.currentClientY) / edgeZone, 0, 1);
          delta = -Math.ceil(ratio * maxSpeed);
        } else if (g.currentClientY > rect.bottom - edgeZone && g.currentClientY <= rect.bottom + 40) {
          const ratio = clamp((g.currentClientY - (rect.bottom - edgeZone)) / edgeZone, 0, 1);
          delta = Math.ceil(ratio * maxSpeed);
        }

        if (delta !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop = before + delta;
          if (scroller.scrollTop !== before) {
            updateGesturePositionRef.current(g.currentClientX, g.currentClientY);
          }
        }
      }

      autoScrollRafRef.current = requestAnimationFrame(step);
    };

    autoScrollRafRef.current = requestAnimationFrame(step);
  }, []);

  const cleanupActiveGesture = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    stopAutoScroll();
    document.body.style.cursor = "";
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    gestureRef.current = null;
    setActiveGesture(null);
    callbacksRef.current.onDraftGestureChange?.(null);
  }, [stopAutoScroll]);

  const finishGesture = useCallback(
    (commit: boolean) => {
      const g = gestureRef.current;
      if (!g) return;

      const snapshot = { ...g };
      const cbs = callbacksRef.current;
      cleanupActiveGesture();

      if (!commit) return;

      if (snapshot.hasMoved) {
        suppressClickUntilRef.current = Date.now() + 300;
      }

      if (snapshot.mode === "move" || snapshot.mode === "move-allday") {
        if (!snapshot.hasMoved) {
          if (!snapshot.isDraft && snapshot.sourceEvent && !snapshot.sourceEvent._isDraft) {
            cbs.onEventClick(snapshot.sourceEvent);
          }
          return;
        }

        if (snapshot.overAllDay) {
          const dayStart = startOfDay(snapshot.targetDay);
          const dayEnd = endOfDay(snapshot.targetDay);

          if (snapshot.isDraft) {
            cbs.onDraftChange?.(dayStart, dayEnd, true);
          } else if (snapshot.sourceEvent && cbs.onEventMove) {
            if (snapshot.mode === "move-allday") {
              const dayDiff = differenceInCalendarDays(startOfDay(snapshot.targetDay), startOfDay(snapshot.anchorDay));
              if (dayDiff !== 0) {
                cbs.onEventMove(snapshot.sourceEvent, snapshot.previewStart, snapshot.previewEnd, true);
              }
            } else {
              cbs.onEventMove(snapshot.sourceEvent, dayStart, dayEnd, true);
            }
          }
          return;
        }

        const timeChanged =
          snapshot.previewStart.getTime() !== snapshot.originalStart.getTime() ||
          snapshot.previewEnd.getTime() !== snapshot.originalEnd.getTime() ||
          snapshot.mode === "move-allday";

        if (!timeChanged) return;

        if (snapshot.isDraft) {
          cbs.onDraftChange?.(snapshot.previewStart, snapshot.previewEnd, false);
        } else if (snapshot.sourceEvent && cbs.onEventMove) {
          cbs.onEventMove(snapshot.sourceEvent, snapshot.previewStart, snapshot.previewEnd, false);
        }
        return;
      }

      if (snapshot.mode === "resize-top" || snapshot.mode === "resize-bottom") {
        if (!snapshot.hasMoved) return;
        const changed =
          snapshot.previewStart.getTime() !== snapshot.originalStart.getTime() ||
          snapshot.previewEnd.getTime() !== snapshot.originalEnd.getTime();
        if (!changed) return;

        if (snapshot.isDraft) {
          cbs.onDraftChange?.(snapshot.previewStart, snapshot.previewEnd, false);
        } else if (snapshot.sourceEvent && cbs.onEventMove) {
          cbs.onEventMove(snapshot.sourceEvent, snapshot.previewStart, snapshot.previewEnd, false);
        }
        return;
      }

      if (snapshot.mode === "create") {
        const isTap = !snapshot.hasMoved;
        if (isTap && snapshot.pointerType === "touch" && Date.now() - snapshot.startedAt > 350) {
          return;
        }

        const activeDraft = draftEventRef.current;

        if (isTap) {
          const dayStart = startOfDay(snapshot.anchorDay);
          if (activeDraft && cbs.onDraftChange) {
            const currentDuration = activeDraft.is_all_day
              ? 60
              : Math.max(
                  MIN_DURATION_MINUTES,
                  Math.round((new Date(activeDraft.end_time).getTime() - new Date(activeDraft.start_time).getTime()) / 60000)
                );
            const safeDuration = Math.min(currentDuration, MINUTES_IN_DAY);
            const clampedStartMins = clamp(snapshot.anchorMinutes, 0, Math.max(0, MINUTES_IN_DAY - safeDuration));
            const newStart = addMinutes(dayStart, clampedStartMins);
            const newEnd = addMinutes(newStart, safeDuration);
            cbs.onDraftChange(newStart, newEnd, false);
          } else if (cbs.onTimeRangeSelected) {
            const start = addMinutes(dayStart, snapshot.anchorMinutes);
            const endMins = Math.min(MINUTES_IN_DAY, snapshot.anchorMinutes + 60);
            const end = addMinutes(dayStart, Math.max(snapshot.anchorMinutes + MIN_DURATION_MINUTES, endMins));
            cbs.onTimeRangeSelected(start, end);
          }
          return;
        }

        if (activeDraft && cbs.onDraftChange) {
          cbs.onDraftChange(snapshot.previewStart, snapshot.previewEnd, false);
        } else if (cbs.onTimeRangeSelected) {
          cbs.onTimeRangeSelected(snapshot.previewStart, snapshot.previewEnd);
        }
      }
    },
    [cleanupActiveGesture]
  );

  const finishGestureRef = useRef(finishGesture);
  finishGestureRef.current = finishGesture;

  const beginGesture = useCallback(
    (initial: ActiveGesture) => {
      cleanupActiveGesture();
      gestureRef.current = initial;

      const handlePointerMove = (e: PointerEvent) => {
        if (!gestureRef.current) return;
        if (gestureRef.current.pointerType === "touch" && !gestureRef.current.hasMoved) {
          const dist = Math.hypot(e.clientX - gestureRef.current.startClientX, e.clientY - gestureRef.current.startClientY);
          if (dist > 8) {
            cleanupActiveGesture();
          }
          return;
        }
        updateGesturePositionRef.current(e.clientX, e.clientY);
        if (gestureRef.current?.hasMoved) {
          startAutoScrollLoop();
        }
      };

      const handlePointerUp = () => {
        finishGestureRef.current(true);
      };

      const handlePointerCancel = () => {
        finishGestureRef.current(false);
      };

      const handleTouchMove = (e: TouchEvent) => {
        if (gestureRef.current?.hasMoved && e.cancelable) {
          e.preventDefault();
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && gestureRef.current) {
          e.preventDefault();
          e.stopPropagation();
          finishGestureRef.current(false);
        }
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("touchmove", handleTouchMove, { passive: false });
      window.addEventListener("keydown", handleKeyDown, true);

      cleanupListenersRef.current = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("touchmove", handleTouchMove);
        window.removeEventListener("keydown", handleKeyDown, true);
      };

      if (initial.pointerType === "touch" && (initial.mode === "move" || initial.mode === "move-allday")) {
        longPressTimerRef.current = setTimeout(() => {
          const g = gestureRef.current;
          if (!g) return;
          g.hasMoved = true;
          try {
            navigator.vibrate?.(12);
          } catch {}
          setActiveGesture({ ...g });
          startAutoScrollLoop();
        }, TOUCH_LONG_PRESS_MS);
      }
    },
    [cleanupActiveGesture, startAutoScrollLoop]
  );

  useEffect(() => {
    return () => {
      cleanupActiveGesture();
    };
  }, [cleanupActiveGesture]);

  const canEditEvent = useCallback(
    (ev: RenderableEvent) => {
      if (ev._isDraft) return Boolean(onDraftChange);
      if (readonlyExisting || ev.is_readonly) return false;
      return Boolean(onEventMove);
    },
    [onDraftChange, readonlyExisting, onEventMove]
  );

  const handleEventPointerDown = (
    e: React.PointerEvent,
    pos: PositionedEvent,
    day: Date,
    dayIndex: number,
    mode: "move" | "resize-top" | "resize-bottom"
  ) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();

    const editable = canEditEvent(pos.event);
    if (mode !== "move" && !editable) return;

    if (!editable) {
      if (!pos.event._isDraft) {
        onEventClick(pos.event);
      }
      return;
    }

    const pt = clientToGridPoint(e.clientX, e.clientY);
    const origStart = new Date(pos.event.start_time);
    const origEnd = new Date(pos.event.end_time);
    const durationMinutes = Math.max(
      MIN_DURATION_MINUTES,
      Math.round((origEnd.getTime() - origStart.getTime()) / 60000)
    );
    const grabOffsetMinutes = pt ? pt.rawMinutes - pos.startMins : 0;

    beginGesture({
      mode,
      eventId: pos.event.id,
      isDraft: Boolean(pos.event._isDraft),
      sourceEvent: pos.event,
      pointerType: e.pointerType,
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentClientX: e.clientX,
      currentClientY: e.clientY,
      hasMoved: false,
      startedAt: Date.now(),
      grabOffsetMinutes: mode === "move" ? grabOffsetMinutes : 0,
      durationMinutes,
      originalStart: origStart,
      originalEnd: origEnd,
      anchorDay: day,
      anchorMinutes: pos.startMins,
      segmentIsStart: pos.isStart,
      segmentIsEnd: pos.isEnd,
      targetDay: day,
      targetDayIndex: dayIndex,
      previewStart: origStart,
      previewEnd: origEnd,
      overAllDay: false,
    });
  };

  const handleAllDayPointerDown = (e: React.PointerEvent, ev: RenderableEvent, day: Date, dayIndex: number) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();

    if (!canEditEvent(ev)) {
      if (!ev._isDraft) onEventClick(ev);
      return;
    }

    const origStart = new Date(ev.start_time);
    const origEnd = new Date(ev.end_time);

    beginGesture({
      mode: "move-allday",
      eventId: ev.id,
      isDraft: Boolean(ev._isDraft),
      sourceEvent: ev,
      pointerType: e.pointerType,
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentClientX: e.clientX,
      currentClientY: e.clientY,
      hasMoved: false,
      startedAt: Date.now(),
      grabOffsetMinutes: 0,
      durationMinutes: 60,
      originalStart: origStart,
      originalEnd: origEnd,
      anchorDay: day,
      anchorMinutes: 0,
      segmentIsStart: true,
      segmentIsEnd: true,
      targetDay: day,
      targetDayIndex: dayIndex,
      previewStart: origStart,
      previewEnd: origEnd,
      overAllDay: true,
    });
  };

  const handleGridPointerDown = (e: React.PointerEvent, day: Date, dayIndex: number) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-calendar-event], [data-resize-handle]")) return;
    if (!onTimeRangeSelected && !onDraftChange) return;

    const pt = clientToGridPoint(e.clientX, e.clientY);
    if (!pt) return;

    const startMins = clamp(snapFloor(pt.rawMinutes), 0, MINUTES_IN_DAY - MIN_DURATION_MINUTES);
    const startDate = addMinutes(startOfDay(day), startMins);
    const endDate = addMinutes(startOfDay(day), Math.min(MINUTES_IN_DAY, startMins + 60));

    beginGesture({
      mode: "create",
      eventId: null,
      isDraft: Boolean(draftEvent),
      sourceEvent: null,
      pointerType: e.pointerType,
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentClientX: e.clientX,
      currentClientY: e.clientY,
      hasMoved: false,
      startedAt: Date.now(),
      grabOffsetMinutes: 0,
      durationMinutes: 60,
      originalStart: startDate,
      originalEnd: endDate,
      anchorDay: day,
      anchorMinutes: startMins,
      segmentIsStart: true,
      segmentIsEnd: true,
      targetDay: day,
      targetDayIndex: dayIndex,
      previewStart: startDate,
      previewEnd: endDate,
      overAllDay: false,
    });
  };

  const handleGridPointerMove = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || gestureRef.current) return;
    if ((e.target as HTMLElement).closest("[data-calendar-event], [data-resize-handle]")) {
      if (hoverSlot !== null) setHoverSlot(null);
      return;
    }
    if (!onTimeRangeSelected && !onDraftChange) return;

    const pt = clientToGridPoint(e.clientX, e.clientY);
    if (!pt) return;
    const mins = clamp(snapFloor(pt.rawMinutes), 0, MINUTES_IN_DAY - SNAP_MINUTES);
    if (!hoverSlot || hoverSlot.dayIndex !== pt.dayIndex || hoverSlot.minutes !== mins) {
      setHoverSlot({ dayIndex: pt.dayIndex, minutes: mins });
    }
  };

  // Live conflicts for floating preview ghost
  const activeGhostConflicts = useMemo(() => {
    if (!activeGesture || !activeGesture.hasMoved || activeGesture.overAllDay) return [];
    return getTimedOverlaps(activeGesture.previewStart, activeGesture.previewEnd, events, activeGesture.eventId);
  }, [activeGesture, events]);

  // Gutter time pills highlighting the exact snapped minute(s)
  const gutterIndicators = useMemo(() => {
    const badges: { mins: number; label: string; tone: "active" | "hover" | "muted" }[] = [];

    if (activeGesture && activeGesture.hasMoved && !activeGesture.overAllDay) {
      const startMins = toMinutesInDay(activeGesture.previewStart);
      const visualEnd = getVisualEventEnd(activeGesture.previewStart, activeGesture.previewEnd, false);
      const endMins =
        activeGesture.previewEnd.getHours() === 0 &&
        activeGesture.previewEnd.getMinutes() === 0 &&
        activeGesture.previewEnd > activeGesture.previewStart
          ? MINUTES_IN_DAY
          : toMinutesInDay(visualEnd) === 1439 && activeGesture.previewEnd.getSeconds() === 0
          ? MINUTES_IN_DAY
          : toMinutesInDay(activeGesture.previewEnd);

      if (activeGesture.mode === "resize-bottom") {
        badges.push({ mins: endMins, label: formatMinutesLabel(endMins), tone: "active" });
      } else if (activeGesture.mode === "resize-top" || activeGesture.mode === "move" || activeGesture.mode === "move-allday") {
        badges.push({ mins: startMins, label: formatMinutesLabel(startMins), tone: "active" });
      } else if (activeGesture.mode === "create") {
        badges.push({ mins: startMins, label: formatMinutesLabel(startMins), tone: "active" });
        if (Math.abs(endMins - startMins) >= 30) {
          badges.push({ mins: endMins, label: formatMinutesLabel(endMins), tone: "muted" });
        }
      }
      return badges;
    }

    if (hoverSlot) {
      badges.push({ mins: hoverSlot.minutes, label: formatMinutesLabel(hoverSlot.minutes), tone: "hover" });
    }

    return badges;
  }, [activeGesture, hoverSlot]);

  const currentMins = toMinutesInDay(now);
  const showAllDayRow = allDayEvents.length > 0;
  const showFloatingAllDayDrop =
    !showAllDayRow &&
    Boolean(activeGesture?.hasMoved) &&
    (activeGesture?.mode === "move" || activeGesture?.mode === "move-allday");

  const renderGhostInColumn = (day: Date, dayIndex: number) => {
    if (!activeGesture || !activeGesture.hasMoved || activeGesture.overAllDay) return null;

    const visualEnd = getVisualEventEnd(activeGesture.previewStart, activeGesture.previewEnd, false);
    const dayStr = format(day, "yyyy-MM-dd");
    const sStr = format(activeGesture.previewStart, "yyyy-MM-dd");
    const eStr = format(visualEnd, "yyyy-MM-dd");
    if (dayStr < sStr || dayStr > eStr) return null;

    const isStart = isSameDay(activeGesture.previewStart, day);
    const startMins = isStart ? toMinutesInDay(activeGesture.previewStart) : 0;
    const rawEndMins = isSameDay(activeGesture.previewEnd, day) ? toMinutesInDay(activeGesture.previewEnd) : MINUTES_IN_DAY;
    const endMins = Math.min(MINUTES_IN_DAY, Math.max(rawEndMins, startMins + MIN_DURATION_MINUTES));
    const totalDurationMins = Math.max(
      MIN_DURATION_MINUTES,
      Math.round((activeGesture.previewEnd.getTime() - activeGesture.previewStart.getTime()) / 60000)
    );

    const topPx = startMins * PX_PER_MINUTE;
    const heightPx = Math.max((endMins - startMins) * PX_PER_MINUTE, MIN_DURATION_MINUTES * PX_PER_MINUTE);

    const isCreate = activeGesture.mode === "create";
    const colorKey = isCreate
      ? draftEvent?.color || "amber"
      : activeGesture.sourceEvent?.color || "amber";
    const palette = getPalette(colorKey);
    const titleText = isCreate
      ? draftEvent?.title.trim() || "New Event"
      : activeGesture.sourceEvent?.title || "Event";

    const timeRangeText = formatTimeRange(activeGesture.previewStart, activeGesture.previewEnd);
    const durationText = formatDurationLabel(totalDurationMins);
    const flipTooltipBelow = topPx < 30;
    const alignRight = dayIndex === days.length - 1 && days.length > 2;
    const showConflictTag = activeGesture.isDraft && activeGhostConflicts.length > 0;

    return (
      <div
        className={`absolute rounded-lg border border-l-[3px] shadow-xl ring-2 pointer-events-none z-40 transition-none ${palette.surface} ${palette.accent} ${palette.ring}`}
        style={{
          top: `${topPx}px`,
          height: `${heightPx}px`,
          left: "3px",
          width: "calc(100% - 6px)",
        }}
      >
        {/* Crisp floating time & duration chip so drop time is always unambiguous */}
        {isStart && (
          <div
            className={`absolute z-50 px-2 py-0.5 rounded-md bg-[#3d3b33] dark:bg-[#f0f0f0] text-white dark:text-[#141414] text-[10px] font-bold tracking-tight whitespace-nowrap shadow-lg flex items-center gap-1.5 ${
              flipTooltipBelow ? "top-full mt-1.5" : "bottom-full mb-1.5"
            } ${alignRight ? "right-0" : "left-0"}`}
          >
            <span>{timeRangeText}</span>
            <span className="opacity-50">·</span>
            <span className="opacity-85">{durationText}</span>
            {showConflictTag && (
              <>
                <span className="opacity-50">·</span>
                <span className="text-amber-300 dark:text-amber-600">
                  Overlaps {activeGhostConflicts.length}
                </span>
              </>
            )}
          </div>
        )}

        <div
          className={`h-full w-full flex flex-col overflow-hidden px-2 ${
            heightPx < 28 ? "justify-center py-0" : "py-1"
          } ${palette.text}`}
        >
          {heightPx < 28 ? (
            <div className="text-[10px] font-semibold leading-none truncate">
              <span>{titleText}</span>
              <span className="opacity-75 font-medium">, {formatCompactTime(activeGesture.previewStart)}</span>
            </div>
          ) : (
            <>
              <div className="text-[11px] font-semibold leading-tight truncate">{titleText}</div>
              <div className="text-[10px] opacity-85 font-medium leading-tight truncate mt-0.5">
                {timeRangeText}
              </div>
            </>
          )}
        </div>
      </div>
    );
  };

  const containerClasses = compact
    ? "flex flex-col h-full w-full bg-white dark:bg-[#1a1a1a] overflow-hidden flex-1 min-h-0 select-none relative"
    : "flex flex-col h-full bg-white dark:bg-[#1a1a1a] rounded-[2rem] border border-[#e0ddd5] dark:border-[#333] shadow-sm overflow-hidden flex-1 min-h-0 select-none relative";

  return (
    <div className={containerClasses}>
      {/* Day column header */}
      {!hideHeader && (
        <div className="flex border-b border-[#e0ddd5] dark:border-[#333] bg-[#f7f5f0]/50 dark:bg-[#222]/50 shrink-0">
          <div className="w-12 md:w-16 border-r border-[#e0ddd5] dark:border-[#333] shrink-0" />
          <div
            className="flex-1 grid divide-x divide-[#e0ddd5] dark:divide-[#333]"
            style={{ gridTemplateColumns: `repeat(${daysCount}, minmax(0, 1fr))` }}
          >
            {days.map((day, i) => {
              const isTodayDate = isToday(day);
              const isHighlighted =
                Boolean(activeGesture?.hasMoved) &&
                activeGesture?.targetDayIndex === i &&
                (activeGesture.mode === "move" || activeGesture.mode === "move-allday");
              return (
                <div
                  key={i}
                  className={`flex flex-col items-center justify-center py-2 md:py-3 gap-1 transition-colors ${
                    isHighlighted ? "bg-[#c2956e]/10 dark:bg-[#b0855f]/15" : ""
                  }`}
                >
                  <span
                    className={`text-[9px] md:text-[10px] font-bold uppercase tracking-widest ${
                      isTodayDate || isHighlighted ? "text-[#c2956e] dark:text-[#d1a784]" : "text-[#b0ad9a] dark:text-[#7a7a7a]"
                    }`}
                  >
                    {format(day, "EEE")}
                  </span>
                  <span
                    className={`w-7 h-7 flex items-center justify-center rounded-full text-sm md:text-base font-medium ${
                      isTodayDate ? "bg-[#c2956e] text-white shadow-md" : "text-[#3d3b33] dark:text-[#e0e0e0]"
                    }`}
                  >
                    {format(day, "d")}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Existing all-day events strip */}
      {showAllDayRow && (
        <div
          ref={allDayRowRef}
          className={`flex border-b border-[#e0ddd5] dark:border-[#333] shrink-0 min-h-[34px] transition-colors ${
            activeGesture?.hasMoved && activeGesture.overAllDay
              ? "bg-[#c2956e]/10 dark:bg-[#b0855f]/15"
              : "bg-white dark:bg-[#1e1e1e]"
          }`}
        >
          <div className="w-12 md:w-16 border-r border-[#e0ddd5] dark:border-[#333] shrink-0 flex items-center justify-center">
            <span className="text-[8px] md:text-[9px] font-bold uppercase tracking-widest text-[#b0ad9a]">
              All-day
            </span>
          </div>
          <div
            className="flex-1 grid divide-x divide-[#e0ddd5] dark:divide-[#333]"
            style={{ gridTemplateColumns: `repeat(${daysCount}, minmax(0, 1fr))` }}
          >
            {days.map((day, colIdx) => {
              const dStr = format(day, "yyyy-MM-dd");
              const dayAllDayEvents = allDayEvents.filter((e) => {
                const { startStr, endStr } = getEventLocalDayRange(e);
                return dStr >= startStr && dStr <= endStr;
              });
              const isDropTarget =
                Boolean(activeGesture?.hasMoved) &&
                activeGesture?.overAllDay &&
                activeGesture?.targetDayIndex === colIdx;

              return (
                <div
                  key={colIdx}
                  className={`p-1 flex flex-col gap-1 min-h-[32px] transition-colors ${
                    isDropTarget ? "bg-[#c2956e]/15 dark:bg-[#b0855f]/20 ring-1 ring-inset ring-[#c2956e]/50" : ""
                  }`}
                >
                  {dayAllDayEvents.map((e) => {
                    const palette = getPalette(e.color);
                    const editable = canEditEvent(e);
                    const isBeingMoved = activeGesture?.hasMoved && activeGesture.eventId === e.id;
                    const fallbackColor = eventColors[e.color] || `${palette.surface} ${palette.text}`;

                    return (
                      <div
                        key={e.id}
                        data-calendar-event="true"
                        onPointerDown={(ev) => handleAllDayPointerDown(ev, e, day, colIdx)}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (Date.now() < suppressClickUntilRef.current) return;
                        }}
                        title={e.title}
                        className={`px-2 py-1 text-[10px] leading-tight font-semibold rounded-md truncate border border-l-[3px] transition-opacity ${
                          CARD_PALETTE[e.color]
                            ? `${palette.surface} ${palette.text} ${palette.accent}`
                            : fallbackColor
                        } ${e._isDraft ? `ring-2 ring-offset-1 ring-offset-white dark:ring-offset-[#1e1e1e] ${palette.ring} shadow-sm` : ""} ${
                          editable ? "cursor-grab active:cursor-grabbing" : "cursor-default"
                        } ${isBeingMoved ? "opacity-35" : e._isDraft || !readonlyExisting ? "opacity-100" : "opacity-80"}`}
                      >
                        <span className="truncate">{e.title}</span>
                      </div>
                    );
                  })}

                  {isDropTarget && activeGesture?.sourceEvent && activeGesture.mode === "move" && (
                    <div className="px-2 py-1 rounded-md text-[10px] font-bold bg-[#c2956e] text-white truncate shadow-sm animate-fade-in">
                      {activeGesture.sourceEvent.title}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main scrollable 24h timeline */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        {/* Zero-layout-shift All-day drop banner when dragging a timed event up into the header */}
        {showFloatingAllDayDrop && (
          <div
            className={`pointer-events-none absolute top-0 left-0 right-0 z-40 h-9 px-4 flex items-center justify-center gap-2 border-b backdrop-blur-md transition-colors ${
              activeGesture?.overAllDay
                ? "bg-[#c2956e]/90 border-[#c2956e] text-white"
                : "bg-white/90 dark:bg-[#1a1a1a]/90 border-[#e0ddd5] dark:border-[#333] text-[#888] dark:text-[#b0ad9a]"
            }`}
          >
            <CalendarIcon size={13} />
            <span className="text-[10px] font-bold uppercase tracking-widest">
              {activeGesture?.overAllDay
                ? `Drop to make all-day · ${format(activeGesture.targetDay, "EEE, MMM d")}`
                : "Drag above header for all-day"}
            </span>
          </div>
        )}

        <div
          ref={scrollRef}
          onPointerLeave={() => {
            if (!gestureRef.current) setHoverSlot(null);
          }}
          className="flex-1 overflow-y-auto no-scrollbar flex relative bg-[#fdfbf7] dark:bg-[#161616]"
        >
          {/* Left time gutter */}
          <div
            className="w-12 md:w-16 border-r border-[#e0ddd5] dark:border-[#333] shrink-0 relative bg-white dark:bg-[#1a1a1a] z-20"
            style={{ height: `${TOTAL_GRID_HEIGHT}px` }}
          >
            {HOURS.map((hour) => (
              <div key={hour} className="relative" style={{ height: `${HOUR_HEIGHT}px` }}>
                {hour > 0 && (
                  <span className="absolute -top-2 right-2 text-[9px] md:text-[10px] font-bold text-[#b0ad9a] dark:text-[#7a7a7a] whitespace-nowrap">
                    {hour === 12 ? "12 PM" : hour > 12 ? `${hour - 12} PM` : `${hour} AM`}
                  </span>
                )}
              </div>
            ))}

            {/* Dynamic snapped time pill(s) on hover, drag, resize, or create */}
            {gutterIndicators.map((badge, idx) => (
              <div
                key={`${badge.tone}-${idx}`}
                className={`pointer-events-none absolute right-1 -translate-y-1/2 z-40 px-1.5 py-[2px] rounded-md text-[9px] font-bold whitespace-nowrap leading-none ${
                  badge.tone === "active"
                    ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
                    : badge.tone === "muted"
                    ? "bg-[#ebe8e2] dark:bg-[#333] text-[#3d3b33] dark:text-[#e0e0e0]"
                    : "bg-[#f0ede8] dark:bg-[#252525] text-[#888] dark:text-[#b0ad9a]"
                }`}
                style={{
                  top: `${clamp(badge.mins * PX_PER_MINUTE, 10, TOTAL_GRID_HEIGHT - 10)}px`,
                }}
              >
                {badge.label.replace(" AM", "a").replace(" PM", "p")}
              </div>
            ))}
          </div>

          {/* Right day columns container */}
          <div
            ref={gridBodyRef}
            onPointerMove={handleGridPointerMove}
            className="flex-1 relative flex z-10 min-w-0"
            style={{ height: `${TOTAL_GRID_HEIGHT}px` }}
          >
            {/* Solid hour + subtle dashed half-hour grid lines */}
            <div className="absolute inset-0 pointer-events-none z-0">
              {HOURS.map((hour) => (
                <React.Fragment key={hour}>
                  {hour > 0 && (
                    <div
                      className="absolute w-full border-t border-[#e0ddd5]/80 dark:border-[#2a2a2a]"
                      style={{ top: `${hour * HOUR_HEIGHT}px` }}
                    />
                  )}
                  <div
                    className="absolute w-full border-t border-dashed border-[#e0ddd5]/45 dark:border-[#272727]"
                    style={{ top: `${hour * HOUR_HEIGHT + HOUR_HEIGHT / 2}px` }}
                  />
                </React.Fragment>
              ))}
            </div>

            {days.map((day, colIdx) => {
              const isTodayDate = isToday(day);
              const positionedEvents = calculateOverlaps(day);
              const showHoverGuide =
                hoverSlot !== null &&
                hoverSlot.dayIndex === colIdx &&
                !activeGesture;

              return (
                <div
                  key={colIdx}
                  onPointerDown={(e) => handleGridPointerDown(e, day, colIdx)}
                  className="flex-1 border-r border-[#e0ddd5]/80 dark:border-[#2c2c2c] last:border-r-0 relative h-full cursor-default"
                >
                  {/* Subtle hover slot indicator so users immediately see the snapped drop/click line */}
                  {showHoverGuide && hoverSlot && (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-10 border-t border-[#c2956e]/40 dark:border-[#d1a784]/35"
                      style={{ top: `${hoverSlot.minutes * PX_PER_MINUTE}px` }}
                    />
                  )}

                  {/* Current time indicator */}
                  <div
                    className={`absolute left-0 right-0 z-30 pointer-events-none border-t-[2px] ${
                      isTodayDate
                        ? "border-red-500 opacity-90"
                        : "border-red-500/40 opacity-50 dark:border-red-500/50 dark:opacity-35"
                    }`}
                    style={{ top: `${currentMins * PX_PER_MINUTE}px` }}
                  >
                    {isTodayDate && (
                      <div className="absolute -left-1.5 -top-[5px] w-2.5 h-2.5 bg-red-500 rounded-full shadow-[0_0_8px_rgba(239,68,68,0.8)]" />
                    )}
                  </div>

                  {/* Rendered timed events */}
                  {positionedEvents.map((pos) => {
                    const event = pos.event;
                    const palette = getPalette(event.color);
                    const fallbackColor = eventColors[event.color] || `${palette.surface} ${palette.text}`;
                    const editable = canEditEvent(event);
                    const isBeingManipulated =
                      Boolean(activeGesture?.hasMoved) && activeGesture?.eventId === event.id;

                    const isTiny = pos.heightPx < 24;
                    const isShort = pos.heightPx < 40;
                    const showLocation = !isShort && Boolean(event.location) && pos.heightPx >= 58;
                    const showTimeLine = !isShort && pos.heightPx >= 38;

                    // Generous touch grab handles on draft cards and mobile devices while keeping card face draggable
                    const topHandleClass = isTiny
                      ? "-top-[4px] h-[6px] max-lg:-top-[6px] max-lg:h-[8px]"
                      : isShort
                      ? "top-0 h-[5px] max-lg:-top-[3px] max-lg:h-[10px]"
                      : event._isDraft
                      ? "top-0 h-[8px] max-lg:-top-[3px] max-lg:h-[14px]"
                      : "top-0 h-[7px] max-lg:h-[11px]";
                    const bottomHandleClass = isTiny
                      ? "-bottom-[4px] h-[6px] max-lg:-bottom-[6px] max-lg:h-[8px]"
                      : isShort
                      ? "bottom-0 h-[6px] max-lg:-bottom-[3px] max-lg:h-[10px]"
                      : event._isDraft
                      ? "bottom-0 h-[9px] max-lg:-bottom-[3px] max-lg:h-[14px]"
                      : "bottom-0 h-[8px] max-lg:h-[11px]";

                    const eventTimeLabel = formatTimeRange(new Date(event.start_time), new Date(event.end_time));
                    const titleTooltip = event.location
                      ? `${event.title} (${eventTimeLabel}) · ${event.location}`
                      : `${event.title} (${eventTimeLabel})`;

                    return (
                      <div
                        key={`${event.id}-${colIdx}`}
                        data-calendar-event="true"
                        title={titleTooltip}
                        onPointerDown={(e) => handleEventPointerDown(e, pos, day, colIdx, "move")}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (Date.now() < suppressClickUntilRef.current) return;
                        }}
                        className={`group/ev absolute rounded-lg border border-l-[3px] shadow-sm transition-opacity flex flex-col ${
                          CARD_PALETTE[event.color]
                            ? `${palette.surface} ${palette.text} ${palette.accent}`
                            : fallbackColor
                        } ${
                          event._isDraft
                            ? `z-30 ring-2 ring-offset-1 ring-offset-[#fdfbf7] dark:ring-offset-[#161616] ${palette.ring} shadow-md`
                            : "z-20"
                        } ${
                          isBeingManipulated
                            ? "opacity-30 border-dashed"
                            : !event._isDraft && readonlyExisting
                            ? "opacity-75"
                            : "opacity-100 hover:z-30 hover:shadow-md"
                        } ${editable ? "cursor-grab active:cursor-grabbing" : readonlyExisting ? "cursor-default" : "cursor-pointer"}`}
                        style={{
                          top: `${pos.topPx}px`,
                          height: `${pos.heightPx}px`,
                          left: pos.left,
                          width: pos.width,
                        }}
                      >
                        {/* Top resize handle */}
                        {editable && pos.isStart && (
                          <div
                            data-resize-handle="top"
                            onPointerDown={(e) => handleEventPointerDown(e, pos, day, colIdx, "resize-top")}
                            className={`absolute inset-x-1.5 z-30 cursor-ns-resize touch-none flex items-start justify-center group/handle ${topHandleClass}`}
                          >
                            <span
                              className={`mt-[1px] w-7 h-[3px] rounded-full transition-opacity ${
                                event._isDraft && !isTiny
                                  ? "opacity-45 max-lg:opacity-70"
                                  : "opacity-0 group-hover/ev:opacity-45"
                              } group-hover/handle:!opacity-95 ${palette.dot}`}
                            />
                          </div>
                        )}

                        <div
                          className={`flex-1 min-h-0 flex flex-col relative overflow-hidden ${
                            isTiny
                              ? "justify-center px-1.5 py-0"
                              : isShort
                              ? "justify-center px-1.5 py-0.5"
                              : "px-2 py-1"
                          }`}
                        >
                          {isShort ? (
                            <div className="text-[10px] font-semibold leading-tight truncate flex items-center gap-1">
                              <span className="truncate">{event.title}</span>
                              {!isTiny && pos.isStart && (
                                <span className="opacity-70 font-medium text-[9px] shrink-0">
                                  {formatCompactTime(new Date(event.start_time))}
                                </span>
                              )}
                            </div>
                          ) : (
                            <>
                              <div className="text-[10.5px] md:text-[11.5px] font-semibold leading-tight truncate">
                                {event.title}
                              </div>
                              {showTimeLine && (
                                <div className="text-[9px] md:text-[10px] opacity-80 mt-0.5 truncate shrink-0 font-medium">
                                  {eventTimeLabel}
                                </div>
                              )}
                              {showLocation && (
                                <div className="text-[9px] opacity-80 mt-0.5 truncate flex items-center gap-1 font-medium shrink-0">
                                  <MapPin size={9} className="shrink-0" />
                                  <span className="truncate">{event.location}</span>
                                </div>
                              )}
                            </>
                          )}
                        </div>

                        {/* Bottom resize handle */}
                        {editable && pos.isEnd && (
                          <div
                            data-resize-handle="bottom"
                            onPointerDown={(e) => handleEventPointerDown(e, pos, day, colIdx, "resize-bottom")}
                            className={`absolute inset-x-1.5 z-30 cursor-ns-resize touch-none flex items-end justify-center group/handle ${bottomHandleClass}`}
                          >
                            <span
                              className={`mb-[1px] w-7 h-[3px] rounded-full transition-opacity ${
                                event._isDraft && !isTiny
                                  ? "opacity-60 max-lg:opacity-85"
                                  : "opacity-0 group-hover/ev:opacity-50"
                              } group-hover/handle:!opacity-95 ${palette.dot}`}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Floating snapped ghost card for move, resize, or drag-to-create */}
                  {renderGhostInColumn(day, colIdx)}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}