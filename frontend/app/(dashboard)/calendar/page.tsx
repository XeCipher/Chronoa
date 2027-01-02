// frontend/app/(dashboard)/calendar/page.tsx
"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import { CalendarEvent } from "@/types/app.types";
import { useUiStore } from "@/store/uiStore";
import {
  WEEKDAY_FULL_LABELS,
  WEEKDAY_NARROW_LABELS,
  getMonthGridOffset,
  getOrderedWeekdayLabels,
  type WeekStartDay,
} from "@/lib/calendarTime";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  Search,
  AlertCircle,
  SlidersHorizontal,
} from "lucide-react";
import {
  format,
  addMonths,
  subMonths,
  addDays,
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  addWeeks,
  addYears,
  subYears,
  isSameDay,
  startOfMonth,
  endOfMonth,
  isToday,
} from "date-fns";

import MonthView from "@/components/calendar/MonthView";
import WeekView from "@/components/calendar/WeekView";
import DayView from "@/components/calendar/DayView";
import EventModal from "@/components/calendar/EventModal";
import { syncExternalCalendars } from "@/lib/icsParser";
import {
  deleteCalendarEvent,
  expandRecurringEvents,
  fetchCalendarEventsForRange,
  formatRepeatRule,
  getActiveCalendarUserId,
  getBaseRepeatPattern,
  getEventOccurrenceDateStr,
  getLocalDateStr,
  isVirtualEventId,
  parseLocalDateStr,
  parseRepeatRule,
  saveCalendarEvent,
} from "@/lib/calendarRecurrence";

const EVENT_COLORS: Record<string, string> = {
  amber: "bg-[#c2956e]/20 dark:bg-[#c2956e]/20 text-[#9e7653] dark:text-[#d1a784] border-[#c2956e]/30",
  blue: "bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800",
  purple: "bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800",
  rose: "bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800",
  emerald: "bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800",
  sage: "bg-[#7ca982]/20 dark:bg-[#7ca982]/20 text-[#5a8060] dark:text-[#8cbd92] border-[#7ca982]/30",
};

const MULTI_DAY_OPTIONS = [2, 3, 4, 5, 6, 7] as const;

const CALENDAR_CACHE_KEY = "chronoa_cache_calendar_main";

const applyOptimisticSaveToRaw = (
  prev: CalendarEvent[],
  updates: Partial<CalendarEvent>,
  updateMode: "this" | "future",
  referenceEvent: CalendarEvent | null | undefined,
  userId: string
): CalendarEvent[] => {
  const nowIso = new Date().toISOString();
  const basePattern = getBaseRepeatPattern(updates.repeat_pattern);
  const startDate = updates.start_time ? new Date(updates.start_time) : new Date();
  const startDateStr = getLocalDateStr(startDate);

  const buildRow = (id: string, seriesId: string | null, repeatPattern: string): CalendarEvent => ({
    id,
    user_id: userId,
    title: updates.title ?? referenceEvent?.title ?? "",
    description: updates.description !== undefined ? updates.description : referenceEvent?.description ?? null,
    location: updates.location !== undefined ? updates.location : referenceEvent?.location ?? null,
    meeting_url: updates.meeting_url !== undefined ? updates.meeting_url : referenceEvent?.meeting_url ?? null,
    is_all_day: Boolean(updates.is_all_day),
    start_time: updates.start_time ?? referenceEvent?.start_time ?? nowIso,
    end_time: updates.end_time ?? referenceEvent?.end_time ?? nowIso,
    color: updates.color ?? referenceEvent?.color ?? "amber",
    created_at: referenceEvent?.created_at ?? nowIso,
    updated_at: nowIso,
    series_id: seriesId,
    repeat_pattern: repeatPattern,
    is_readonly: false,
  });

  // Read-only source color update
  if (referenceEvent?.is_readonly) {
    if (updates.color && referenceEvent.source_id) {
      return prev.map((e) => (e.source_id === referenceEvent.source_id ? { ...e, color: updates.color! } : e));
    }
    return prev;
  }

  // Brand-new event
  if (!updates.id) {
    const isRecurring = basePattern !== "none";
    const row = buildRow(
      `tmp_${crypto.randomUUID()}`,
      isRecurring ? crypto.randomUUID() : null,
      isRecurring
        ? formatRepeatRule({ pattern: basePattern, anchorDate: startDateStr, until: null, exdates: [] })
        : "none"
    );
    return [...prev, row];
  }

  const origSeriesId = referenceEvent?.series_id || updates.series_id || null;
  if (!origSeriesId) {
    // Standalone edit or upgrade to recurring
    const isUpgrading = basePattern !== "none";
    const nextRepeat = isUpgrading
      ? formatRepeatRule({ pattern: basePattern, anchorDate: startDateStr, until: null, exdates: [] })
      : "none";
    return prev.map((e) =>
      e.id === updates.id
        ? {
            ...e,
            ...updates,
            series_id: isUpgrading ? crypto.randomUUID() : null,
            repeat_pattern: nextRepeat,
            updated_at: nowIso,
          }
        : e
    );
  }

  const seriesRows = prev
    .filter((e) => e.series_id === origSeriesId)
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());

  if (seriesRows.length === 0) return prev;
  const earliest = seriesRows[0];
  const latest = seriesRows[seriesRows.length - 1];
  const earliestRule = parseRepeatRule(earliest.repeat_pattern);
  const latestRule = parseRepeatRule(latest.repeat_pattern);
  const earliestDateStr = earliestRule.anchorDate || getEventOccurrenceDateStr(earliest);
  const occDateStr = referenceEvent ? getEventOccurrenceDateStr(referenceEvent) : startDateStr;

  if (updateMode === "this") {
    const isLegacyNonLatest =
      seriesRows.length > 1 && !isVirtualEventId(updates.id) && updates.id !== latest.id;

    if (isLegacyNonLatest) {
      return prev.map((e) => {
        if (e.id === updates.id) {
          return { ...e, ...updates, series_id: null, repeat_pattern: "none", updated_at: nowIso };
        }
        if (e.id === latest.id && !latestRule.anchorDate) {
          return { ...e, repeat_pattern: formatRepeatRule({ ...latestRule, anchorDate: earliestDateStr }) };
        }
        return e;
      });
    }

    const nextRule = formatRepeatRule({
      ...latestRule,
      anchorDate: latestRule.anchorDate || earliestDateStr,
      exdates: [...latestRule.exdates, occDateStr],
    });
    const overrideRow = buildRow(`tmp_${crypto.randomUUID()}`, null, "none");
    return [...prev.map((e) => (e.id === latest.id ? { ...e, repeat_pattern: nextRule } : e)), overrideRow];
  }

  // "All Future Events"
  const cutoffStr = getLocalDateStr(addDays(parseLocalDateStr(occDateStr), -1));
  const firstStr = getEventOccurrenceDateStr(earliest);

  if (occDateStr <= firstStr) {
    const nextRepeat =
      basePattern === "none"
        ? "none"
        : formatRepeatRule({
            pattern: basePattern,
            anchorDate: startDateStr,
            until: null,
            exdates: [],
          });
    return prev
      .filter((e) => e.series_id !== origSeriesId || e.id === earliest.id)
      .map((e) =>
        e.id === earliest.id
          ? { ...e, ...updates, id: earliest.id, series_id: basePattern === "none" ? null : origSeriesId, repeat_pattern: nextRepeat, updated_at: nowIso }
          : e
      );
  }

  const kept = prev.filter((e) => e.series_id !== origSeriesId || getEventOccurrenceDateStr(e) < occDateStr);
  const rowsBefore = seriesRows.filter((e) => getEventOccurrenceDateStr(e) < occDateStr);
  const newTail = rowsBefore[rowsBefore.length - 1];

  const patched = kept.map((e) => {
    if (newTail && e.id === newTail.id) {
      const tailRule = parseRepeatRule(e.repeat_pattern);
      return {
        ...e,
        repeat_pattern: formatRepeatRule({
          pattern: tailRule.pattern !== "none" ? tailRule.pattern : latestRule.pattern,
          anchorDate: tailRule.anchorDate || earliestDateStr,
          until: cutoffStr,
          exdates: latestRule.exdates.filter((d) => d < occDateStr),
        }),
      };
    }
    return e;
  });

  const isStillRecurring = basePattern !== "none";
  const newRow = buildRow(
    `tmp_${crypto.randomUUID()}`,
    isStillRecurring ? crypto.randomUUID() : null,
    isStillRecurring
      ? formatRepeatRule({ pattern: basePattern, anchorDate: startDateStr, until: null, exdates: [] })
      : "none"
  );
  return [...patched, newRow];
};

