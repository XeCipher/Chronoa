// frontend/components/calendar/CustomDateTimePicker.tsx
"use client";

import { useState, useRef, useEffect, useCallback, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import {
  format,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isSameDay,
  addMonths,
  subMonths,
  addMinutes,
  startOfDay,
  isBefore,
  isToday,
} from "date-fns";
import { ChevronLeft, ChevronRight, Calendar as CalIcon, Clock, X } from "lucide-react";
import { useUiStore } from "@/store/uiStore";
import {
  WEEKDAY_NARROW_LABELS,
  getMonthGridOffset,
  getOrderedWeekdayLabels,
} from "@/lib/calendarTime";

interface Props {
  value: Date;
  onChange: (date: Date) => void;
  isAllDay: boolean;
  label: string;
  minDate?: Date;
  align?: "left" | "right";
  showDurationChips?: boolean;
}

const HOUR_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MINUTE_OPTIONS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
const DURATION_PRESETS = [
  { label: "30m", minutes: 30 },
  { label: "45m", minutes: 45 },
  { label: "1h", minutes: 60 },
  { label: "1.5h", minutes: 90 },
  { label: "2h", minutes: 120 },
];

type ActivePanel = "date" | "time" | null;

function formatInputTime12(date: Date): string {
  const h = date.getHours() % 12 || 12;
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/**
 * Parses quick typed times such as "12", "930", "14:15", "1:30p", or "0:45".
 * Returns 24-hour { hours, minutes } or null if invalid.
 */
function parseTypedTime(
  raw: string,
  fallbackMeridiem: "AM" | "PM"
): { hours: number; minutes: number } | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  let explicitMeridiem: "AM" | "PM" | null = null;
  let core = trimmed;
  if (trimmed.endsWith("am") || trimmed.endsWith("a")) {
    explicitMeridiem = "AM";
    core = trimmed.replace(/am?$/, "").trim();
  } else if (trimmed.endsWith("pm") || trimmed.endsWith("p")) {
    explicitMeridiem = "PM";
    core = trimmed.replace(/pm?$/, "").trim();
  }

  let h = NaN;
  let m = 0;

  if (core.includes(":")) {
    const [hStr, mStr] = core.split(":");
    h = parseInt(hStr, 10);
    m = mStr === "" ? 0 : parseInt(mStr, 10);
  } else if (/^\d{1,2}$/.test(core)) {
    h = parseInt(core, 10);
    m = 0;
  } else if (/^\d{3,4}$/.test(core)) {
    const pad = core.padStart(4, "0");
    h = parseInt(pad.slice(0, 2), 10);
    m = parseInt(pad.slice(2, 4), 10);
  } else {
    return null;
  }

  if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m > 59) return null;

  if (h >= 13 && h <= 23 && !explicitMeridiem) {
    return { hours: h, minutes: m };
  }
  if (h === 0 && !explicitMeridiem) {
    return { hours: 0, minutes: m };
  }
  if (h < 1 || h > 12) return null;

  const meridiem = explicitMeridiem ?? fallbackMeridiem;
  let hour24 = h;
  if (meridiem === "PM" && h !== 12) hour24 += 12;
  if (meridiem === "AM" && h === 12) hour24 = 0;

  return { hours: hour24, minutes: m };
}

