// frontend/components/calendar/MonthView.tsx
"use client";

import { useMemo, useEffect, useState, useRef, useCallback } from "react";
import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  format,
  isSameMonth,
  isSameDay,
  isToday,
  startOfDay,
  endOfDay,
  addDays,
  addHours,
  differenceInCalendarDays,
} from "date-fns";
import { CalendarEvent } from "@/types/app.types";
import {
  WEEKDAY_SHORT_LABELS,
  getAllDayDateRange,
  getEventLocalDayRange,
  getOrderedWeekdayLabels,
  type WeekStartDay,
} from "@/lib/calendarTime";
import { getEventDisplayBounds, useScheduleClock } from "@/lib/useScheduleClock";
import { MapPin, Video } from "lucide-react";

interface Props {
  currentDate: Date;
  events: CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
  onDayClick: (date: Date) => void;
  onEventMove?: (event: CalendarEvent, newStart: Date, newEnd: Date, newIsAllDay?: boolean) => void;
  eventColors: Record<string, string>;
  selectedDate: Date;
  isMobile: boolean;
  openAddModal: (start: Date, end?: Date) => void;
  weekStartsOn?: WeekStartDay;
}

const formatEventTime = (d: Date) => (d.getMinutes() === 0 ? format(d, "h a") : format(d, "h:mm a"));

const DOT_COLORS: Record<string, string> = {
  amber: "bg-[#c2956e] dark:bg-[#b0855f]",
  blue: "bg-blue-500 dark:bg-blue-400",
  purple: "bg-purple-500 dark:bg-purple-400",
  rose: "bg-rose-500 dark:bg-rose-400",
  emerald: "bg-emerald-500 dark:bg-emerald-400",
  sage: "bg-[#7ca982] dark:bg-[#6a9a70]",
};

const PILL_ACCENTS: Record<string, string> = {
  amber: "border-l-[#c2956e] dark:border-l-[#d1a784]",
  blue: "border-l-blue-500 dark:border-l-blue-400",
  purple: "border-l-purple-500 dark:border-l-purple-400",
  rose: "border-l-rose-500 dark:border-l-rose-400",
  emerald: "border-l-emerald-500 dark:border-l-emerald-400",
  sage: "border-l-[#7ca982] dark:border-l-[#8cbd92]",
};