const applyOptimisticDeleteToRaw = (
  prev: CalendarEvent[],
  event: CalendarEvent,
  deleteMode: "this" | "future"
): CalendarEvent[] => {
  if (!event.series_id) {
    return prev.filter((e) => e.id !== event.id);
  }

  const seriesRows = prev
    .filter((e) => e.series_id === event.series_id)
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
  if (seriesRows.length === 0) return prev;

  const earliest = seriesRows[0];
  const latest = seriesRows[seriesRows.length - 1];
  const earliestRule = parseRepeatRule(earliest.repeat_pattern);
  const latestRule = parseRepeatRule(latest.repeat_pattern);
  const earliestDateStr = earliestRule.anchorDate || getEventOccurrenceDateStr(earliest);
  const occDateStr = getEventOccurrenceDateStr(event);

  if (deleteMode === "this") {
    const isLegacyNonLatest =
      seriesRows.length > 1 && !isVirtualEventId(event.id) && event.id !== latest.id;

    if (isLegacyNonLatest) {
      return prev
        .filter((e) => e.id !== event.id)
        .map((e) =>
          e.id === latest.id && !latestRule.anchorDate
            ? { ...e, repeat_pattern: formatRepeatRule({ ...latestRule, anchorDate: earliestDateStr }) }
            : e
        );
    }

    const nextRule = formatRepeatRule({
      ...latestRule,
      anchorDate: latestRule.anchorDate || earliestDateStr,
      exdates: [...latestRule.exdates, occDateStr],
    });
    return prev.map((e) => (e.id === latest.id ? { ...e, repeat_pattern: nextRule } : e));
  }

  const cutoffStr = getLocalDateStr(addDays(parseLocalDateStr(occDateStr), -1));
  const rowsBefore = seriesRows.filter((e) => getEventOccurrenceDateStr(e) < occDateStr);
  const newTail = rowsBefore[rowsBefore.length - 1];

  return prev
    .filter((e) => e.series_id !== event.series_id || getEventOccurrenceDateStr(e) < occDateStr)
    .map((e) => {
      if (newTail && e.id === newTail.id) {
        const tailRule = parseRepeatRule(e.repeat_pattern);
        return {
          ...e,
          repeat_pattern: formatRepeatRule({
            pattern: tailRule.pattern !== "none" ? tailRule.pattern : latestRule.pattern,
            anchorDate: tailRule.anchorDate || earliestDateStr,
            until: cutoffStr,
            exdates: latestRule.exdates.filter((d) => d < occDateStr),
          }),
        };
      }
      return e;
    });
};

