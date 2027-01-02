// frontend/components/calendar/TodayCalendarWidget.tsx
"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { CalendarEvent } from "@/types/app.types";
import { format, startOfDay, endOfDay } from "date-fns";
import { getEventLocalDayRange } from "@/lib/calendarTime";
import { getEventDisplayBounds, useScheduleClock } from "@/lib/useScheduleClock";
import { Calendar as CalendarIcon, ChevronDown, ChevronUp, Video } from "lucide-react";
import { useUiStore } from "@/store/uiStore";
import EventModal from "./EventModal";
import { syncExternalCalendars } from "@/lib/icsParser";
import {
  deleteCalendarEvent,
  expandRecurringEvents,
  fetchCalendarEventsForRange,
  getActiveCalendarUserId,
  saveCalendarEvent,
} from "@/lib/calendarRecurrence";

const EVENT_COLORS: Record<string, string> = {
  amber: "bg-[#c2956e]/20 text-[#9e7653] dark:bg-[#c2956e]/20 dark:text-[#d1a784]",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  purple: "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  rose: "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300",
  emerald: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  sage: "bg-[#7ca982]/20 text-[#5a8060] dark:bg-[#7ca982]/20 dark:text-[#8cbd92]",
};

const TODAY_CACHE_KEY = "chronoa_cache_calendar_today";

interface Props {
  variant: "home" | "tasks";
  searchQuery?: string;
  className?: string;
}

const formatTimeStr = (d: Date) => (d.getMinutes() === 0 ? format(d, "h a") : format(d, "h:mm a"));