export default function MonthView({
  currentDate,
  events,
  onEventClick,
  onDayClick,
  onEventMove,
  eventColors,
  selectedDate,
  isMobile: isMobileProp,
  openAddModal,
  weekStartsOn = 0,
}: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const rightPanelScrollRef = useRef<HTMLDivElement>(null);
  const scrollTimeout = useRef<NodeJS.Timeout | null>(null);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const [dragOverDayIdx, setDragOverDayIdx] = useState<number | null>(null);
  const [draggedEvent, setDraggedEvent] = useState<CalendarEvent | null>(null);
  const [slotCapacities, setSlotCapacities] = useState<{ maxFitAll: number; maxWithMore: number }>({
    maxFitAll: 3,
    maxWithMore: 2,
  });

  const [isMobile, setIsMobile] = useState(isMobileProp);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 1024);
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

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

  const days = useMemo(() => {
    const monthStart = startOfMonth(currentDate);
    const startDate = startOfWeek(monthStart, { weekStartsOn });
    const endDate = endOfWeek(endOfMonth(currentDate), { weekStartsOn });
    return eachDayOfInterval({ start: startDate, end: endDate });
  }, [currentDate, weekStartsOn]);

  const orderedWeekdays = useMemo(
    () => getOrderedWeekdayLabels(WEEKDAY_SHORT_LABELS, weekStartsOn),
    [weekStartsOn]
  );

  const rowsCount = days.length / 7;

  // Measure the actual day-cell height so overflowing events transition cleanly into "+N more" without clipping
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;

    const updateCapacity = () => {
      const gridHeight = el.clientHeight;
      if (!gridHeight || rowsCount <= 0) return;

      const cellHeight = (gridHeight - (rowsCount - 1)) / rowsCount;
      // Vertical cell padding (16px) + date row and margin (32px) + 2px buffer
      const availableHeight = Math.max(0, cellHeight - 50);

      const eventSlotHeight = 20;
      const gapHeight = 4;
      const moreRowHeight = 18;

      const maxFitAll = Math.max(0, Math.floor((availableHeight + gapHeight) / (eventSlotHeight + gapHeight)));
      const maxWithMore = Math.max(0, Math.floor((availableHeight - moreRowHeight) / (eventSlotHeight + gapHeight)));

      setSlotCapacities((prev) =>
        prev.maxFitAll === maxFitAll && prev.maxWithMore === maxWithMore
          ? prev
          : { maxFitAll, maxWithMore }
      );
    };

    updateCapacity();
    const observer = new ResizeObserver(updateCapacity);
    observer.observe(el);
    return () => observer.disconnect();
  }, [rowsCount]);

  const getEventsForDay = useCallback(
    (date: Date) => {
      const dStr = format(date, "yyyy-MM-dd");
      return events
        .filter((e) => {
          const { startStr, endStr } = getEventLocalDayRange(e);
          return dStr >= startStr && dStr <= endStr;
        })
        .sort((a, b) => {
          const aStart = a.is_all_day ? getEventLocalDayRange(a).startDay.getTime() : new Date(a.start_time).getTime();
          const bStart = b.is_all_day ? getEventLocalDayRange(b).startDay.getTime() : new Date(b.start_time).getTime();
          return aStart - bStart;
        });
    },
    [events]
  );

  const selectedDayEvents = useMemo(
    () => getEventsForDay(selectedDate),
    [getEventsForDay, selectedDate]
  );

  const nowMs = useScheduleClock(selectedDayEvents);
  const nowDate = useMemo(() => new Date(nowMs), [nowMs]);
  const isSelectedToday = isSameDay(selectedDate, nowDate);

  const firstActiveOrUpcomingIndex = useMemo(() => {
    if (!isSelectedToday) return -1;
    // Skip all-day items when timed events exist so we still scroll down to what's up next
    const timedIdx = selectedDayEvents.findIndex(
      (e) => !e.is_all_day && getEventDisplayBounds(e).endMs > nowMs
    );
    if (timedIdx !== -1 || selectedDayEvents.some((e) => !e.is_all_day)) {
      return timedIdx;
    }
    return selectedDayEvents.findIndex((e) => getEventDisplayBounds(e).endMs > nowMs);
  }, [selectedDayEvents, isSelectedToday, nowMs]);

  useEffect(() => {
    if (isUserScrolling || !isSelectedToday) return;

    const timer = setTimeout(() => {
      if (selectedDayEvents.length > 0 && rightPanelScrollRef.current) {
        const container = rightPanelScrollRef.current;

        if (firstActiveOrUpcomingIndex !== -1) {
          const eventNodes = container.querySelectorAll(".month-event-card");
          let offsetTop = 0;
          if (firstActiveOrUpcomingIndex > 0 && eventNodes[firstActiveOrUpcomingIndex - 1]) {
            // Keep the bottom half of the last past event peeking above so it's clear earlier items exist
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
  }, [selectedDate, selectedDayEvents, isSelectedToday, firstActiveOrUpcomingIndex, isUserScrolling]);

  const clearDragState = () => {
    setDragOverDayIdx(null);
    setDraggedEvent(null);
  };

  const handleCellDoubleClick = (day: Date) => {
    if (isMobile) return;
    const start = new Date(day);
    if (isToday(day)) {
      const now = new Date();
      start.setHours(Math.min(22, now.getHours() + 1), 0, 0, 0);
    } else {
      start.setHours(9, 0, 0, 0);
    }
    openAddModal(start, addHours(start, 1));
  };

  return (
    <div
      className={`flex flex-col lg:flex-row gap-4 h-full w-full overflow-y-auto lg:overflow-hidden no-scrollbar ${
        isMobile ? "pb-[calc(6.125rem+1rem+env(safe-area-inset-bottom))]" : ""
      }`}
    >
      <div
        className={`flex flex-col bg-white dark:bg-[#1a1a1a] rounded-[2rem] border border-[#e0ddd5] dark:border-[#333] shadow-sm overflow-hidden shrink-0 lg:flex-1 ${
          isMobile ? "h-[50vh] min-h-[350px]" : "h-full min-h-0"
        }`}
      >
        <div className="flex flex-col h-full w-full">
          <div className="grid grid-cols-7 border-b border-[#e0ddd5] dark:border-[#333] bg-[#f7f5f0]/50 dark:bg-[#222]/50 shrink-0 w-full">
            {orderedWeekdays.map((day) => (
              <div
                key={day}
                className="py-2 md:py-3 text-center text-[9px] md:text-[10px] font-bold uppercase tracking-widest text-[#b0ad9a] dark:text-[#7a7a7a]"
              >
                {isMobile ? day.charAt(0) : day}
              </div>
            ))}
          </div>

          <div
            ref={gridRef}
            className="flex-1 grid grid-cols-7 bg-[#e0ddd5] dark:bg-[#333] gap-px min-h-0 w-full"
            style={{ gridTemplateRows: `repeat(${rowsCount}, minmax(0, 1fr))` }}
          >
            {days.map((day, i) => {
              const dayEvents = getEventsForDay(day);
              const isCurrMonth = isSameMonth(day, currentDate);
              const isTodayDate = isSameDay(day, nowDate);
              const isSelected = isSameDay(day, selectedDate);
              const isDropActive = dragOverDayIdx === i;

              const fitsAll = dayEvents.length <= slotCapacities.maxFitAll;
              const visibleEvents = fitsAll ? dayEvents : dayEvents.slice(0, slotCapacities.maxWithMore);
              const hiddenEvents = fitsAll ? [] : dayEvents.slice(slotCapacities.maxWithMore);
              const extraCount = hiddenEvents.length;
              const hiddenColors = Array.from(new Set(hiddenEvents.map((e) => e.color))).slice(0, 3);

              return (
                <div
                  key={i}
                  onClick={() => onDayClick(day)}
                  onDoubleClick={() => handleCellDoubleClick(day)}
                  onDragOver={(e) => {
                    if (onEventMove) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverDayIdx !== i) setDragOverDayIdx(i);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragOverDayIdx((prev) => (prev === i ? null : prev));
                    }
                  }}
                  onDrop={(e) => {
                    clearDragState();
                    if (!onEventMove) return;
                    e.preventDefault();

                    const eventId = e.dataTransfer.getData("text/plain");
                    const sourceDayStr = e.dataTransfer.getData("sourceDay");
                    const ev = events.find((x) => x.id === eventId);
                    if (!ev || ev.is_readonly) return;

                    if (ev.is_all_day) {
                      const { startDay, endDay } = getAllDayDateRange(ev.start_time, ev.end_time);
                      const sourceDate = sourceDayStr ? new Date(`${sourceDayStr}T00:00:00`) : startDay;
                      const dayDiff = differenceInCalendarDays(startOfDay(day), startOfDay(sourceDate));
                      if (dayDiff === 0) return;

                      const newStart = startOfDay(addDays(startDay, dayDiff));
                      const newEnd = endOfDay(addDays(endDay, dayDiff));
                      onEventMove(ev, newStart, newEnd, true);
                    } else {
                      const sourceDate = sourceDayStr
                        ? new Date(`${sourceDayStr}T00:00:00`)
                        : startOfDay(new Date(ev.start_time));
                      const dayDiff = differenceInCalendarDays(startOfDay(day), startOfDay(sourceDate));
                      if (dayDiff === 0) return;

                      const newStart = addDays(new Date(ev.start_time), dayDiff);
                      const newEnd = addDays(new Date(ev.end_time), dayDiff);
                      onEventMove(ev, newStart, newEnd, false);
                    }
                  }}
                  className={`bg-white dark:bg-[#1a1a1a] p-1 md:p-2 flex flex-col gap-1 transition-colors cursor-pointer hover:bg-[#fdfbf7] dark:hover:bg-[#222] relative ${
                    i === days.length - 7 || i === days.length - 1 ? "overflow-visible" : "overflow-hidden"
                  } ${!isCurrMonth ? "opacity-40 bg-gray-50 dark:bg-[#161616]" : ""}`}
                >
                  {isSelected &&
                    (() => {
                      const isBottomLeft = i === days.length - 7;
                      const isBottomRight = i === days.length - 1;
                      const cornerClass = [
                        isBottomLeft ? "rounded-bl-[2rem]" : "",
                        isBottomRight ? "rounded-br-[2rem]" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      return (
                        <div
                          className={`absolute inset-0 bg-[#c2956e]/10 dark:bg-[#b0855f]/15 border-[1.5px] md:border-2 border-[#c2956e] dark:border-[#b0855f] z-0 pointer-events-none ${cornerClass}`}
                        />
                      );
                    })()}

                  {isDropActive && (
                    <div className="absolute inset-0 bg-[#c2956e]/15 dark:bg-[#b0855f]/20 ring-2 ring-inset ring-[#c2956e]/70 dark:ring-[#d1a784]/70 z-20 pointer-events-none flex items-end justify-center p-1">
                      <span className="hidden lg:inline-flex px-2 py-0.5 rounded-md bg-[#3d3b33] dark:bg-[#f0f0f0] text-white dark:text-[#141414] text-[9px] font-bold tracking-tight shadow-md truncate max-w-full">
                        {draggedEvent
                          ? draggedEvent.is_all_day
                            ? `Move to ${format(day, "MMM d")}`
                            : `${format(day, "MMM d")} · ${formatEventTime(new Date(draggedEvent.start_time))}`
                          : `Drop · ${format(day, "MMM d")}`}
                      </span>
                    </div>
                  )}

                  <div className="flex justify-between items-start mb-0.5 md:mb-1 relative z-10 shrink-0">
                    <span
                      className={`flex items-center justify-center w-5 h-5 md:w-7 md:h-7 rounded-full text-[10px] md:text-sm font-medium ${
                        isTodayDate && !isSelected
                          ? "text-[#c2956e] font-bold"
                          : isSelected && isTodayDate
                          ? "bg-[#c2956e] text-white shadow-md"
                          : "text-[#3d3b33] dark:text-[#e0e0e0]"
                      }`}
                    >
                      {format(day, "d")}
                    </span>

                    <div className="hidden lg:flex flex-wrap gap-1 max-w-[40px] justify-end mt-1">
                      {Array.from(new Set(dayEvents.map((e) => e.color))).map((color, idx) => (
                        <div key={idx} className={`w-1.5 h-1.5 rounded-full ${DOT_COLORS[color] || DOT_COLORS["amber"]}`} />
                      ))}
                    </div>
                  </div>

                  <div className="hidden lg:flex flex-col gap-1 flex-1 min-h-0 overflow-hidden relative z-10">
                    {visibleEvents.map((event) => {
                      const { startStr, endStr } = getEventLocalDayRange(event);
                      const dayStr = format(day, "yyyy-MM-dd");
                      const isStart = startStr === dayStr;
                      const isEnd = endStr === dayStr;
                      const colorClasses = eventColors[event.color] || eventColors["amber"];
                      const accentBar = PILL_ACCENTS[event.color] || PILL_ACCENTS.amber;

                      const durationMins =
                        (new Date(event.end_time).getTime() - new Date(event.start_time).getTime()) / 60000;
                      const showTime = durationMins >= 45;
                      const canDrag = !event.is_readonly && Boolean(onEventMove);
                      const isBeingDragged = draggedEvent?.id === event.id;

                      return (
                        <div
                          key={event.id}
                          draggable={canDrag}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDayClick(day);
                            onEventClick(event);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onDragStart={(e) => {
                            if (!canDrag) return;
                            e.stopPropagation();
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", event.id);
                            e.dataTransfer.setData("sourceDay", dayStr);
                            setDraggedEvent(event);
                          }}
                          onDragEnd={clearDragState}
                          className={`px-1.5 py-0.5 text-[10px] leading-[14px] font-semibold flex items-center border border-transparent shadow-sm shrink-0 transition-opacity ${
                            canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                          } ${isBeingDragged ? "opacity-35" : "opacity-100 hover:brightness-95 dark:hover:brightness-110"} ${colorClasses} ${
                            isStart ? `rounded-md border-l-[3px] ${accentBar}` : "rounded-none border-l-0"
                          } ${isEnd ? "rounded-md" : "rounded-none border-r-0"}`}
                        >
                          <div className="flex-1 truncate min-w-0 pr-1">{event.title}</div>
                          {!event.is_all_day && showTime && (
                            <div className="opacity-75 text-[8px] font-bold tracking-wider shrink-0 hidden md:block text-right">
                              <span>{formatEventTime(new Date(event.start_time))}</span>
                              <span className="hidden xl:inline"> - {formatEventTime(new Date(event.end_time))}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {extraCount > 0 && (
                      <div className="px-1.5 py-0.5 text-[10px] leading-[12px] font-semibold text-[#888] dark:text-[#999] flex items-center gap-1.5 shrink-0 pointer-events-none select-none">
                        <div className="flex items-center -space-x-0.5 shrink-0">
                          {hiddenColors.map((color, idx) => (
                            <span
                              key={idx}
                              className={`w-1.5 h-1.5 rounded-full ring-1 ring-white dark:ring-[#1a1a1a] ${
                                DOT_COLORS[color] || DOT_COLORS["amber"]
                              }`}
                            />
                          ))}
                        </div>
                        <span className="truncate">
                          {visibleEvents.length === 0
                            ? `${extraCount} ${extraCount === 1 ? "event" : "events"}`
                            : `+${extraCount} more`}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="lg:hidden flex items-center gap-1 justify-start mt-auto relative z-10 mb-0.5 ml-0.5 pointer-events-none">
                    {dayEvents.slice(0, 4).map((e, idx) => (
                      <div key={idx} className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_COLORS[e.color] || DOT_COLORS["amber"]}`} />
                    ))}
                    {dayEvents.length > 4 && (
                      <span className="text-[8px] font-bold text-[#888] dark:text-[#999] leading-none">
                        +{dayEvents.length - 4}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div
        className={`shrink-0 lg:w-80 bg-white dark:bg-[#1a1a1a] rounded-[2rem] border border-[#e0ddd5] dark:border-[#333] shadow-sm flex flex-col animate-fade-in overflow-hidden ${
          isMobile ? "flex-1 min-h-[400px]" : "h-full"
        }`}
      >
        <div className="flex items-center justify-between p-4 md:p-5 border-b border-[#e0ddd5] dark:border-[#2a2a2a] bg-[#f7f5f0]/30 dark:bg-[#222]/30 shrink-0">
          <div>
            <div className="text-[10px] font-bold text-[#b0ad9a] dark:text-[#7a7a7a] uppercase tracking-widest mb-0.5">
              {format(selectedDate, "EEEE")}
            </div>
            <div className="font-serif text-2xl text-[#3d3b33] dark:text-white leading-none">
              {format(selectedDate, "MMMM d")}
            </div>
          </div>
        </div>

        <div
          ref={rightPanelScrollRef}
          onWheel={handleUserScroll}
          onTouchMove={handleUserScroll}
          className="relative flex-1 overflow-y-auto no-scrollbar p-3 md:p-4 space-y-2"
        >
          {selectedDayEvents.length > 0 ? (
            selectedDayEvents.map((e) => {
              const { startMs: evStartMs, endMs: evEndMs } = getEventDisplayBounds(e);
              const isPast = isSelectedToday && evEndMs <= nowMs;
              const isHappeningNow = isSelectedToday && evStartMs <= nowMs && nowMs < evEndMs;

              const activeBorder = isHappeningNow
                ? "ring-1 ring-offset-1 ring-offset-transparent ring-[#c2956e] dark:ring-[#b0855f]"
                : "border border-[#e0ddd5] dark:border-[#333]";
              const accentBar = PILL_ACCENTS[e.color] || PILL_ACCENTS.amber;
              const isBeingDragged = draggedEvent?.id === e.id;
              const dimClass = isBeingDragged ? "opacity-35" : isPast ? "opacity-40 grayscale-[20%]" : "opacity-100";
              const canDrag = !e.is_readonly && Boolean(onEventMove);

              return (
                <div
                  key={e.id}
                  draggable={canDrag}
                  onDragStart={(ev) => {
                    if (!canDrag) return;
                    ev.stopPropagation();
                    ev.dataTransfer.effectAllowed = "move";
                    ev.dataTransfer.setData("text/plain", e.id);
                    ev.dataTransfer.setData("sourceDay", format(selectedDate, "yyyy-MM-dd"));
                    setDraggedEvent(e);
                  }}
                  onDragEnd={clearDragState}
                  onClick={() => onEventClick(e)}
                  className={`month-event-card px-4 py-3 rounded-[1rem] border-l-[3px] ${accentBar} ${
                    canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                  } hover:scale-[1.02] transition-all shadow-sm flex justify-between items-center ${
                    eventColors[e.color] || eventColors["amber"]
                  } ${activeBorder} ${dimClass}`}
                >
                  <div className="flex flex-col min-w-0 pr-2">
                    <div className="text-sm font-bold truncate leading-tight flex items-center gap-1.5">{e.title}</div>
                    <div className="text-[10px] opacity-80 mt-1 uppercase tracking-wider font-semibold flex items-center gap-2">
                      {e.is_all_day && "All-day"}
                      {!e.is_all_day &&
                        `${formatEventTime(new Date(e.start_time))} - ${formatEventTime(new Date(e.end_time))}`}
                      {e.location && (
                        <span className="flex items-center gap-0.5">
                          <MapPin size={10} /> {e.location}
                        </span>
                      )}
                    </div>
                  </div>

                  {e.meeting_url && (
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (e.meeting_url) window.open(e.meeting_url, "_blank");
                      }}
                      className="bg-[#c2956e] text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider flex items-center w-max gap-1.5 transition-colors hover:bg-[#b0855f] shadow-sm shrink-0"
                    >
                      <Video size={12} /> Join
                    </button>
                  )}
                </div>
              );
            })
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-[#b0ad9a] dark:text-[#7a7a7a] italic text-xs gap-2 opacity-70">
              <span>No events for this day.</span>
            </div>
          )}
        </div>
      </div>

      {isMobile && <div className="h-[calc(env(safe-area-inset-bottom))] w-full shrink-0 lg:hidden pointer-events-none" />}
    </div>
  );
}