export default function CustomDateTimePicker({
  value,
  onChange,
  isAllDay,
  label,
  minDate,
  align = "right",
  showDurationChips = false,
}: Props) {
  const weekStartsOn = useUiStore((state) => state.weekStartsOn);

  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const [monthCursor, setMonthCursor] = useState(new Date(value));
  const [timeInput, setTimeInput] = useState(() => formatInputTime12(value));
  const [isMobile, setIsMobile] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [popoverCoords, setPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);

  const triggerRowRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);

  const isOpen = activePanel !== null;

  useEffect(() => {
    setMounted(true);
    const updateViewport = () => setIsMobile(window.innerWidth < 640);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  useEffect(() => {
    if (isAllDay && activePanel === "time") {
      setActivePanel(null);
    }
  }, [isAllDay, activePanel]);

  useEffect(() => {
    setTimeInput(formatInputTime12(value));
    if (!isOpen) {
      setMonthCursor(new Date(value));
    }
  }, [value, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setMonthCursor(new Date(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const computeDesktopPosition = useCallback(() => {
    const triggerEl = triggerRowRef.current;
    if (!triggerEl || !activePanel) return;

    const rect = triggerEl.getBoundingClientRect();
    const width = activePanel === "time" ? 276 : 272;
    const estHeight = activePanel === "time" ? (showDurationChips && minDate ? 375 : 325) : 320;
    const margin = 12;

    let left = align === "left" ? rect.left : rect.right - width;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let top = rect.bottom + 8;
    if (spaceBelow < estHeight && spaceAbove > spaceBelow) {
      top = Math.max(margin, rect.top - estHeight - 8);
    } else if (top + estHeight > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - estHeight - margin);
    }

    setPopoverCoords({ top, left, width });
  }, [activePanel, align, showDurationChips, minDate]);

  useLayoutEffect(() => {
    if (!isOpen || isMobile) return;
    computeDesktopPosition();
  }, [isOpen, isMobile, computeDesktopPosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRowRef.current?.contains(target)) return;
      if (portalRef.current?.contains(target)) return;
      setActivePanel(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setActivePanel(null);
      }
    };

    const handleViewportChange = () => {
      if (!isMobile) computeDesktopPosition();
    };

    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [isOpen, isMobile, computeDesktopPosition]);

  const currentHour12 = value.getHours() % 12 || 12;
  const currentMinute = value.getMinutes();
  const currentAmPm: "AM" | "PM" = value.getHours() >= 12 ? "PM" : "AM";

  const activeDurationMinutes =
    minDate && !isAllDay ? Math.round((value.getTime() - minDate.getTime()) / 60000) : null;

  const days = eachDayOfInterval({
    start: startOfMonth(monthCursor),
    end: endOfMonth(monthCursor),
  });
  const startOffset = getMonthGridOffset(
    monthCursor.getFullYear(),
    monthCursor.getMonth(),
    weekStartsOn
  );
  const calendarGrid = Array.from({ length: startOffset }, () => null).concat(days as any[]);
  const orderedWeekdays = getOrderedWeekdayLabels(WEEKDAY_NARROW_LABELS, weekStartsOn);

  const handleDaySelect = (day: Date) => {
    const newDate = new Date(value);
    newDate.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
    onChange(newDate);
    setActivePanel(null);
  };

  const applyHourMinuteAmPm = (h12: number, m: number, ap: "AM" | "PM") => {
    let h24 = h12;
    if (ap === "PM" && h12 !== 12) h24 += 12;
    if (ap === "AM" && h12 === 12) h24 = 0;

    const newDate = new Date(value);
    newDate.setHours(h24, m, 0, 0);
    onChange(newDate);
  };

  const commitTypedTime = () => {
    const parsed = parseTypedTime(timeInput, currentAmPm);
    if (!parsed) {
      setTimeInput(formatInputTime12(value));
      return false;
    }

    const newDate = new Date(value);
    newDate.setHours(parsed.hours, parsed.minutes, 0, 0);
    onChange(newDate);
    setTimeInput(formatInputTime12(newDate));
    return true;
  };

  const handlePresetDuration = (mins: number) => {
    if (!minDate) return;
    onChange(addMinutes(minDate, mins));
    setActivePanel(null);
  };

  const renderDateGrid = () => (
    <div className="space-y-3">
      <div className="flex justify-between items-center">
        <button
          type="button"
          onClick={() => setMonthCursor(subMonths(monthCursor, 1))}
          className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
        >
          <ChevronLeft size={16} />
        </button>
        <span className="text-[11px] font-bold text-[#3d3b33] dark:text-[#f0f0f0] uppercase tracking-widest">
          {format(monthCursor, "MMMM yyyy")}
        </span>
        <button
          type="button"
          onClick={() => setMonthCursor(addMonths(monthCursor, 1))}
          className="p-1.5 text-[#888] bg-[#f7f5f0] dark:bg-[#252525] rounded-lg hover:text-[#c2956e] transition-colors"
        >
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center">
        {orderedWeekdays.map((d, i) => (
          <span key={i} className="text-[9px] font-bold text-[#b0ad9a]">
            {d}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {calendarGrid.map((d, i) => {
          if (!d) return <div key={i} />;
          const isSelected = isSameDay(d, value);
          const isTodayDate = isToday(d);
          const isPast = Boolean(minDate && isBefore(d, startOfDay(minDate)));

          return (
            <button
              type="button"
              key={i}
              onClick={() => {
                if (!isPast) handleDaySelect(d);
              }}
              disabled={isPast}
              className={`h-8 sm:h-8 rounded-lg text-xs font-medium transition-colors ${
                isPast
                  ? "opacity-30 cursor-not-allowed text-[#b0ad9a]"
                  : isSelected
                  ? "bg-[#c2956e] text-white shadow-md font-bold"
                  : isTodayDate
                  ? "text-[#c2956e] bg-[#c2956e]/10 font-bold hover:bg-[#c2956e]/20"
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

  const renderTimeGrid = () => (
    <div className="space-y-3">
      {/* Direct typing input + instant AM / PM pill switch */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 flex items-center bg-[#f7f5f0] dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#3a3a3a] rounded-xl px-3 py-2 focus-within:border-[#c2956e] dark:focus-within:border-[#b0855f]">
          <Clock size={14} className="text-[#b0ad9a] mr-2 shrink-0" />
          <input
            ref={timeInputRef}
            type="text"
            inputMode="numeric"
            value={timeInput}
            placeholder="12:00"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTimeInput(e.target.value)}
            onBlur={commitTypedTime}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (commitTypedTime()) setActivePanel(null);
              }
            }}
            className="w-full bg-transparent text-sm font-bold text-[#3d3b33] dark:text-white outline-none tabular-nums"
          />
        </div>

        <div className="flex bg-[#ebe8e2]/80 dark:bg-[#252525] p-1 rounded-xl border border-[#e0ddd5] dark:border-[#3a3a3a] shrink-0">
          {(["AM", "PM"] as const).map((period) => (
            <button
              key={period}
              type="button"
              onClick={() => applyHourMinuteAmPm(currentHour12, currentMinute, period)}
              className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold tracking-wider transition-all ${
                currentAmPm === period
                  ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
                  : "text-[#888] hover:text-[#3d3b33] dark:hover:text-white"
              }`}
            >
              {period}
            </button>
          ))}
        </div>
      </div>

      {/* Quick duration chips when picking an end time */}
      {showDurationChips && minDate && (
        <div className="space-y-1.5">
          <span className="text-[9px] font-bold uppercase tracking-widest text-[#b0ad9a] ml-0.5 block">
            Duration
          </span>
          <div className="grid grid-cols-5 gap-1">
            {DURATION_PRESETS.map((preset) => {
              const isSelected = activeDurationMinutes === preset.minutes;
              return (
                <button
                  key={preset.minutes}
                  type="button"
                  onClick={() => handlePresetDuration(preset.minutes)}
                  className={`py-1.5 rounded-lg text-[10px] font-bold transition-colors border ${
                    isSelected
                      ? "bg-[#c2956e] border-[#c2956e] text-white shadow-sm"
                      : "bg-[#f7f5f0] dark:bg-[#252525] border-[#e0ddd5] dark:border-[#333] text-[#3d3b33] dark:text-[#e0e0e0] hover:border-[#c2956e]/50"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* All 12 hours visible at once — 1 tap from any hour to any hour */}
      <div className="space-y-1.5">
        <span className="text-[9px] font-bold uppercase tracking-widest text-[#b0ad9a] ml-0.5 block">
          Hour
        </span>
        <div className="grid grid-cols-6 sm:grid-cols-6 gap-1">
          {HOUR_OPTIONS.map((h) => {
            const isSelected = currentHour12 === h;
            return (
              <button
                key={h}
                type="button"
                onClick={() => applyHourMinuteAmPm(h, currentMinute, currentAmPm)}
                className={`h-9 sm:h-8 rounded-lg text-xs font-semibold tabular-nums transition-all ${
                  isSelected
                    ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm font-bold"
                    : "bg-[#f7f5f0] dark:bg-[#252525] text-[#3d3b33] dark:text-[#e0e0e0] hover:bg-[#ebe8e2] dark:hover:bg-[#333]"
                }`}
              >
                {h}
              </button>
            );
          })}
        </div>
      </div>

      {/* All 5-minute increments visible at once — 1 tap */}
      <div className="space-y-1.5">
        <span className="text-[9px] font-bold uppercase tracking-widest text-[#b0ad9a] ml-0.5 block">
          Minute
        </span>
        <div className="grid grid-cols-4 gap-1">
          {MINUTE_OPTIONS.map((m) => {
            const isSelected = currentMinute === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => applyHourMinuteAmPm(currentHour12, m, currentAmPm)}
                className={`h-9 sm:h-8 rounded-lg text-xs font-semibold tabular-nums transition-all ${
                  isSelected
                    ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm font-bold"
                    : "bg-[#f7f5f0] dark:bg-[#252525] text-[#3d3b33] dark:text-[#e0e0e0] hover:bg-[#ebe8e2] dark:hover:bg-[#333]"
                }`}
              >
                :{String(m).padStart(2, "0")}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const renderPortalOverlay = () => {
    if (!mounted || !isOpen) return null;

    // Mobile centered sheet (never clipped by modal scrolling)
    if (isMobile) {
      return createPortal(
        <div
          className="fixed inset-0 z-[700] flex items-center justify-center px-4 bg-black/45 dark:bg-black/65 backdrop-blur-sm animate-fade-in"
          onClick={() => setActivePanel(null)}
        >
          <div
            ref={portalRef}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[340px] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.75rem] shadow-2xl p-4 space-y-4 animate-fade-up"
          >
            <div className="flex items-center justify-between gap-2">
              {!isAllDay ? (
                <div className="flex flex-1 bg-[#ebe8e2]/60 dark:bg-[#252525] p-1 rounded-full border border-[#e0ddd5] dark:border-[#333]">
                  {(["date", "time"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActivePanel(tab)}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-widest transition-all ${
                        activePanel === tab
                          ? "bg-white dark:bg-[#333] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                          : "text-[#888]"
                      }`}
                    >
                      {tab === "date" ? <CalIcon size={12} /> : <Clock size={12} />}
                      {tab}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-[11px] font-bold uppercase tracking-widest text-[#888] ml-1">
                  {label} Date
                </span>
              )}

              <button
                type="button"
                onClick={() => setActivePanel(null)}
                aria-label="Close picker"
                className="p-2 rounded-full bg-[#f7f5f0] dark:bg-[#252525] text-[#888]"
              >
                <X size={15} />
              </button>
            </div>

            {activePanel === "time" && !isAllDay ? renderTimeGrid() : renderDateGrid()}

            <button
              type="button"
              onClick={() => setActivePanel(null)}
              className="w-full py-2.5 rounded-xl bg-[#c2956e] dark:bg-[#b0855f] text-white text-[11px] font-bold uppercase tracking-widest shadow-sm"
            >
              Done
            </button>
          </div>
        </div>,
        document.body
      );
    }

    // Desktop viewport-clamped portal popover
    if (!popoverCoords) return null;

    return createPortal(
      <div
        ref={portalRef}
        style={{
          top: `${popoverCoords.top}px`,
          left: `${popoverCoords.left}px`,
          width: `${popoverCoords.width}px`,
        }}
        className="fixed z-[700] bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[1.5rem] shadow-2xl p-4 animate-fade-up"
      >
        {activePanel === "time" && !isAllDay ? renderTimeGrid() : renderDateGrid()}
      </div>,
      document.body
    );
  };

  return (
    <div className="relative flex-1 flex flex-col gap-1.5 min-w-0">
      <span className="text-[10px] font-bold uppercase tracking-widest text-[#888] ml-1">{label}</span>

      <div ref={triggerRowRef} className="flex items-stretch gap-1.5 w-full min-w-0">
        <button
          type="button"
          onClick={() => setActivePanel((prev) => (prev === "date" ? null : "date"))}
          className={`flex-1 min-w-0 flex items-center bg-white dark:bg-[#252525] border rounded-2xl px-3.5 py-3 text-sm text-[#3d3b33] dark:text-white transition-colors shadow-sm ${
            activePanel === "date"
              ? "border-[#c2956e] dark:border-[#b0855f] ring-1 ring-[#c2956e]/30"
              : "border-[#e0ddd5] dark:border-[#333] hover:border-[#c2956e]/50"
          }`}
        >
          <CalIcon size={15} className="text-[#b0ad9a] mr-2 shrink-0" />
          <span className="font-medium truncate">
            {format(value, isAllDay ? "MMM d, yyyy" : "MMM d, yyyy")}
          </span>
        </button>

        {!isAllDay && (
          <button
            type="button"
            onClick={() => setActivePanel((prev) => (prev === "time" ? null : "time"))}
            className={`shrink-0 flex items-center justify-center bg-white dark:bg-[#252525] border rounded-2xl px-3 py-3 text-sm text-[#3d3b33] dark:text-white transition-colors shadow-sm tabular-nums ${
              activePanel === "time"
                ? "border-[#c2956e] dark:border-[#b0855f] ring-1 ring-[#c2956e]/30"
                : "border-[#e0ddd5] dark:border-[#333] hover:border-[#c2956e]/50"
            }`}
          >
            <Clock size={14} className="text-[#b0ad9a] mr-1.5 shrink-0" />
            <span className="font-semibold whitespace-nowrap">{format(value, "h:mm a")}</span>
          </button>
        )}
      </div>

      {renderPortalOverlay()}
    </div>
  );
}