const escapeRegExp = (string: string) => string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export default function TodayCalendarWidget({ variant, searchQuery = "", className = "" }: Props) {
  const [rawEvents, setRawEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [todayKey, setTodayKey] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [defaultModalTitle, setDefaultModalTitle] = useState("");

  const { calendarWidgetCollapsed, setCalendarWidgetCollapsed, showConfirmDialog } = useUiStore();
  const scrollRef = useRef<HTMLDivElement>(null);

  const mutationInFlightRef = useRef(0);
  const lastMutationAtRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const scrollTimeout = useRef<NodeJS.Timeout | null>(null);
  const [isUserScrolling, setIsUserScrolling] = useState(false);

  useEffect(() => {
    return () => {
      if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
    };
  }, []);

  const handleUserScroll = () => {
    setIsUserScrolling(true);
    if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
    scrollTimeout.current = setTimeout(() => {
      setIsUserScrolling(false);
    }, 10000);
  };

  const persistCache = useCallback((userId: string | null, list: CalendarEvent[]) => {
    try {
      localStorage.setItem(TODAY_CACHE_KEY, JSON.stringify({ userId, events: list }));
    } catch {}
  }, []);

  const updateRawIfChanged = useCallback(
    (nextRaw: CalendarEvent[], userId: string | null) => {
      const serialized = JSON.stringify(nextRaw);
      setRawEvents((prev) => {
        if (JSON.stringify(prev) === serialized) return prev;
        persistCache(userId, nextRaw);
        return nextRaw;
      });
    },
    [persistCache]
  );

  const fetchTodayEvents = useCallback(
    async (ignoreCooldown = false) => {
      if (!ignoreCooldown && mutationInFlightRef.current > 0) return;
      if (!ignoreCooldown && Date.now() - lastMutationAtRef.current < 1500) return;

      const userId = await getActiveCalendarUserId();
      if (!userId) return;

      const today = new Date();
      const start = startOfDay(today);
      const end = endOfDay(today);

      const seq = ++fetchSeqRef.current;
      const startedAt = Date.now();

      const { events: fetched, error } = await fetchCalendarEventsForRange(userId, start, end);
      if (seq !== fetchSeqRef.current) return;
      if (mutationInFlightRef.current > 0 || lastMutationAtRef.current >= startedAt) return;

      if (!error) {
        updateRawIfChanged(fetched, userId);
      }
      setLoading(false);

      // Only re-query Supabase if the external ICS sync actually changed rows
      syncExternalCalendars(userId).then(({ didSync }) => {
        if (didSync && mutationInFlightRef.current === 0) {
          void fetchTodayEvents(true);
        }
      });
    },
    [updateRawIfChanged]
  );

  useEffect(() => {
    const cached = localStorage.getItem(TODAY_CACHE_KEY);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        const cachedUid = localStorage.getItem("chronoa_user_id");
        if (Array.isArray(parsed)) {
          setRawEvents(parsed as CalendarEvent[]);
          setLoading(false);
        } else if (
          parsed &&
          Array.isArray(parsed.events) &&
          (!parsed.userId || !cachedUid || parsed.userId === cachedUid)
        ) {
          setRawEvents(parsed.events as CalendarEvent[]);
          setLoading(false);
        }
      } catch {}
    }

    fetchTodayEvents(true);

    let realtimeDebounce: ReturnType<typeof setTimeout> | null = null;
    const channelName = `calendar_today_${Math.random().toString(36).slice(2, 8)}`;

    const channel = supabase
      .channel(channelName)
      .on("postgres_changes", { event: "*", schema: "public", table: "calendar_events" }, () => {
        if (realtimeDebounce) clearTimeout(realtimeDebounce);
        realtimeDebounce = setTimeout(() => {
          fetchTodayEvents(false);
        }, 300);
      })
      .subscribe();

    const intervalId = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchTodayEvents(false);
      }
    }, 15000);

    const handleForeground = () => {
      if (document.visibilityState === "visible") {
        fetchTodayEvents(false);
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
  }, [fetchTodayEvents]);

  useEffect(() => {
    const handleAddToCal = (e: any) => {
      setDefaultModalTitle(e.detail.title);
      setSelectedEvent(null);
      setIsModalOpen(true);
    };
    window.addEventListener("chronoa-add-to-calendar", handleAddToCal);
    return () => window.removeEventListener("chronoa-add-to-calendar", handleAddToCal);
  }, []);

  const events = useMemo(() => {
    const [y, m, d] = todayKey.split("-").map(Number);
    const today = new Date(y, m - 1, d);
    const start = startOfDay(today);
    const end = endOfDay(today);

    return expandRecurringEvents(rawEvents, start, end).sort((a, b) => {
      const aStart = a.is_all_day ? getEventLocalDayRange(a).startDay.getTime() : new Date(a.start_time).getTime();
      const bStart = b.is_all_day ? getEventLocalDayRange(b).startDay.getTime() : new Date(b.start_time).getTime();
      return aStart - bStart;
    });
  }, [rawEvents, todayKey]);

  const nowMs = useScheduleClock(events);
  const currentTodayKey = format(new Date(nowMs), "yyyy-MM-dd");

  // Roll recurring expansions and today's fetch over automatically after midnight
  useEffect(() => {
    if (currentTodayKey !== todayKey) {
      setTodayKey(currentTodayKey);
      void fetchTodayEvents(true);
    }
  }, [currentTodayKey, todayKey, fetchTodayEvents]);

  const filteredEvents = useMemo(() => {
    if (!searchQuery) return events;
    const q = searchQuery.toLowerCase();
    return events.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        (e.location && e.location.toLowerCase().includes(q)) ||
        (e.description && e.description.toLowerCase().includes(q))
    );
  }, [events, searchQuery]);

  const firstActiveOrUpcomingIndex = useMemo(() => {
    // Skip all-day items when timed events exist so we still scroll down to what's active or next
    const timedIdx = filteredEvents.findIndex(
      (e) => !e.is_all_day && getEventDisplayBounds(e).endMs > nowMs
    );
    if (timedIdx !== -1 || filteredEvents.some((e) => !e.is_all_day)) {
      return timedIdx;
    }
    return filteredEvents.findIndex((e) => getEventDisplayBounds(e).endMs > nowMs);
  }, [filteredEvents, nowMs]);

  const isCollapsed = variant === "tasks" ? calendarWidgetCollapsed : false;

  useEffect(() => {
    if (isUserScrolling) return;

    const timer = setTimeout(() => {
      if (!loading && filteredEvents.length > 0 && scrollRef.current && !isCollapsed) {
        const container = scrollRef.current;

        if (firstActiveOrUpcomingIndex !== -1) {
          const eventNodes = container.querySelectorAll(".event-card");
          let offsetTop = 0;
          if (firstActiveOrUpcomingIndex > 0 && eventNodes[firstActiveOrUpcomingIndex - 1]) {
            // Leave the bottom half of the last past event peeking above so earlier items stay noticeable
            const prevEl = eventNodes[firstActiveOrUpcomingIndex - 1] as HTMLElement;
            offsetTop = prevEl.offsetTop + prevEl.offsetHeight / 2;
          }
          container.scrollTo({ top: Math.max(0, offsetTop), behavior: "smooth" });
        } else {
          container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
        }
      }
    }, 100);

    return () => clearTimeout(timer);
  }, [loading, filteredEvents, firstActiveOrUpcomingIndex, isCollapsed, isUserScrolling]);

  const renderHighlightedText = (text: string) => {
    if (!searchQuery) return text;
    const parts = text.split(new RegExp(`(${escapeRegExp(searchQuery)})`, "gi"));
    return parts.map((part, i) =>
      part.toLowerCase() === searchQuery.toLowerCase() ? (
        <span
          key={i}
          className="bg-[#c2956e]/40 dark:bg-[#b0855f]/50 text-[#3d3b33] dark:text-white rounded-[4px] px-[2px] font-semibold"
        >
          {part}
        </span>
      ) : (
        part
      )
    );
  };

  const handleEventClick = (e: CalendarEvent) => {
    if (variant === "tasks") {
      setSelectedEvent(e);
      setIsModalOpen(true);
    }
  };

  const handleSaveEvent = async (
    updates: Partial<CalendarEvent>,
    updateMode: "this" | "future",
    originalEventObj?: CalendarEvent | null
  ) => {
    const referenceEvent = originalEventObj || selectedEvent;
    const userId = await getActiveCalendarUserId();
    if (!userId) return;

    if (referenceEvent?.is_readonly) {
      await fetchTodayEvents(true);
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
      showConfirmDialog({
        title: "Could Not Save Event",
        message: result.error || "Please check your internet connection and try again.",
        confirmText: "OK",
        onConfirm: () => {},
      });
      return;
    }

    await fetchTodayEvents(true);
  };

  const handleDeleteEvent = async (event: CalendarEvent, deleteMode: "this" | "future") => {
    const userId = await getActiveCalendarUserId();
    if (!userId) return;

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
      showConfirmDialog({
        title: "Could Not Delete Event",
        message: result.error || "Please check your internet connection and try again.",
        confirmText: "OK",
        onConfirm: () => {},
      });
      return;
    }

    await fetchTodayEvents(true);
  };

  const containerClasses =
    variant === "home"
      ? "w-[280px] bg-white/20 dark:bg-black/30 backdrop-blur-xl border border-white/40 dark:border-white/10 rounded-[2rem] shadow-[0_8px_30px_rgb(0,0,0,0.08)] overflow-hidden transition-[translate,transform,background-color,border-color,box-shadow] duration-[800ms] ease-[cubic-bezier(0.4,0,0.2,1)]"
      : "w-full flex flex-col bg-white/70 dark:bg-[#1a1a1a]/80 backdrop-blur-sm border border-[#ebe8e2] dark:border-[#333] rounded-[28px] overflow-hidden shadow-[0_2px_16px_rgba(44,43,39,0.05)] transition-all duration-300";

  const headerClasses =
    variant === "home"
      ? "px-5 py-4 flex items-center justify-between text-[#3d3b33] dark:text-white shrink-0"
      : `px-5 md:px-8 py-5 flex items-center justify-between transition-colors duration-300 border-b shrink-0 ${
          !isCollapsed ? "border-[#f0ede8] dark:border-[#2a2a2a]" : "border-transparent"
        }`;

  return (
    <>
      <div className={`${containerClasses} ${className}`}>
        <div className={headerClasses}>
          <div className="flex items-center gap-2">
            <CalendarIcon size={variant === "home" ? 16 : 22} className={variant === "home" ? "text-[#3d3b33] dark:text-white" : "text-[#c2956e]"} />
            <h3
              className={`font-serif font-medium leading-none tracking-tight ${
                variant === "home" ? "text-lg mt-0.5" : "text-[22px] md:text-[26px] text-[#3d3b33] dark:text-[#f0f0f0]"
              }`}
            >
              {variant === "home" ? "Schedule" : "Today's Schedule"}
            </h3>
          </div>
          {variant === "tasks" && (
            <button
              onClick={() => setCalendarWidgetCollapsed(!calendarWidgetCollapsed)}
              className="p-1.5 -mr-1.5 text-[#b0ad9a] dark:text-[#7a7a7a] hover:bg-[#f0ede8] dark:hover:bg-[#2a2a2a] hover:text-[#3d3b33] dark:hover:text-white active:bg-gray-100 dark:active:bg-[#333] rounded-lg transition-colors"
            >
              {isCollapsed ? <ChevronDown size={20} /> : <ChevronUp size={20} />}
            </button>
          )}
        </div>

        <div className={`flex flex-col w-full transition-all duration-300 ease-in-out ${!isCollapsed ? "flex-1 opacity-100" : "h-0 opacity-0"}`}>
          <div className="flex-1 overflow-hidden w-full flex flex-col">
            <div
              ref={scrollRef}
              onWheel={handleUserScroll}
              onTouchMove={handleUserScroll}
              className={`relative flex flex-col flex-1 overflow-y-auto no-scrollbar scroll-smooth w-full ${
                variant === "home" ? "gap-2 px-4 pt-2 pb-4 max-h-[140px]" : "gap-3 px-5 md:px-8 pt-4 pb-5 max-h-[180px]"
              }`}
            >
              {loading ? (
                <div className="animate-pulse flex flex-col gap-3">
                  <div className="h-[60px] md:h-[64px] bg-black/10 dark:bg-white/10 rounded-xl w-full" />
                </div>
              ) : filteredEvents.length > 0 ? (
                filteredEvents.map((e) => {
                  const colorClass = EVENT_COLORS[e.color] || EVENT_COLORS["amber"];
                  const { startMs: evDisplayStartMs, endMs: evDisplayEndMs } = getEventDisplayBounds(e);
                  const isPast = evDisplayEndMs <= nowMs;
                  const isHappeningNow = evDisplayStartMs <= nowMs && nowMs < evDisplayEndMs;

                  const timeStr = e.is_all_day
                    ? "All-day"
                    : `${formatTimeStr(new Date(e.start_time))} - ${formatTimeStr(new Date(e.end_time))}`;

                  const activeBorder = isHappeningNow
                    ? "ring-1 ring-offset-1 ring-offset-transparent ring-[#c2956e] dark:ring-[#b0855f] z-10"
                    : "border border-black/5 dark:border-white/5";

                  return (
                    <div
                      key={e.id}
                      onClick={() => handleEventClick(e)}
                      className={`event-card flex items-center justify-between p-3 md:p-3.5 rounded-xl shadow-sm transition-all duration-300 ${
                        variant === "tasks" ? "cursor-pointer hover:scale-[1.02]" : ""
                      } ${variant === "home" ? "bg-white/60 dark:bg-black/40" : colorClass} ${
                        isPast ? "opacity-40 grayscale-[20%]" : "event-active opacity-100"
                      } ${isHappeningNow ? "event-happening-now" : ""} ${activeBorder}`}
                    >
                      <div className="flex flex-col min-w-0 pr-2">
                        <span className={`font-semibold text-sm truncate ${variant === "home" ? "text-[#3d3b33] dark:text-[#e0e0e0]" : ""}`}>
                          {renderHighlightedText(e.title)}
                        </span>
                        <span
                          className={`text-[10px] font-bold tracking-widest uppercase mt-0.5 ${
                            variant === "home" ? "text-[#c2956e] dark:text-[#d1a784]" : "opacity-80"
                          }`}
                        >
                          {timeStr}
                        </span>
                      </div>
                      {e.meeting_url && (
                        <button
                          onClick={(ev) => {
                            ev.stopPropagation();
                            window.open(e.meeting_url!, "_blank");
                          }}
                          className="shrink-0 bg-[#c2956e] text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 hover:bg-[#b0855f] shadow-sm transition-colors ml-2"
                        >
                          <Video size={12} /> Join
                        </button>
                      )}
                    </div>
                  );
                })
              ) : (
                <div
                  className={`flex-1 flex flex-col items-center justify-center min-h-[60px] md:min-h-[64px] text-center text-xs font-medium italic ${
                    variant === "home" ? "text-[#3d3b33]/60 dark:text-white/50" : "text-[#b0ad9a] dark:text-[#7a7a7a]"
                  }`}
                >
                  {searchQuery ? "No matching events found." : "No events scheduled today."}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <EventModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveEvent}
        onDelete={handleDeleteEvent}
        initialEvent={selectedEvent}
        defaultTitle={defaultModalTitle}
        showDayPreview={true}
        seedEvents={rawEvents}
      />
    </>
  );
}