export default function CalendarPage() {
  const {
    calendarView,
    setCalendarView,
    multiDayCount,
    setMultiDayCount,
    weekStartsOn,
    setWeekStartsOn,
    showConfirmDialog,
  } = useUiStore();

  const [referenceDate, setReferenceDate] = useState(startOfDay(new Date()));
  const referenceDateRef = useRef(referenceDate);
  useEffect(() => {
    referenceDateRef.current = referenceDate;
  }, [referenceDate]);

  const [rawEvents, setRawEvents] = useState<CalendarEvent[]>([]);
  const rawEventsRef = useRef<CalendarEvent[]>([]);
  rawEventsRef.current = rawEvents;

  const [syncErrors, setSyncErrors] = useState<string[]>([]);
  const [isSyncErrorModalOpen, setIsSyncErrorModalOpen] = useState(false);

  // Sync race guards so slow polls never overwrite optimistic edits/drags/deletes
  const mutationInFlightRef = useRef(0);
  const lastMutationAtRef = useRef(0);
  const fetchSeqRef = useRef(0);

  // Search States
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const mobileSearchRef = useRef<HTMLDivElement>(null);
  const desktopSearchRef = useRef<HTMLDivElement>(null);
  const [targetScrollTime, setTargetScrollTime] = useState<string | null>(null);

  // Display Preferences Popover States (Start of Week + Desktop 2D-7D)
  const [isPrefsOpen, setIsPrefsOpen] = useState(false);
  const mobilePrefsRef = useRef<HTMLDivElement>(null);
  const desktopPrefsRef = useRef<HTMLDivElement>(null);

  const [scrollToNowTrigger, setScrollToNowTrigger] = useState(0);

  // Date Picker States
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [pickerMonth, setPickerMonth] = useState(startOfMonth(referenceDate));
  const datePickerRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [dragTimeRange, setDragTimeRange] = useState<{ start: Date; end: Date } | null>(null);
  const [defaultBaseDate, setDefaultBaseDate] = useState<Date | null>(null);
  const [isMobile, setIsMobile] = useState(false);

  const effectiveMultiDayCount = isMobile ? 2 : multiDayCount;

  const persistCalendarPref = useCallback(
    async (key: "week_starts_on" | "multi_day_count", value: number) => {
      const userId = await getActiveCalendarUserId();
      if (!userId) return;
      const { error } = await supabase
        .from("profiles")
        .update({ [key]: value })
        .eq("id", userId);
      // Ignore missing-column errors if the optional Supabase migration hasn't been run yet
      if (error && error.code !== "PGRST204" && error.code !== "42703") {
        console.error(`Failed to update ${key}:`, error);
      }
    },
    []
  );

  const handleWeekStartChange = (day: WeekStartDay) => {
    setWeekStartsOn(day);
    void persistCalendarPref("week_starts_on", day);
  };

  const handleMultiDayCountChange = (count: number) => {
    setMultiDayCount(count);
    void persistCalendarPref("multi_day_count", count);
  };

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const timeout = setTimeout(() => setSearchQuery(searchInput), 300);
    return () => clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    setPickerMonth(startOfMonth(referenceDate));
  }, [referenceDate]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        isSearchOpen &&
        (!mobileSearchRef.current || !mobileSearchRef.current.contains(target)) &&
        (!desktopSearchRef.current || !desktopSearchRef.current.contains(target))
      ) {
        setIsSearchOpen(false);
      }
      if (
        isPrefsOpen &&
        (!mobilePrefsRef.current || !mobilePrefsRef.current.contains(target)) &&
        (!desktopPrefsRef.current || !desktopPrefsRef.current.contains(target))
      ) {
        setIsPrefsOpen(false);
      }
      if (
        isDatePickerOpen &&
        datePickerRef.current &&
        !datePickerRef.current.contains(target) &&
        titleRef.current &&
        !titleRef.current.contains(target)
      ) {
        setIsDatePickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isSearchOpen, isPrefsOpen, isDatePickerOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA"].includes(target.tagName) || target.isContentEditable) {
        return;
      }

      if (e.key === "Escape") {
        if (isSearchOpen) setIsSearchOpen(false);
        if (isPrefsOpen) setIsPrefsOpen(false);
        if (isDatePickerOpen) setIsDatePickerOpen(false);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (
        calendarView === "month" &&
        !isModalOpen &&
        !isSyncErrorModalOpen &&
        !isSearchOpen &&
        !isPrefsOpen &&
        !isDatePickerOpen
      ) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setReferenceDate((prev) => addDays(prev, -1));
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setReferenceDate((prev) => addDays(prev, 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setReferenceDate((prev) => addDays(prev, -7));
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          setReferenceDate((prev) => addDays(prev, 7));
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isSearchOpen, isPrefsOpen, isDatePickerOpen, calendarView, isModalOpen, isSyncErrorModalOpen]);

  const persistRawCache = useCallback((userId: string | null, list: CalendarEvent[]) => {
    try {
      const clean = list.filter((e) => !e.id.startsWith("tmp_"));
      localStorage.setItem(
        CALENDAR_CACHE_KEY,
        JSON.stringify({ userId, events: clean })
      );
    } catch {}
  }, []);

  useEffect(() => {
    const cached = localStorage.getItem(CALENDAR_CACHE_KEY);
    if (!cached) return;
    try {
      const parsed = JSON.parse(cached);
      const cachedUid = localStorage.getItem("chronoa_user_id");
      if (Array.isArray(parsed)) {
        setRawEvents(parsed as CalendarEvent[]);
      } else if (parsed && Array.isArray(parsed.events) && (!parsed.userId || !cachedUid || parsed.userId === cachedUid)) {
        setRawEvents(parsed.events as CalendarEvent[]);
      }
    } catch {}
  }, []);

  const updateRawEventsIfChanged = useCallback(
    (validData: CalendarEvent[], userId: string | null) => {
      const serialized = JSON.stringify(validData);
      setRawEvents((prev) => {
        if (JSON.stringify(prev) === serialized) return prev;
        persistRawCache(userId, validData);
        return validData;
      });
    },
    [persistRawCache]
  );

  const fetchEvents = useCallback(
    async (options?: { targetDate?: Date; forceExternalSync?: boolean; ignoreCooldown?: boolean }) => {
      const isBackground = !options?.ignoreCooldown;
      if (isBackground && mutationInFlightRef.current > 0) return;
      if (isBackground && Date.now() - lastMutationAtRef.current < 1500) return;

      const userId = await getActiveCalendarUserId();
      if (!userId) return;

      const anchorDate = options?.targetDate ?? referenceDateRef.current;
      const start = subYears(startOfDay(anchorDate), 1);
      const end = addYears(endOfDay(anchorDate), 2);

      const seq = ++fetchSeqRef.current;
      const startedAt = Date.now();

      const { events, error } = await fetchCalendarEventsForRange(userId, start, end);
      if (seq !== fetchSeqRef.current) return;
      if (mutationInFlightRef.current > 0 || lastMutationAtRef.current >= startedAt) return;

      if (!error) {
        updateRawEventsIfChanged(events, userId);
      }

      // Sync subscribed ICS feeds without firing redundant DB reads when nothing changed
      syncExternalCalendars(userId, Boolean(options?.forceExternalSync)).then(({ errors, didSync }) => {
        setSyncErrors((prev) => {
          const next = errors && errors.length > 0 ? errors : [];
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });

        if (didSync && mutationInFlightRef.current === 0) {
          void fetchEvents({ targetDate: anchorDate, ignoreCooldown: true });
        }
      });
    },
    [updateRawEventsIfChanged]
  );

  const fetchEventsRef = useRef(fetchEvents);
  useEffect(() => {
    fetchEventsRef.current = fetchEvents;
  });

  useEffect(() => {
    fetchEventsRef.current({ ignoreCooldown: true });

    let realtimeDebounce: ReturnType<typeof setTimeout> | null = null;
    const channelName = `calendar_changes_${Math.random().toString(36).slice(2, 8)}`;

    const channel = supabase
      .channel(channelName)
      .on("postgres_changes", { event: "*", schema: "public", table: "calendar_events" }, () => {
        if (realtimeDebounce) clearTimeout(realtimeDebounce);
        realtimeDebounce = setTimeout(() => {
          fetchEventsRef.current();
        }, 300);
      })
      .subscribe();

    const intervalId = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchEventsRef.current();
      }
    }, 15000);

    const handleForeground = () => {
      if (document.visibilityState === "visible") {
        fetchEventsRef.current();
      }
    };

    window.addEventListener("focus", handleForeground);
    window.addEventListener("online", handleForeground);
    document.addEventListener("visibilitychange", handleForeground);

    return () => {
      clearInterval(intervalId);
      if (realtimeDebounce) clearTimeout(realtimeDebounce);
      window.removeEventListener("focus", handleForeground);
      window.removeEventListener("online", handleForeground);
      document.removeEventListener("visibilitychange", handleForeground);
      supabase.removeChannel(channel);
    };
  }, []);

  const [fetchedYear, setFetchedYear] = useState(referenceDate.getFullYear());
  useEffect(() => {
    if (referenceDate.getFullYear() !== fetchedYear) {
      setFetchedYear(referenceDate.getFullYear());
      fetchEventsRef.current({ targetDate: referenceDate, ignoreCooldown: true });
    }
  }, [referenceDate, fetchedYear]);

  const weekStartDate = useMemo(
    () => startOfWeek(referenceDate, { weekStartsOn }),
    [referenceDate, weekStartsOn]
  );

  // Expand recurring rules strictly for the active visible view so even year 2035+ renders instantly
  const visibleEvents = useMemo(() => {
    let rangeStart: Date;
    let rangeEnd: Date;

    if (calendarView === "month") {
      rangeStart = startOfWeek(startOfMonth(referenceDate), { weekStartsOn });
      rangeEnd = endOfWeek(endOfMonth(referenceDate), { weekStartsOn });
    } else if (calendarView === "week") {
      rangeStart = startOfDay(weekStartDate);
      rangeEnd = endOfDay(addDays(weekStartDate, 6));
    } else if (calendarView === "2-day") {
      rangeStart = startOfDay(referenceDate);
      rangeEnd = endOfDay(addDays(referenceDate, effectiveMultiDayCount - 1));
    } else {
      rangeStart = startOfDay(referenceDate);
      rangeEnd = endOfDay(referenceDate);
    }

    return expandRecurringEvents(rawEvents, rangeStart, rangeEnd);
  }, [rawEvents, calendarView, referenceDate, weekStartDate, weekStartsOn, effectiveMultiDayCount]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];

    const searchStart = subYears(startOfDay(referenceDate), 1);
    const searchEnd = addYears(endOfDay(referenceDate), 2);
    const pool = expandRecurringEvents(rawEvents, searchStart, searchEnd);

    const matches = pool
      .filter((e) => e.title.toLowerCase().includes(q))
      .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());

    // Keep recurring hits concise by showing the nearest upcoming (or most recent) instance per series
    const deduped: CalendarEvent[] = [];
    const seenSeries = new Set<string>();
    const todayStartMs = startOfDay(new Date()).getTime();

    for (const ev of matches) {
      if (!ev.series_id) {
        deduped.push(ev);
        continue;
      }
      if (seenSeries.has(ev.series_id)) continue;
      if (new Date(ev.start_time).getTime() >= todayStartMs) {
        seenSeries.add(ev.series_id);
        deduped.push(ev);
      }
    }

    for (const ev of matches) {
      if (ev.series_id && !seenSeries.has(ev.series_id)) {
        seenSeries.add(ev.series_id);
        deduped.push(ev);
      }
    }

    return deduped
      .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
      .slice(0, 40);
  }, [searchQuery, rawEvents, referenceDate]);

  const handlePrev = () => {
    setTargetScrollTime(null);
    if (calendarView === "month") setReferenceDate((prev) => subMonths(prev, 1));
    else if (calendarView === "week") setReferenceDate((prev) => addWeeks(startOfWeek(prev, { weekStartsOn }), -1));
    else if (calendarView === "2-day") setReferenceDate((prev) => addDays(prev, isMobile ? -1 : -effectiveMultiDayCount));
    else setReferenceDate((prev) => addDays(prev, -1));
  };

  const handleNext = () => {
    setTargetScrollTime(null);
    if (calendarView === "month") setReferenceDate((prev) => addMonths(prev, 1));
    else if (calendarView === "week") setReferenceDate((prev) => addWeeks(startOfWeek(prev, { weekStartsOn }), 1));
    else if (calendarView === "2-day") setReferenceDate((prev) => addDays(prev, isMobile ? 1 : effectiveMultiDayCount));
    else setReferenceDate((prev) => addDays(prev, 1));
  };

  const handleToday = () => {
    setTargetScrollTime(null);
    setReferenceDate(startOfDay(new Date()));
    setScrollToNowTrigger(Date.now());
  };

  const getDefaultAddDate = () => {
    const now = new Date();
    if (calendarView === "month") {
      return isSameDay(referenceDate, now) ? now : referenceDate;
    } else if (calendarView === "week") {
      const end = addDays(weekStartDate, 6);
      if (now >= startOfDay(weekStartDate) && now <= endOfDay(end)) return now;
      return weekStartDate;
    } else if (calendarView === "2-day") {
      const end = addDays(referenceDate, effectiveMultiDayCount - 1);
      if (now >= startOfDay(referenceDate) && now <= endOfDay(end)) return now;
      return referenceDate;
    } else {
      return isSameDay(referenceDate, now) ? now : referenceDate;
    }
  };

  const openAddModal = (start?: Date, end?: Date) => {
    setSelectedEvent(null);
    if (start && end) {
      setDragTimeRange({ start, end });
      setDefaultBaseDate(null);
    } else {
      setDragTimeRange(null);
      setDefaultBaseDate(getDefaultAddDate());
    }
    setIsModalOpen(true);
  };

  const openEditModal = (event: CalendarEvent) => {
    setSelectedEvent(event);
    setDragTimeRange(null);
    setIsModalOpen(true);
  };

  const handleSaveEvent = async (
    updates: Partial<CalendarEvent>,
    updateMode: "this" | "future",
    originalEventObj?: CalendarEvent | null
  ) => {
    const referenceEvent = originalEventObj || selectedEvent;
    const userId = await getActiveCalendarUserId();
    if (!userId) return;

    const prevSnapshot = rawEventsRef.current;
    const nextOptimistic = applyOptimisticSaveToRaw(
      prevSnapshot,
      updates,
      updateMode,
      referenceEvent,
      userId
    );
    setRawEvents(nextOptimistic);

    if (referenceEvent?.is_readonly) {
      setTimeout(() => {
        fetchEventsRef.current({ ignoreCooldown: true });
      }, 250);
      return;
    }

    mutationInFlightRef.current += 1;
    lastMutationAtRef.current = Date.now();

    const result = await saveCalendarEvent({
      userId,
      updates,
      updateMode,
      originalEvent: referenceEvent,
    });

    mutationInFlightRef.current = Math.max(0, mutationInFlightRef.current - 1);
    lastMutationAtRef.current = Date.now();

    if (!result.ok) {
      setRawEvents(prevSnapshot);
      showConfirmDialog({
        title: "Could Not Save Event",
        message: result.error || "Please check your internet connection and try again.",
        confirmText: "OK",
        onConfirm: () => {},
      });
      return;
    }

    await fetchEventsRef.current({ ignoreCooldown: true });
  };

  const handleDeleteEvent = async (event: CalendarEvent, deleteMode: "this" | "future") => {
    const userId = await getActiveCalendarUserId();
    if (!userId) return;

    const prevSnapshot = rawEventsRef.current;
    setRawEvents(applyOptimisticDeleteToRaw(prevSnapshot, event, deleteMode));

    mutationInFlightRef.current += 1;
    lastMutationAtRef.current = Date.now();

    const result = await deleteCalendarEvent({
      userId,
      event,
      deleteMode,
    });

    mutationInFlightRef.current = Math.max(0, mutationInFlightRef.current - 1);
    lastMutationAtRef.current = Date.now();

    if (!result.ok) {
      setRawEvents(prevSnapshot);
      showConfirmDialog({
        title: "Could Not Delete Event",
        message: result.error || "Please check your internet connection and try again.",
        confirmText: "OK",
        onConfirm: () => {},
      });
      return;
    }

    await fetchEventsRef.current({ ignoreCooldown: true });
  };

  const handleEventMove = (event: CalendarEvent, newStart: Date, newEnd: Date, newIsAllDay?: boolean) => {
    const updates: Partial<CalendarEvent> = {
      ...event,
      start_time: newStart.toISOString(),
      end_time: newEnd.toISOString(),
      ...(newIsAllDay !== undefined ? { is_all_day: newIsAllDay } : {}),
    };

    if (event.series_id) {
      showConfirmDialog({
        title: "Update Series",
        message: "Do you want to move just this event, or this and all future events?",
        confirmText: "All Future Events",
        cancelText: "Cancel",
        secondaryAction: {
          text: "Only This Event",
          onClick: () => handleSaveEvent(updates, "this", event),
        },
        onConfirm: () => handleSaveEvent(updates, "future", event),
      });
    } else {
      handleSaveEvent(updates, "this", event);
    }
  };

  const handleSearchResultClick = (e: CalendarEvent) => {
    setReferenceDate(startOfDay(new Date(e.start_time)));
    setCalendarView("day");
    setTargetScrollTime(e.start_time);
    setIsSearchOpen(false);
  };

  const formatDateRangeTitle = (start: Date, end: Date) => {
    if (start.getFullYear() !== end.getFullYear()) {
      return `${format(start, "MMM d, yyyy")} - ${format(end, "MMM d, yyyy")}`;
    }
    return `${format(start, "MMM d")} - ${format(end, "MMM d, yyyy")}`;
  };

  const displayTitle = () => {
    if (calendarView === "month") return format(referenceDate, "MMMM yyyy");
    if (calendarView === "week") {
      return formatDateRangeTitle(weekStartDate, addDays(weekStartDate, 6));
    }
    if (calendarView === "2-day") {
      return formatDateRangeTitle(referenceDate, addDays(referenceDate, effectiveMultiDayCount - 1));
    }
    return format(referenceDate, "MMMM d, yyyy");
  };

  const escapeRegExp = (string: string) => {
    return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  };

  const renderHighlightedText = (text: string) => {
    if (!searchQuery) return text;
    const parts = text.split(new RegExp(`(${escapeRegExp(searchQuery)})`, "gi"));
    return parts.map((part, i) =>
      part.toLowerCase() === searchQuery.toLowerCase() ? (
        <span
          key={i}
          className="bg-[#c2956e]/40 dark:bg-[#b0855f]/50 text-[#3d3b33] dark:text-white rounded-[4px] px-[2px] font-bold"
        >
          {part}
        </span>
      ) : (
        part
      )
    );
  };

  const renderPrefsPopover = () => (
    <div
      className="absolute top-[calc(100%+8px)] right-0 w-[268px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-xl z-[100] p-4 animate-fade-up"
      onClick={(e) => e.stopPropagation()}
    >
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-bold uppercase tracking-widest text-[#b0ad9a] dark:text-[#7a7a7a]">
            Start of Week
          </span>
          <span className="text-[10px] font-semibold text-[#c2956e] dark:text-[#d1a784]">
            {WEEKDAY_FULL_LABELS[weekStartsOn]}
          </span>
        </div>
        <div className="grid grid-cols-7 gap-1 bg-[#f7f5f0] dark:bg-[#252525] p-1 rounded-full border border-[#e0ddd5] dark:border-[#333] shadow-inner">
          {WEEKDAY_NARROW_LABELS.map((label, dayIdx) => {
            const dayValue = dayIdx as WeekStartDay;
            const isActive = weekStartsOn === dayValue;
            return (
              <button
                key={dayIdx}
                type="button"
                title={WEEKDAY_FULL_LABELS[dayValue]}
                aria-label={WEEKDAY_FULL_LABELS[dayValue]}
                onClick={() => handleWeekStartChange(dayValue)}
                className={`h-7 rounded-full text-[10px] font-bold transition-all ${
                  isActive
                    ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
                    : "text-[#888] hover:text-[#3d3b33] dark:hover:text-white"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Multi-day customization stays tablet/desktop only since phones use 2D */}
      <div className="hidden md:block pt-3.5 mt-3.5 border-t border-[#e0ddd5] dark:border-[#2a2a2a]">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-bold uppercase tracking-widest text-[#b0ad9a] dark:text-[#7a7a7a]">
            Multi-Day View
          </span>
          <span className="text-[10px] font-semibold text-[#c2956e] dark:text-[#d1a784]">
            {multiDayCount} Days
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1 bg-[#f7f5f0] dark:bg-[#252525] p-1 rounded-full border border-[#e0ddd5] dark:border-[#333] shadow-inner">
          {MULTI_DAY_OPTIONS.map((count) => {
            const isActive = multiDayCount === count;
            return (
              <button
                key={count}
                type="button"
                onClick={() => handleMultiDayCountChange(count)}
                className={`h-7 rounded-full text-[10px] font-bold transition-all ${
                  isActive
                    ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
                    : "text-[#888] hover:text-[#3d3b33] dark:hover:text-white"
                }`}
              >
                {count}D
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const renderDatePicker = () => {
    if (calendarView === "month") {
      return (
        <div
          ref={datePickerRef}
          className="absolute top-[calc(100%+8px)] left-0 w-[240px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-xl z-[200] p-4 animate-fade-up cursor-default"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex justify-between items-center mb-4">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setTargetScrollTime(null);
                setReferenceDate(subYears(referenceDate, 1));
              }}
              className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="text-sm font-bold text-[#3d3b33] dark:text-[#f0f0f0] uppercase tracking-widest">
              {format(referenceDate, "yyyy")}
            </span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setTargetScrollTime(null);
                setReferenceDate(addYears(referenceDate, 1));
              }}
              className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => {
              const isSelected = referenceDate.getMonth() === i;
              return (
                <button
                  key={m}
                  onClick={(e) => {
                    e.stopPropagation();
                    const d = new Date(referenceDate);
                    d.setMonth(i);
                    setTargetScrollTime(null);
                    setReferenceDate(startOfDay(d));
                    setIsDatePickerOpen(false);
                  }}
                  className={`py-2 rounded-lg text-xs font-bold uppercase tracking-widest transition-colors ${
                    isSelected
                      ? "bg-[#c2956e] text-white shadow-md"
                      : "hover:bg-[#f0ede8] dark:hover:bg-[#333] text-[#3d3b33] dark:text-[#f0f0f0]"
                  }`}
                >
                  {m}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    const year = pickerMonth.getFullYear();
    const month = pickerMonth.getMonth();
    const firstDay = getMonthGridOffset(year, month, weekStartsOn);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const orderedWeekdays = getOrderedWeekdayLabels(WEEKDAY_NARROW_LABELS, weekStartsOn);

    const gridDays = (Array.from({ length: firstDay }, () => null) as (Date | null)[]).concat(
      Array.from({ length: daysInMonth }, (_, i) => new Date(year, month, i + 1))
    );

    const isSelectedFn = (d: Date) => {
      if (calendarView === "week") {
        const start = startOfWeek(referenceDate, { weekStartsOn });
        const end = endOfWeek(referenceDate, { weekStartsOn });
        return d >= start && d <= end;
      } else if (calendarView === "2-day") {
        const end = addDays(referenceDate, effectiveMultiDayCount - 1);
        return d >= startOfDay(referenceDate) && d <= endOfDay(end);
      } else {
        return isSameDay(d, referenceDate);
      }
    };

    return (
      <div
        ref={datePickerRef}
        className="absolute top-[calc(100%+8px)] left-0 w-[280px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-xl z-[200] p-4 animate-fade-up cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center mb-4">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setPickerMonth(subMonths(pickerMonth, 1));
            }}
            className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
          >
            <ChevronLeft size={16} />
          </button>
          <span className="text-sm font-bold text-[#3d3b33] dark:text-[#f0f0f0] uppercase tracking-widest">
            {format(pickerMonth, "MMM yyyy")}
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setPickerMonth(addMonths(pickerMonth, 1));
            }}
            className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center mb-2">
          {orderedWeekdays.map((d, i) => (
            <span key={i} className="text-[9px] font-bold text-[#b0ad9a]">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {gridDays.map((d, i) => {
            if (!d) return <div key={i} />;
            const isSelected = isSelectedFn(d);
            const isTodayDate = isToday(d);
            return (
              <button
                key={i}
                onClick={(e) => {
                  e.stopPropagation();
                  setTargetScrollTime(null);
                  setReferenceDate(startOfDay(d));
                  setIsDatePickerOpen(false);
                }}
                className={`h-8 rounded-lg text-xs font-medium transition-colors ${
                  isSelected
                    ? "bg-[#c2956e] text-white shadow-md"
                    : isTodayDate
                    ? "text-[#c2956e] font-bold bg-[#c2956e]/10"
                    : "hover:bg-[#f0ede8] dark:hover:bg-[#333] text-[#3d3b33] dark:text-white"
                }`}
              >
                {format(d, "d")}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const isCurrentDateToday = isSameDay(referenceDate, new Date());

  return (
    <div
      className={`absolute inset-0 flex flex-col pt-[max(1.5rem,calc(1rem+env(safe-area-inset-top)))] md:pt-[max(3.5rem,calc(2.5rem+env(safe-area-inset-top)))] px-4 md:p-8 lg:p-10 min-w-0 bg-[#f7f5f0] dark:bg-[#121212] overflow-hidden ${
        calendarView === "month" ? "pb-0 md:pb-8" : "pb-[calc(6.125rem+env(safe-area-inset-bottom))] md:pb-8"
      }`}
    >
      <div className="flex-1 flex flex-col relative z-10 min-w-0 min-h-0 max-w-full w-full h-full">
        <header className="mb-6 lg:mb-8 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shrink-0 relative z-50">
          <div className="flex items-center justify-between w-full lg:w-auto relative">
            <div
              ref={titleRef}
              onClick={() => {
                if (!isDatePickerOpen) setPickerMonth(startOfMonth(referenceDate));
                setIsSearchOpen(false);
                setIsPrefsOpen(false);
                setIsDatePickerOpen(!isDatePickerOpen);
              }}
              className="flex items-center gap-2.5 text-[#3d3b33] dark:text-[#f0f0f0] min-w-0 pr-2 cursor-pointer hover:opacity-80 transition-opacity"
            >
              <CalendarDays size={24} className="text-[#c2956e] shrink-0" />
              <div className="flex flex-col min-w-0">
                <h1 className="text-2xl lg:text-4xl font-serif font-medium tracking-tight leading-normal truncate pb-0.5 select-none">
                  {displayTitle()}
                </h1>
              </div>
            </div>

            {isDatePickerOpen && renderDatePicker()}

            <div className="lg:hidden relative shrink-0 flex items-center gap-2">
              {syncErrors.length > 0 && (
                <button
                  onClick={() => setIsSyncErrorModalOpen(true)}
                  className="flex items-center justify-center w-10 h-10 rounded-full bg-red-50 dark:bg-red-900/10 text-red-500 border border-red-100 dark:border-red-900/30 shadow-sm shrink-0"
                >
                  <AlertCircle size={16} />
                </button>
              )}

              <div className="relative" ref={mobilePrefsRef}>
                <button
                  type="button"
                  aria-label="Calendar display settings"
                  onClick={() => {
                    setIsSearchOpen(false);
                    setIsDatePickerOpen(false);
                    setIsPrefsOpen((prev) => !prev);
                  }}
                  className={`w-10 h-10 flex items-center justify-center rounded-full transition-colors shadow-sm border ${
                    isPrefsOpen
                      ? "bg-[#c2956e] text-white border-[#c2956e]"
                      : "bg-white dark:bg-[#1a1a1a] text-[#888] hover:text-[#c2956e] border-[#e0ddd5] dark:border-[#333]"
                  }`}
                >
                  <SlidersHorizontal size={16} />
                </button>
                {isPrefsOpen && renderPrefsPopover()}
              </div>

              <div className="relative" ref={mobileSearchRef}>
                <button
                  onClick={() => {
                    setIsPrefsOpen(false);
                    setIsDatePickerOpen(false);
                    setIsSearchOpen(!isSearchOpen);
                  }}
                  className={`w-10 h-10 flex items-center justify-center rounded-full transition-colors shadow-sm border ${
                    isSearchOpen
                      ? "bg-[#c2956e] text-white border-[#c2956e]"
                      : "bg-white dark:bg-[#1a1a1a] text-[#888] hover:text-[#c2956e] border-[#e0ddd5] dark:border-[#333]"
                  }`}
                >
                  <Search size={16} />
                </button>

                {isSearchOpen && (
                  <div className="absolute top-[calc(100%+8px)] right-0 w-[280px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-xl z-[100] p-4 animate-fade-up">
                    <div className="relative w-full mb-3">
                      <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-[#b0ad9a]" size={16} />
                      <input
                        autoFocus
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search events..."
                        spellCheck={false}
                        className="w-full bg-[#f7f5f0] dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#444] rounded-xl pl-11 pr-4 py-3 outline-none focus:border-[#c2956e] text-sm text-[#3d3b33] dark:text-[#f0f0f0] transition-all shadow-sm"
                      />
                    </div>
                    <div className="max-h-[300px] overflow-y-auto no-scrollbar space-y-1">
                      {searchQuery ? (
                        searchResults.length > 0 ? (
                          searchResults.map((e) => (
                            <div
                              key={e.id}
                              onClick={() => handleSearchResultClick(e)}
                              className="p-3 rounded-xl hover:bg-[#f7f5f0] dark:hover:bg-[#222] cursor-pointer transition-colors border border-transparent hover:border-[#e0ddd5] dark:hover:border-[#333]"
                            >
                              <div className="text-sm font-semibold truncate text-[#3d3b33] dark:text-white">
                                {renderHighlightedText(e.title)}
                              </div>
                              <div className="text-[10px] text-[#b0ad9a] mt-1">
                                {format(new Date(e.start_time), "MMM d, yyyy • h:mm a")}
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className="text-center py-4 text-xs italic text-[#b0ad9a]">No events found.</div>
                        )
                      ) : (
                        <div className="text-center py-4 text-xs italic text-[#b0ad9a]">Type to search...</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col lg:flex-row items-center gap-2 lg:gap-3 w-full lg:w-auto shrink-0">
            {syncErrors.length > 0 && (
              <button
                onClick={() => setIsSyncErrorModalOpen(true)}
                className="hidden lg:flex items-center justify-center w-10 h-10 rounded-full bg-red-50 dark:bg-red-900/10 text-red-500 border border-red-100 dark:border-red-900/30 shadow-sm shrink-0"
              >
                <AlertCircle size={18} />
              </button>
            )}

            <div className="hidden lg:block relative shrink-0 h-10" ref={desktopPrefsRef}>
              <button
                type="button"
                aria-label="Calendar display settings"
                onClick={() => {
                  setIsSearchOpen(false);
                  setIsDatePickerOpen(false);
                  setIsPrefsOpen((prev) => !prev);
                }}
                className={`h-full aspect-square rounded-full border transition-colors shadow-sm flex items-center justify-center ${
                  isPrefsOpen
                    ? "bg-[#c2956e] border-[#c2956e] text-white"
                    : "bg-white dark:bg-[#1a1a1a] border-[#e0ddd5] dark:border-[#333] text-[#888] hover:text-[#c2956e]"
                }`}
              >
                <SlidersHorizontal size={16} />
              </button>
              {isPrefsOpen && renderPrefsPopover()}
            </div>

            <div className="hidden lg:block relative shrink-0 h-10" ref={desktopSearchRef}>
              <button
                onClick={() => {
                  setIsPrefsOpen(false);
                  setIsDatePickerOpen(false);
                  setIsSearchOpen(!isSearchOpen);
                }}
                className={`h-full aspect-square rounded-full border transition-colors shadow-sm flex items-center justify-center ${
                  isSearchOpen
                    ? "bg-[#c2956e] border-[#c2956e] text-white"
                    : "bg-white dark:bg-[#1a1a1a] border-[#e0ddd5] dark:border-[#333] text-[#888] hover:text-[#c2956e]"
                }`}
              >
                <Search size={16} />
              </button>
              {isSearchOpen && (
                <div className="absolute top-[calc(100%+8px)] right-0 w-[300px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-xl z-[100] p-4 animate-fade-up">
                  <div className="relative w-full mb-3">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-[#b0ad9a]" size={16} />
                    <input
                      autoFocus
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Search events..."
                      spellCheck={false}
                      className="w-full bg-[#f7f5f0] dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#444] rounded-xl pl-11 pr-4 py-3 outline-none focus:border-[#c2956e] text-sm text-[#3d3b33] dark:text-[#f0f0f0] transition-all shadow-sm"
                    />
                  </div>
                  <div className="max-h-[300px] overflow-y-auto no-scrollbar space-y-1">
                    {searchQuery ? (
                      searchResults.length > 0 ? (
                        searchResults.map((e) => (
                          <div
                            key={e.id}
                            onClick={() => handleSearchResultClick(e)}
                            className="p-3 rounded-xl hover:bg-[#f7f5f0] dark:hover:bg-[#222] cursor-pointer transition-colors border border-transparent hover:border-[#e0ddd5] dark:hover:border-[#333]"
                          >
                            <div className="text-sm font-semibold truncate text-[#3d3b33] dark:text-white">
                              {renderHighlightedText(e.title)}
                            </div>
                            <div className="text-[10px] text-[#b0ad9a] mt-1">
                              {format(new Date(e.start_time), "MMM d, yyyy • h:mm a")}
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="text-center py-4 text-xs italic text-[#b0ad9a]">No events found.</div>
                      )
                    ) : (
                      <div className="text-center py-4 text-xs italic text-[#b0ad9a]">Type to search...</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex w-full lg:w-auto gap-2 lg:gap-3 h-10 lg:h-10">
              <div className="flex items-center bg-white dark:bg-[#1a1a1a] rounded-full p-0.5 border border-[#e0ddd5] dark:border-[#333] shadow-sm w-full lg:w-auto h-full">
                <button
                  onClick={handlePrev}
                  className="flex-1 lg:flex-none px-3 text-[#888] hover:text-[#3d3b33] dark:hover:text-white transition-colors h-full flex items-center justify-center rounded-l-full"
                >
                  <ChevronLeft size={16} className="lg:w-[18px] lg:h-[18px]" />
                </button>
                <button
                  onClick={handleToday}
                  className={`flex-1 lg:flex-none px-2 lg:px-4 text-[10px] lg:text-[11px] font-bold uppercase tracking-widest transition-colors h-full flex items-center justify-center ${
                    isCurrentDateToday ? "text-[#c2956e] dark:text-[#b0855f]" : "text-[#3d3b33] dark:text-[#f0f0f0] hover:text-[#c2956e]"
                  }`}
                >
                  Today
                </button>
                <button
                  onClick={handleNext}
                  className="flex-1 lg:flex-none px-3 text-[#888] hover:text-[#3d3b33] dark:hover:text-white transition-colors h-full flex items-center justify-center rounded-r-full"
                >
                  <ChevronRight size={16} className="lg:w-[18px] lg:h-[18px]" />
                </button>
              </div>

              <div className="flex bg-[#ebe8e2]/50 dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] shadow-inner p-1 rounded-full w-full lg:w-auto h-full">
                {(["day", "2-day", "week", "month"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setCalendarView(v)}
                    className={`flex-1 lg:flex-none px-2 lg:px-4 rounded-full text-[9px] lg:text-[10px] font-bold uppercase tracking-widest transition-all h-full flex items-center justify-center ${
                      v === "week" ? "hidden md:flex" : "flex"
                    } ${
                      calendarView === v
                        ? "bg-white dark:bg-[#2a2a2a] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                        : "text-[#888] dark:text-[#7a7a7a] lg:hover:text-[#3d3b33] lg:dark:hover:text-white"
                    }`}
                  >
                    {v === "2-day" ? `${effectiveMultiDayCount}D` : v}
                  </button>
                ))}
              </div>

              <button
                onClick={() => openAddModal()}
                className="hidden md:flex h-10 aspect-square items-center justify-center bg-[#c2956e] dark:bg-[#b0855f] text-white rounded-full lg:hover:scale-105 transition-all shadow-lg shrink-0"
              >
                <Plus size={18} strokeWidth={2.5} />
              </button>
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 w-full flex flex-col relative z-10">
          {calendarView === "month" && (
            <MonthView
              currentDate={referenceDate}
              events={visibleEvents}
              onEventClick={openEditModal}
              onDayClick={(d) => {
                setTargetScrollTime(null);
                setReferenceDate(startOfDay(d));
              }}
              onEventMove={handleEventMove}
              eventColors={EVENT_COLORS}
              selectedDate={referenceDate}
              isMobile={isMobile}
              openAddModal={openAddModal}
              weekStartsOn={weekStartsOn}
            />
          )}
          {calendarView === "week" && (
            <WeekView
              targetScrollTime={targetScrollTime}
              currentDate={weekStartDate}
              events={visibleEvents}
              onEventClick={openEditModal}
              onTimeRangeSelected={openAddModal}
              onEventMove={handleEventMove}
              eventColors={EVENT_COLORS}
              daysCount={7}
              scrollToNowTrigger={scrollToNowTrigger}
            />
          )}
          {calendarView === "2-day" && (
            <WeekView
              targetScrollTime={targetScrollTime}
              currentDate={referenceDate}
              events={visibleEvents}
              onEventClick={openEditModal}
              onTimeRangeSelected={openAddModal}
              onEventMove={handleEventMove}
              eventColors={EVENT_COLORS}
              daysCount={effectiveMultiDayCount}
              scrollToNowTrigger={scrollToNowTrigger}
            />
          )}
          {calendarView === "day" && (
            <DayView
              targetScrollTime={targetScrollTime}
              currentDate={referenceDate}
              events={visibleEvents}
              onEventClick={openEditModal}
              onTimeRangeSelected={openAddModal}
              onEventMove={handleEventMove}
              eventColors={EVENT_COLORS}
              scrollToNowTrigger={scrollToNowTrigger}
            />
          )}
        </div>
      </div>

      {isMobile && (
        <button
          onClick={() => openAddModal()}
          className="fixed bottom-[calc(110px+env(safe-area-inset-bottom))] right-6 z-50 w-14 h-14 bg-[#c2956e] text-white rounded-full shadow-xl flex items-center justify-center active:scale-95 transition-all"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}

      <EventModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveEvent}
        onDelete={handleDeleteEvent}
        initialEvent={selectedEvent}
        dragTimeRange={dragTimeRange}
        defaultBaseDate={defaultBaseDate}
        showDayPreview={true}
        seedEvents={rawEvents}
      />

      {isSyncErrorModalOpen && (
        <div className="fixed inset-0 z-[600] flex items-center justify-center px-4 bg-black/40 dark:bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[2rem] p-8 max-w-sm w-full shadow-2xl animate-fade-up flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-full flex items-center justify-center mb-5 bg-[#d45b5b]/10 text-[#d45b5b] dark:bg-[#d45b5b]/20 dark:text-[#e07a7a]">
              <AlertCircle size={28} />
            </div>
            <h3 className="text-2xl font-serif text-[#3d3b33] dark:text-[#f0f0f0] mb-2 leading-tight">Sync Issues</h3>
            <p className="text-[13px] text-[#888] dark:text-[#7a7a7a] mb-8 leading-relaxed">
              Could not fetch latest events from:{" "}
              <span className="font-semibold text-[#3d3b33] dark:text-[#e0e0e0]">{syncErrors.join(", ")}</span>. Please check if
              the source URLs are still valid in Settings.
            </p>
            <button
              onClick={() => setIsSyncErrorModalOpen(false)}
              className="w-full px-6 py-3.5 bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] text-[#3d3b33] dark:text-white rounded-xl text-[11px] font-bold uppercase tracking-widest shadow-sm transition-colors hover:bg-gray-50 dark:hover:bg-[#333]"
            >
              Understood
            </button>
          </div>
        </div>
      )}
    </div>
  );
}