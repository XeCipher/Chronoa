// frontend/components/calendar/EventModal.tsx
"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { addDays, differenceInCalendarDays, format, isToday, startOfDay, endOfDay } from "date-fns";
import {
  X,
  Calendar as CalendarIcon,
  AlignLeft,
  Palette,
  Trash2,
  CheckCircle2,
  Repeat,
  MapPin,
  Video,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
} from "lucide-react";
import { CalendarEvent } from "@/types/app.types";
import { getAllDayDateRange, getVisualEventEnd } from "@/lib/calendarTime";
import {
  expandRecurringEvents,
  fetchCalendarEventsForRange,
  getActiveCalendarUserId,
  getBaseRepeatPattern,
} from "@/lib/calendarRecurrence";
import { useUiStore } from "@/store/uiStore";
import { supabase } from "@/lib/supabase";
import CustomDateTimePicker from "./CustomDateTimePicker";
import TimeGridCalendar, {
  DraftPreviewEvent,
  formatTimeRange,
  getTimedOverlaps,
} from "./TimeGridCalendar";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSave: (event: Partial<CalendarEvent>, updateMode: "this" | "future", originalEventObj?: CalendarEvent | null) => void;
  onDelete?: (event: CalendarEvent, deleteMode: "this" | "future") => void;
  initialEvent?: CalendarEvent | null;
  dragTimeRange?: { start: Date; end: Date } | null;
  defaultBaseDate?: Date | null;
  defaultTitle?: string;
  showDayPreview?: boolean;
  seedEvents?: CalendarEvent[];
}

interface SavedTimedRange {
  startHours: number;
  startMinutes: number;
  startSeconds: number;
  startMs: number;
  endDayOffset: number;
  endHours: number;
  endMinutes: number;
  endSeconds: number;
  endMs: number;
}

const snapshotTimedRange = (start: Date, end: Date): SavedTimedRange => ({
  startHours: start.getHours(),
  startMinutes: start.getMinutes(),
  startSeconds: start.getSeconds(),
  startMs: start.getMilliseconds(),
  endDayOffset: Math.max(0, differenceInCalendarDays(startOfDay(end), startOfDay(start))),
  endHours: end.getHours(),
  endMinutes: end.getMinutes(),
  endSeconds: end.getSeconds(),
  endMs: end.getMilliseconds(),
});

const PREVIEW_EVENT_COLORS: Record<string, string> = {
  amber: "bg-[#c2956e]/20 dark:bg-[#c2956e]/20 text-[#9e7653] dark:text-[#d1a784] border-[#c2956e]/30",
  blue: "bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800",
  purple: "bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800",
  rose: "bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800",
  emerald: "bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800",
  sage: "bg-[#7ca982]/20 dark:bg-[#7ca982]/20 text-[#5a8060] dark:text-[#8cbd92] border-[#7ca982]/30",
};

const COLORS = [
  { id: "amber", label: "Amber", colorClass: "bg-[#c2956e]" },
  { id: "blue", label: "Blue", colorClass: "bg-blue-500" },
  { id: "purple", label: "Purple", colorClass: "bg-purple-500" },
  { id: "rose", label: "Rose", colorClass: "bg-rose-500" },
  { id: "emerald", label: "Emerald", colorClass: "bg-emerald-500" },
  { id: "sage", label: "Sage", colorClass: "bg-[#7ca982]" },
];

const REPEAT_OPTIONS = [
  { id: "none", label: "Does not repeat" },
  { id: "daily", label: "Every Day" },
  { id: "weekly", label: "Every Week" },
  { id: "monthly", label: "Every Month" },
  { id: "yearly", label: "Every Year" },
  { id: "custom", label: "Custom Days..." },
];

const DAYS_OF_WEEK = [
  { id: 0, label: "S" },
  { id: 1, label: "M" },
  { id: 2, label: "T" },
  { id: 3, label: "W" },
  { id: 4, label: "T" },
  { id: 5, label: "F" },
  { id: 6, label: "S" },
];

const getEventRecencyMs = (event: CalendarEvent, endOfTodayMs: number): number => {
  const startMs = new Date(event.start_time).getTime() || 0;
  const createdMs = new Date(event.created_at).getTime() || 0;
  const updatedMs = new Date(event.updated_at || event.created_at).getTime() || createdMs;

  // External ICS feeds stamp created_at/updated_at on sync rather than when the event happened
  if (event.is_readonly) {
    return startMs <= endOfTodayMs ? startMs : 0;
  }

  // Recurring rules rank by last edit time
  if (event.series_id) {
    return updatedMs;
  }

  const wasEdited = updatedMs - createdMs > 5000;
  if (wasEdited) {
    return startMs <= endOfTodayMs ? Math.max(startMs, updatedMs) : updatedMs;
  }

  // Upcoming standalone events rank by when the user created them
  if (startMs > endOfTodayMs) {
    return createdMs;
  }

  // Backfilled past entries (>2 days old when created) rank by their actual calendar date
  if (createdMs - startMs > 2 * 24 * 60 * 60 * 1000) {
    return startMs;
  }

  return Math.max(startMs, createdMs);
};

const compareCalendarEvents = (a: CalendarEvent, b: CalendarEvent, endOfTodayMs: number): number => {
  const recencyA = getEventRecencyMs(a, endOfTodayMs);
  const recencyB = getEventRecencyMs(b, endOfTodayMs);
  if (recencyB !== recencyA) {
    return recencyB - recencyA;
  }

  if (Boolean(a.is_readonly) !== Boolean(b.is_readonly)) {
    return a.is_readonly ? 1 : -1;
  }

  const startA = new Date(a.start_time).getTime() || 0;
  const startB = new Date(b.start_time).getTime() || 0;
  const aIsPastOrToday = startA <= endOfTodayMs;
  const bIsPastOrToday = startB <= endOfTodayMs;

  if (aIsPastOrToday !== bIsPastOrToday) {
    return aIsPastOrToday ? -1 : 1;
  }

  if (aIsPastOrToday && bIsPastOrToday) {
    if (startB !== startA) return startB - startA;
  } else {
    if (startA !== startB) return startA - startB;
  }

  const detailScore = (e: CalendarEvent) =>
    (e.meeting_url ? 4 : 0) + (e.location ? 2 : 0) + (e.description ? 1 : 0);
  return detailScore(b) - detailScore(a);
};

export default function EventModal({
  isOpen,
  onClose,
  onSave,
  onDelete,
  initialEvent,
  dragTimeRange,
  defaultBaseDate,
  defaultTitle,
  showDayPreview = true,
  seedEvents,
}: Props) {
  const { showConfirmDialog } = useUiStore();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [meetingUrl, setMeetingUrl] = useState("");
  const [isAllDay, setIsAllDay] = useState(false);
  const [startTime, setStartTime] = useState(new Date());
  const [endTime, setEndTime] = useState(new Date());
  const [color, setColor] = useState("amber");
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [sourceName, setSourceName] = useState<string | null>(null);

  const [repeatSelect, setRepeatSelect] = useState("none");
  const [customDays, setCustomDays] = useState<number[]>([]);

  // Day preview state (laptop split pane + phone Schedule tab)
  const [rawPreviewEvents, setRawPreviewEvents] = useState<CalendarEvent[]>([]);
  const [loadedPreviewDayKey, setLoadedPreviewDayKey] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [mobileTab, setMobileTab] = useState<"details" | "schedule">("details");
  const [liveDraftGesture, setLiveDraftGesture] = useState<{
    start: Date;
    end: Date;
    isAllDay: boolean;
  } | null>(null);
  const [previewScrollKey, setPreviewScrollKey] = useState(0);

  // Remember the last timed range so accidentally toggling all-day on and off restores exact times
  const savedTimedRangeRef = useRef<SavedTimedRange | null>(null);

  // Track baseline timestamps/repeat pattern so Escape detects drags & edits reliably
  const initialSnapshotRef = useRef<{
    startMs: number;
    endMs: number;
    repeatPattern: string;
  } | null>(null);

  // Autocomplete Recommendations State
  const [recommendations, setRecommendations] = useState<any[]>([]);
  const [showRecommendations, setShowRecommendations] = useState(false);
  const titleContainerRef = useRef<HTMLDivElement>(null);
  const titleTextareaRef = useRef<HTMLTextAreaElement>(null);

  const isPreviewEnabled = Boolean(showDayPreview && !isReadOnly);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
      setShowRecommendations(false);
      setLiveDraftGesture(null);
      setMobileTab("details");
      savedTimedRangeRef.current = null;
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (titleContainerRef.current && !titleContainerRef.current.contains(e.target as Node)) {
        setShowRecommendations(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (titleTextareaRef.current) {
      titleTextareaRef.current.style.height = "auto";
      titleTextareaRef.current.style.height = `${titleTextareaRef.current.scrollHeight}px`;
    }
  }, [title, isOpen, mobileTab]);

  // Seed preview immediately from parent cache so slow networks never flash an empty day
  useEffect(() => {
    if (isOpen && isPreviewEnabled) {
      if (seedEvents && seedEvents.length > 0 && loadedPreviewDayKey === null) {
        setRawPreviewEvents(seedEvents);
      }
    } else if (!isOpen) {
      setLoadedPreviewDayKey(null);
    }
  }, [isOpen, isPreviewEnabled, seedEvents, loadedPreviewDayKey]);

  // Fetch existing + recurring events for the selected preview date
  const previewDayKey = format(startTime, "yyyy-MM-dd");
  useEffect(() => {
    if (!isOpen || !isPreviewEnabled) return;

    let cancelled = false;

    const loadDayEvents = async () => {
      setIsPreviewLoading(true);
      const userId = await getActiveCalendarUserId();
      if (!userId || cancelled) {
        if (!cancelled) setIsPreviewLoading(false);
        return;
      }

      const dayStart = startOfDay(new Date(`${previewDayKey}T00:00:00`));
      const dayEnd = endOfDay(dayStart);

      const { events: fetched, error } = await fetchCalendarEventsForRange(userId, dayStart, dayEnd);
      if (cancelled) return;

      if (!error) {
        setRawPreviewEvents(fetched);
        setLoadedPreviewDayKey(previewDayKey);
      }
      setIsPreviewLoading(false);
    };

    loadDayEvents();
    return () => {
      cancelled = true;
    };
  }, [isOpen, isPreviewEnabled, previewDayKey]);

  // Fetch intelligent recommendations based on past calendar events and completed tasks
  useEffect(() => {
    const cleanTitle = title.trim();
    if (initialEvent || isReadOnly || !cleanTitle || !isOpen) {
      setRecommendations([]);
      return;
    }

    let cancelled = false;

    const fetchRecs = async () => {
      const userId = await getActiveCalendarUserId();
      if (!userId || cancelled) return;

      const escapedTitle = cleanTitle.replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escapedTitle}%`;
      const endOfToday = endOfDay(new Date());
      const endOfTodayIso = endOfToday.toISOString();
      const endOfTodayMs = endOfToday.getTime();

      const buildRecentEventsQuery = (orderByUpdated: boolean) => {
        const query = supabase
          .from("calendar_events")
          .select("*")
          .eq("user_id", userId)
          .ilike("title", pattern);
        if (orderByUpdated) {
          return query.order("updated_at", { ascending: false }).order("created_at", { ascending: false }).limit(200);
        }
        return query.order("created_at", { ascending: false }).limit(200);
      };

      const [recentEvResInitial, pastEvRes, upcomingEvRes, sourcesRes, tkRes] = await Promise.all([
        buildRecentEventsQuery(true),
        supabase
          .from("calendar_events")
          .select("*")
          .eq("user_id", userId)
          .ilike("title", pattern)
          .lte("start_time", endOfTodayIso)
          .order("start_time", { ascending: false })
          .limit(200),
        supabase
          .from("calendar_events")
          .select("*")
          .eq("user_id", userId)
          .ilike("title", pattern)
          .gt("start_time", endOfTodayIso)
          .order("start_time", { ascending: true })
          .limit(100),
        supabase.from("calendar_sources").select("id, is_active").eq("user_id", userId),
        supabase
          .from("tasks")
          .select("*")
          .eq("user_id", userId)
          .eq("is_completed", true)
          .is("deleted_at", null)
          .ilike("title", pattern)
          .order("completed_at", { ascending: false })
          .limit(30),
      ]);

      if (cancelled) return;

      const recentEvRes = recentEvResInitial.error ? await buildRecentEventsQuery(false) : recentEvResInitial;
      if (cancelled) return;

      const inactiveSourceIds = new Set(
        ((sourcesRes.data || []) as { id: string; is_active?: boolean | null }[])
          .filter((s) => s.is_active === false)
          .map((s) => s.id)
      );

      const eventMap = new Map<string, CalendarEvent>();
      const collectEvents = (rows?: CalendarEvent[] | null) => {
        rows?.forEach((ev) => {
          if (ev.source_id && inactiveSourceIds.has(ev.source_id)) return;
          if (!eventMap.has(ev.id)) {
            eventMap.set(ev.id, ev);
          }
        });
      };

      collectEvents(recentEvRes.data as CalendarEvent[] | null);
      collectEvents(pastEvRes.data as CalendarEvent[] | null);
      collectEvents(upcomingEvRes.data as CalendarEvent[] | null);

      const sortedEvents = Array.from(eventMap.values()).sort((a, b) =>
        compareCalendarEvents(a, b, endOfTodayMs)
      );

      const unique: any[] = [];
      const seen = new Set<string>();

      const process = (items: any[], type: string) => {
        items?.forEach((i) => {
          const lower = (i.title || "").trim().toLowerCase();
          if (!lower || seen.has(lower)) return;
          seen.add(lower);
          unique.push({ ...i, _type: type });
        });
      };

      process(sortedEvents, "event");
      process(tkRes.data || [], "task");

      const queryLower = cleanTitle.toLowerCase();
      const getMatchTier = (itemTitle: string) => {
        const normalized = (itemTitle || "").trim().toLowerCase();
        if (normalized === queryLower) return 0;
        if (normalized.startsWith(queryLower)) return 1;
        return 2;
      };

      unique.sort((a, b) => {
        const tierDiff = getMatchTier(a.title) - getMatchTier(b.title);
        if (tierDiff !== 0) return tierDiff;
        if (a._type !== b._type) return a._type === "event" ? -1 : 1;
        if (a._type === "event" && b._type === "event") {
          return compareCalendarEvents(a, b, endOfTodayMs);
        }
        return 0;
      });

      setRecommendations(unique.slice(0, 15));
    };

    const timer = setTimeout(fetchRecs, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [title, initialEvent, isReadOnly, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setMobileTab("details");

      if (initialEvent) {
        setTitle(initialEvent.title);
        setDescription(initialEvent.description || "");
        setLocation(initialEvent.location || "");
        setMeetingUrl(initialEvent.meeting_url || "");
        setIsAllDay(initialEvent.is_all_day);

        let initStart: Date;
        let initEnd: Date;
        if (initialEvent.is_all_day) {
          const { startDay, endDay } = getAllDayDateRange(initialEvent.start_time, initialEvent.end_time);
          initStart = startDay;
          initEnd = endOfDay(endDay);
          savedTimedRangeRef.current = null;
        } else {
          initStart = new Date(initialEvent.start_time);
          initEnd = new Date(initialEvent.end_time);
          savedTimedRangeRef.current = snapshotTimedRange(initStart, initEnd);
        }
        setStartTime(initStart);
        setEndTime(initEnd);
        setColor(initialEvent.color || "amber");
        setIsReadOnly(initialEvent.is_readonly || false);

        if (initialEvent.source_id) {
          supabase
            .from("calendar_sources")
            .select("name")
            .eq("id", initialEvent.source_id)
            .single()
            .then(({ data }) => {
              if (data) setSourceName(data.name);
            });
        } else {
          setSourceName(null);
        }

        const basePattern = initialEvent.series_id
          ? getBaseRepeatPattern(initialEvent.repeat_pattern)
          : "none";
        if (basePattern.startsWith("custom:")) {
          setRepeatSelect("custom");
          setCustomDays(basePattern.split(":")[1].split(",").map(Number));
        } else {
          setRepeatSelect(basePattern);
          const customBaseDate = initialEvent.is_all_day
            ? getAllDayDateRange(initialEvent.start_time, initialEvent.end_time).startDay
            : new Date(initialEvent.start_time);
          setCustomDays([customBaseDate.getDay()]);
        }

        initialSnapshotRef.current = {
          startMs: initStart.getTime(),
          endMs: initEnd.getTime(),
          repeatPattern: basePattern,
        };
      } else {
        setTitle(defaultTitle || "");
        setDescription("");
        setLocation("");
        setMeetingUrl("");
        setColor("amber");
        setIsAllDay(false);
        setRepeatSelect("none");
        setIsReadOnly(false);
        setSourceName(null);

        let initStart: Date;
        let initEnd: Date;

        if (dragTimeRange) {
          initStart = dragTimeRange.start;
          initEnd = dragTimeRange.end;
          setCustomDays([dragTimeRange.start.getDay()]);
        } else {
          initStart = new Date();

          if (defaultBaseDate) {
            const isTodayBase =
              initStart.getFullYear() === defaultBaseDate.getFullYear() &&
              initStart.getMonth() === defaultBaseDate.getMonth() &&
              initStart.getDate() === defaultBaseDate.getDate();
            if (!isTodayBase) {
              initStart.setFullYear(
                defaultBaseDate.getFullYear(),
                defaultBaseDate.getMonth(),
                defaultBaseDate.getDate()
              );
            }
          }

          const m = initStart.getMinutes();
          if (m < 30) initStart.setMinutes(30, 0, 0);
          else {
            initStart.setHours(initStart.getHours() + 1);
            initStart.setMinutes(0, 0, 0);
          }

          initEnd = new Date(initStart);
          initEnd.setHours(initStart.getHours() + 1);
          setCustomDays([initStart.getDay()]);
        }

        savedTimedRangeRef.current = snapshotTimedRange(initStart, initEnd);
        setStartTime(initStart);
        setEndTime(initEnd);
        initialSnapshotRef.current = {
          startMs: initStart.getTime(),
          endMs: initEnd.getTime(),
          repeatPattern: "none",
        };
      }
      setPreviewScrollKey((k) => k + 1);
    }
  }, [isOpen, initialEvent, dragTimeRange, defaultBaseDate, defaultTitle]);

  const isEndTimeInvalid = isAllDay
    ? startOfDay(endTime) < startOfDay(startTime)
    : endTime <= startTime;

  const getFinalRepeatPattern = () => {
    if (repeatSelect === "custom") {
      if (customDays.length === 0) return "none";
      return `custom:${customDays.join(",")}`;
    }
    return repeatSelect;
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        e.preventDefault();

        const snap = initialSnapshotRef.current;
        const currRepeat = repeatSelect === "custom"
          ? (customDays.length === 0 ? "none" : `custom:${customDays.join(",")}`)
          : repeatSelect;
        const timeChanged = snap
          ? Math.abs(startTime.getTime() - snap.startMs) > 1000 ||
            Math.abs(endTime.getTime() - snap.endMs) > 1000
          : false;
        const repeatChanged = snap ? currRepeat !== snap.repeatPattern : false;

        let hasChanges = false;
        if (!initialEvent) {
          hasChanges =
            title.trim() !== (defaultTitle || "") ||
            description.trim() !== "" ||
            location.trim() !== "" ||
            meetingUrl.trim() !== "" ||
            timeChanged ||
            repeatChanged;
        } else {
          hasChanges =
            title !== initialEvent.title ||
            description !== (initialEvent.description || "") ||
            location !== (initialEvent.location || "") ||
            meetingUrl !== (initialEvent.meeting_url || "") ||
            isAllDay !== initialEvent.is_all_day ||
            timeChanged ||
            repeatChanged ||
            (!isReadOnly && color !== (initialEvent.color || "amber"));
        }

        if (hasChanges && !isReadOnly) {
          showConfirmDialog({
            title: "Discard Changes?",
            message: "You have unsaved changes. Are you sure you want to discard them?",
            confirmText: "Discard",
            cancelText: "Keep Editing",
            isDestructive: true,
            onConfirm: () => onClose(),
          });
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isOpen,
    initialEvent,
    title,
    description,
    location,
    meetingUrl,
    isAllDay,
    color,
    isReadOnly,
    startTime,
    endTime,
    repeatSelect,
    customDays,
    onClose,
    showConfirmDialog,
    defaultTitle,
  ]);

  // Expand raw preview events for the active day (excluding the event currently being edited)
  const previewDayEvents = useMemo(() => {
    if (!isPreviewEnabled) return [];
    const dayStart = startOfDay(startTime);
    const dayEnd = endOfDay(dayStart);
    const sourceRaw =
      loadedPreviewDayKey === previewDayKey
        ? rawPreviewEvents
        : seedEvents && seedEvents.length > 0
        ? seedEvents
        : rawPreviewEvents;

    return expandRecurringEvents(sourceRaw, dayStart, dayEnd).filter(
      (ev) => !initialEvent || ev.id !== initialEvent.id
    );
  }, [isPreviewEnabled, startTime, loadedPreviewDayKey, previewDayKey, rawPreviewEvents, seedEvents, initialEvent]);

  // Live overlap detection reflects either the committed draft or active pointer drag/resize
  const draftCheckStart = liveDraftGesture?.start ?? startTime;
  const draftCheckEnd = liveDraftGesture?.end ?? endTime;
  const draftCheckAllDay = liveDraftGesture?.isAllDay ?? isAllDay;

  const conflictingEvents = useMemo(() => {
    if (!isPreviewEnabled || draftCheckAllDay || draftCheckEnd <= draftCheckStart) return [];
    return getTimedOverlaps(draftCheckStart, draftCheckEnd, previewDayEvents);
  }, [isPreviewEnabled, draftCheckAllDay, draftCheckStart, draftCheckEnd, previewDayEvents]);

  const draftPreviewEvent = useMemo<DraftPreviewEvent | null>(() => {
    if (!isPreviewEnabled) return null;
    return {
      id: "__chronoa_draft__",
      title: title.trim() || "New Event",
      start_time: startTime.toISOString(),
      end_time: endTime.toISOString(),
      is_all_day: isAllDay,
      color: color || "amber",
    };
  }, [isPreviewEnabled, title, startTime, endTime, isAllDay, color]);

  if (!isOpen) return null;

  const handleTitlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isReadOnly) return;
    e.preventDefault();

    const clipboardData = e.clipboardData;
    let plainText = clipboardData?.getData("text/plain") ?? "";
    if (!plainText && clipboardData) {
      const html = clipboardData.getData("text/html");
      if (html) {
        try {
          const doc = new DOMParser().parseFromString(html, "text/html");
          doc.querySelectorAll("style, script, title, meta").forEach((el) => el.remove());
          plainText = doc.body.textContent || "";
        } catch {
          plainText = "";
        }
      }
    }

    const cleaned = plainText
      .replace(/\u00A0/g, " ")
      .replace(/^[\r\n]+|[\r\n]+$/g, "")
      .replace(/[\r\n]+/g, " ");

    if (!cleaned) return;

    const el = e.currentTarget;
    const start = el.selectionStart ?? title.length;
    const end = el.selectionEnd ?? title.length;
    const nextValue = title.slice(0, start) + cleaned + title.slice(end);
    setTitle(nextValue);
    setShowRecommendations(true);

    requestAnimationFrame(() => {
      if (titleTextareaRef.current) {
        const caret = start + cleaned.length;
        titleTextareaRef.current.setSelectionRange(caret, caret);
      }
    });
  };

  const toggleCustomDay = (dayId: number) => {
    if (isReadOnly) return;
    setCustomDays((prev) => (prev.includes(dayId) ? prev.filter((d) => d !== dayId) : [...prev, dayId].sort()));
  };

  const handleToggleAllDay = () => {
    if (isReadOnly) return;
    const nextAllDay = !isAllDay;

    if (nextAllDay) {
      savedTimedRangeRef.current = snapshotTimedRange(startTime, endTime);
      const visualEnd = getVisualEventEnd(startTime, endTime, false);
      const s = new Date(startTime);
      s.setHours(0, 0, 0, 0);
      const e = new Date(visualEnd);
      e.setHours(23, 59, 59, 999);
      setIsAllDay(true);
      setStartTime(s);
      setEndTime(e);
    } else {
      const saved = savedTimedRangeRef.current;
      const s = new Date(startTime);
      let e: Date;

      if (saved) {
        s.setHours(saved.startHours, saved.startMinutes, saved.startSeconds, saved.startMs);
        e = addDays(startOfDay(s), saved.endDayOffset);
        e.setHours(saved.endHours, saved.endMinutes, saved.endSeconds, saved.endMs);
        if (e <= s) {
          e = new Date(s.getTime() + 60 * 60000);
        }
      } else {
        const nextHour = Math.min(22, new Date().getHours() + 1);
        s.setHours(nextHour, 0, 0, 0);
        e = new Date(s);
        e.setHours(s.getHours() + 1, 0, 0, 0);
      }

      setIsAllDay(false);
      setStartTime(s);
      setEndTime(e);
      setPreviewScrollKey((k) => k + 1);
    }
  };

  const handleStartTimeChange = (newStart: Date) => {
    if (isReadOnly) return;
    if (isAllDay) {
      const diffMs = Math.max(0, startOfDay(endTime).getTime() - startOfDay(startTime).getTime());
      const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
      const s = new Date(newStart);
      s.setHours(0, 0, 0, 0);
      const e = new Date(s);
      e.setDate(e.getDate() + diffDays);
      e.setHours(23, 59, 59, 999);
      setStartTime(s);
      setEndTime(e);
    } else {
      const diff = endTime.getTime() - startTime.getTime();
      const nextEnd = diff > 0 ? new Date(newStart.getTime() + diff) : new Date(newStart.getTime() + 60 * 60000);
      savedTimedRangeRef.current = snapshotTimedRange(newStart, nextEnd);
      setStartTime(newStart);
      setEndTime(nextEnd);
      setPreviewScrollKey((k) => k + 1);
    }
  };

  const handleEndTimeChange = (newEnd: Date) => {
    if (isReadOnly) return;
    if (isAllDay) {
      const e = new Date(newEnd);
      e.setHours(23, 59, 59, 999);
      setEndTime(e);
    } else {
      savedTimedRangeRef.current = snapshotTimedRange(startTime, newEnd);
      setEndTime(newEnd);
    }
  };

  const handleDraftChangeFromPreview = (newStart: Date, newEnd: Date, newIsAllDay?: boolean) => {
    if (newIsAllDay === true && !isAllDay) {
      savedTimedRangeRef.current = snapshotTimedRange(startTime, endTime);
    } else if (newIsAllDay === false || (newIsAllDay === undefined && !isAllDay)) {
      savedTimedRangeRef.current = snapshotTimedRange(newStart, newEnd);
    }
    setStartTime(newStart);
    setEndTime(newEnd);
    if (newIsAllDay !== undefined) {
      setIsAllDay(newIsAllDay);
    }
  };

  const shiftPreviewDay = (daysDelta: number) => {
    setStartTime((prev) => addDays(prev, daysDelta));
    setEndTime((prev) => addDays(prev, daysDelta));
  };

  const jumpPreviewToToday = () => {
    const today = new Date();
    const dayDiff = Math.round(
      (startOfDay(today).getTime() - startOfDay(startTime).getTime()) / (1000 * 60 * 60 * 24)
    );
    setStartTime((prev) => addDays(prev, dayDiff));
    setEndTime((prev) => addDays(prev, dayDiff));
    setPreviewScrollKey((k) => k + 1);
  };

  const applyRecommendation = (rec: any) => {
    setTitle(rec.title);
    if (rec._type === "event") {
      setDescription(rec.description || "");
      setLocation(rec.location || "");
      setMeetingUrl(rec.meeting_url || "");
      setColor(rec.color && rec.color !== "none" ? rec.color : "amber");

      setIsAllDay(Boolean(rec.is_all_day));

      const recStart = new Date(rec.start_time);
      const recEnd = new Date(rec.end_time);
      const newStart = new Date(startTime);

      if (rec.is_all_day) {
        if (!isAllDay) {
          savedTimedRangeRef.current = snapshotTimedRange(startTime, endTime);
        }
        newStart.setHours(0, 0, 0, 0);
        const newEnd = new Date(newStart);
        newEnd.setHours(23, 59, 59, 999);
        setStartTime(newStart);
        setEndTime(newEnd);
      } else {
        newStart.setHours(recStart.getHours(), recStart.getMinutes(), recStart.getSeconds(), 0);
        const diff = recEnd.getTime() - recStart.getTime();
        const safeDiff = diff > 0 ? diff : 60 * 60000;
        const newEnd = new Date(newStart.getTime() + safeDiff);
        savedTimedRangeRef.current = snapshotTimedRange(newStart, newEnd);
        setStartTime(newStart);
        setEndTime(newEnd);
        setPreviewScrollKey((k) => k + 1);
      }
    } else {
      setColor(rec.color && rec.color !== "none" ? rec.color : "amber");
    }
    setShowRecommendations(false);
  };

  const performSave = (updateMode: "this" | "future") => {
    const finalStart = new Date(startTime);
    const finalEnd = new Date(endTime);

    if (isAllDay) {
      finalStart.setHours(0, 0, 0, 0);
      finalEnd.setHours(23, 59, 59, 999);
    }

    onSave(
      {
        ...(initialEvent ? { id: initialEvent.id, series_id: initialEvent.series_id } : {}),
        title: title.trim(),
        description: description.trim() || null,
        location: location.trim() || null,
        meeting_url: meetingUrl.trim() || null,
        is_all_day: isAllDay,
        start_time: finalStart.toISOString(),
        end_time: finalEnd.toISOString(),
        color,
        repeat_pattern: getFinalRepeatPattern(),
      },
      updateMode,
      initialEvent
    );

    onClose();
  };

  const handleColorChange = async (newColor: string) => {
    setColor(newColor);
    if (isReadOnly && initialEvent?.source_id) {
      await supabase.from("calendar_sources").update({ color: newColor }).eq("id", initialEvent.source_id);
      await supabase.from("calendar_events").update({ color: newColor }).eq("source_id", initialEvent.source_id);
      onSave({ id: initialEvent.id, color: newColor }, "this", initialEvent);
    }
  };

  const handleSaveWrapper = () => {
    if (isReadOnly || !title.trim() || isEndTimeInvalid) return;

    if (initialEvent && initialEvent.series_id) {
      showConfirmDialog({
        title: "Update Series",
        message: "Do you want to update just this event, or this and all future events?",
        confirmText: "All Future Events",
        cancelText: "Cancel",
        secondaryAction: {
          text: "Only This Event",
          onClick: () => performSave("this"),
        },
        onConfirm: () => performSave("future"),
      });
    } else {
      performSave("this");
    }
  };

  const handleDeleteWrapper = () => {
    if (isReadOnly || !initialEvent || !onDelete) return;
    if (initialEvent.series_id) {
      showConfirmDialog({
        title: "Delete Series",
        message: "Do you want to delete just this event, or this and all future events?",
        isDestructive: true,
        confirmText: "All Future Events",
        cancelText: "Cancel",
        secondaryAction: {
          text: "Only This Event",
          onClick: () => {
            onDelete(initialEvent, "this");
            onClose();
          },
        },
        onConfirm: () => {
          onDelete(initialEvent, "future");
          onClose();
        },
      });
    } else {
      onDelete(initialEvent, "this");
      onClose();
    }
  };

  const firstConflict = conflictingEvents[0];
  const isPreviewToday = isToday(startTime);

  const renderPreviewHeader = (compactMobile = false) => (
    <div
      className={`${
        compactMobile ? "px-4 py-3" : "px-5 py-4"
      } border-b border-[#e0ddd5] dark:border-[#2a2a2a] bg-[#f7f5f0]/60 dark:bg-[#222]/50 shrink-0 space-y-2.5`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div
            className={`text-[10px] font-bold uppercase tracking-widest leading-none mb-1 ${
              isPreviewToday ? "text-[#c2956e] dark:text-[#d1a784]" : "text-[#b0ad9a] dark:text-[#7a7a7a]"
            }`}
          >
            {format(startTime, "EEEE")}
          </div>
          <div className="font-serif text-xl text-[#3d3b33] dark:text-[#f0f0f0] leading-none truncate">
            {format(startTime, "MMMM d, yyyy")}
          </div>
        </div>

        <div className="flex items-center bg-white dark:bg-[#1a1a1a] rounded-full p-0.5 border border-[#e0ddd5] dark:border-[#333] shadow-sm shrink-0">
          <button
            type="button"
            onClick={() => shiftPreviewDay(-1)}
            aria-label="Previous day"
            className="p-1.5 text-[#888] hover:text-[#3d3b33] dark:hover:text-white transition-colors rounded-full"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            onClick={jumpPreviewToToday}
            className={`px-2 text-[9px] font-bold uppercase tracking-widest transition-colors ${
              isPreviewToday
                ? "text-[#c2956e] dark:text-[#d1a784]"
                : "text-[#3d3b33] dark:text-[#f0f0f0] hover:text-[#c2956e]"
            }`}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => shiftPreviewDay(1)}
            aria-label="Next day"
            className="p-1.5 text-[#888] hover:text-[#3d3b33] dark:hover:text-white transition-colors rounded-full"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        {draftCheckAllDay ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#ebe8e2]/80 dark:bg-[#2a2a2a] text-[#888] dark:text-[#a0a0a0]">
            <CalendarIcon size={11} /> All-day event
          </span>
        ) : conflictingEvents.length > 0 && firstConflict ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100/90 dark:bg-amber-900/35 text-amber-800 dark:text-amber-200 border border-amber-300/70 dark:border-amber-700/60 max-w-full truncate">
            <AlertTriangle size={11} className="shrink-0" />
            <span className="truncate">
              Overlaps {firstConflict.title} (
              {formatTimeRange(new Date(firstConflict.start_time), new Date(firstConflict.end_time))})
              {conflictingEvents.length > 1 ? ` +${conflictingEvents.length - 1}` : ""}
            </span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#7ca982]/15 text-[#4e7354] dark:text-[#9ad0a2]">
            <CheckCircle2 size={11} /> No conflicts
          </span>
        )}

        {isPreviewLoading && (
          <span className="text-[9px] font-bold uppercase tracking-widest text-[#b0ad9a] animate-pulse shrink-0">
            Syncing...
          </span>
        )}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center px-3 sm:px-4 bg-black/40 dark:bg-black/60 backdrop-blur-sm animate-fade-in">
      <div
        className={`bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[2rem] sm:rounded-[2.5rem] w-full shadow-2xl animate-fade-up flex flex-col max-h-[90dvh] overflow-hidden transition-[max-width] ${
          isPreviewEnabled
            ? `max-w-xl lg:max-w-5xl lg:h-[82vh] ${mobileTab === "schedule" ? "h-[86dvh]" : ""}`
            : "max-w-xl"
        }`}
      >
        <div className="flex flex-1 min-h-0 flex-row w-full overflow-hidden">
          {/* Desktop Left Day Preview Pane */}
          {isPreviewEnabled && (
            <aside className="hidden lg:flex lg:w-[44%] xl:w-[42%] shrink-0 flex-col border-r border-[#e0ddd5] dark:border-[#2a2a2a] bg-white dark:bg-[#1a1a1a] min-h-0 overflow-hidden">
              {renderPreviewHeader(false)}

              <div className="flex-1 min-h-0 flex flex-col">
                <TimeGridCalendar
                  currentDate={startOfDay(startTime)}
                  events={previewDayEvents}
                  onEventClick={() => {}}
                  eventColors={PREVIEW_EVENT_COLORS}
                  daysCount={1}
                  draftEvent={draftPreviewEvent}
                  onDraftChange={handleDraftChangeFromPreview}
                  onDraftGestureChange={setLiveDraftGesture}
                  readonlyExisting
                  hideHeader
                  compact
                  targetScrollTime={startTime.toISOString()}
                  scrollBehavior="smooth"
                  scrollTriggerKey={previewScrollKey}
                />
              </div>

              <div className="px-4 py-2 border-t border-[#e0ddd5] dark:border-[#2a2a2a] bg-[#f7f5f0]/40 dark:bg-[#1e1e1e] text-[10px] text-[#888] dark:text-[#7a7a7a] font-medium text-center shrink-0">
                Drag block to move · Drag edges to resize · Click empty slot to place
              </div>
            </aside>
          )}

          {/* Right Form Pane (plus mobile Schedule tab switcher) */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
            <header
              className={`px-5 sm:px-6 py-4 sm:py-5 border-b border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-white dark:bg-[#1e1e1e] shrink-0 ${
                isPreviewEnabled ? "rounded-t-[2rem] sm:rounded-t-[2.5rem] lg:rounded-tl-none" : "rounded-t-[2rem] sm:rounded-t-[2.5rem]"
              }`}
            >
              <div className="flex flex-col gap-0.5">
                <h3 className="text-xl font-serif text-[#3d3b33] dark:text-[#f0f0f0] font-medium">
                  {isReadOnly ? "View Event" : initialEvent ? "Edit Event" : "New Event"}
                </h3>
                {isReadOnly && sourceName && (
                  <div className="flex items-center gap-1.5 text-[10px] font-bold text-[#888] uppercase tracking-widest mt-1">
                    <CalendarIcon size={10} className="mb-[1px]" /> Read-only from {sourceName}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isReadOnly && initialEvent && onDelete && (
                  <button
                    onClick={handleDeleteWrapper}
                    className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-full transition-colors"
                  >
                    <Trash2 size={18} />
                  </button>
                )}
                <button
                  onClick={onClose}
                  className="p-2 text-gray-400 hover:text-[#3d3b33] dark:hover:text-white bg-gray-50 dark:bg-[#252525] hover:bg-gray-100 dark:hover:bg-[#333] rounded-full transition-colors"
                >
                  <X size={18} />
                </button>
              </div>
            </header>

            {/* Mobile/Tablet segmented switcher matching the calendar's rounded pill design */}
            {isPreviewEnabled && (
              <div className="lg:hidden px-4 py-2.5 bg-[#f7f5f0] dark:bg-[#1a1a1a] border-b border-[#e0ddd5] dark:border-[#2a2a2a] shrink-0">
                <div className="flex bg-[#ebe8e2]/65 dark:bg-[#252525] p-1 rounded-full border border-[#e0ddd5] dark:border-[#333] shadow-inner">
                  <button
                    type="button"
                    onClick={() => setMobileTab("details")}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-full text-[10px] font-bold uppercase tracking-widest transition-all ${
                      mobileTab === "details"
                        ? "bg-white dark:bg-[#333] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                        : "text-[#888]"
                    }`}
                  >
                    <SlidersHorizontal size={12} />
                    <span>Details</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileTab("schedule");
                      setPreviewScrollKey((k) => k + 1);
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-full text-[10px] font-bold uppercase tracking-widest transition-all ${
                      mobileTab === "schedule"
                        ? "bg-white dark:bg-[#333] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                        : "text-[#888]"
                    }`}
                  >
                    <CalendarIcon size={12} />
                    <span>Schedule</span>
                    {!draftCheckAllDay && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          conflictingEvents.length > 0 ? "bg-amber-500" : "bg-[#7ca982]"
                        }`}
                      />
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Mobile/Tablet Interactive Schedule Tab */}
            {isPreviewEnabled && mobileTab === "schedule" && (
              <div className="lg:hidden flex-1 min-h-0 flex flex-col bg-white dark:bg-[#1a1a1a] overflow-hidden">
                {renderPreviewHeader(true)}
                <div className="flex-1 min-h-0 flex flex-col">
                  <TimeGridCalendar
                    currentDate={startOfDay(startTime)}
                    events={previewDayEvents}
                    onEventClick={() => {}}
                    eventColors={PREVIEW_EVENT_COLORS}
                    daysCount={1}
                    draftEvent={draftPreviewEvent}
                    onDraftChange={handleDraftChangeFromPreview}
                    onDraftGestureChange={setLiveDraftGesture}
                    readonlyExisting
                    hideHeader
                    compact
                    targetScrollTime={startTime.toISOString()}
                    scrollBehavior="auto"
                    scrollTriggerKey={previewScrollKey}
                  />
                </div>
                <div className="px-3 py-2 border-t border-[#e0ddd5] dark:border-[#2a2a2a] bg-[#f7f5f0]/50 dark:bg-[#1e1e1e] text-[10px] text-[#888] dark:text-[#7a7a7a] font-medium text-center shrink-0">
                  Hold block to move · Drag handles to resize · Tap slot to place
                </div>
              </div>
            )}

            {/* Details Form Body */}
            <div
              className={`${
                isPreviewEnabled && mobileTab === "schedule" ? "hidden lg:block" : "block"
              } p-5 sm:p-6 md:p-8 overflow-y-auto no-scrollbar space-y-5 flex-1 min-h-0 w-full relative`}
            >
              <div className="flex items-center justify-between gap-3 w-full relative" ref={titleContainerRef}>
                <textarea
                  ref={titleTextareaRef}
                  autoFocus={!isReadOnly}
                  placeholder="Event Title"
                  value={title}
                  rows={1}
                  onChange={(e) => {
                    setTitle(e.target.value.replace(/\n/g, ""));
                    setShowRecommendations(true);
                  }}
                  onPaste={handleTitlePaste}
                  onFocus={() => setShowRecommendations(true)}
                  disabled={isReadOnly}
                  className={`flex-1 min-w-0 w-full text-2xl sm:text-3xl font-serif outline-none resize-none no-scrollbar placeholder:text-[#c4c0b8] dark:placeholder:text-[#555] transition-colors ${
                    isReadOnly
                      ? "bg-transparent text-[#3d3b33] dark:text-white cursor-default"
                      : "bg-transparent text-[#3d3b33] dark:text-white"
                  }`}
                  style={{ maxHeight: "150px" }}
                />

                {showRecommendations && recommendations.length > 0 && (
                  <div className="absolute top-full left-0 w-full mt-2 bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl shadow-xl z-[100] max-h-52 overflow-y-auto no-scrollbar animate-fade-in">
                    {recommendations.map((rec) => (
                      <button
                        key={`${rec._type}-${rec.id}`}
                        type="button"
                        onClick={() => applyRecommendation(rec)}
                        className="w-full flex items-center justify-between gap-2 px-4 py-3 border-b border-[#e0ddd5] dark:border-[#333] last:border-b-0 hover:bg-[#f7f5f0] dark:hover:bg-[#1a1a1a] transition-colors text-left cursor-pointer"
                      >
                        <span className="text-sm font-semibold text-[#3d3b33] dark:text-[#f0f0f0] truncate">{rec.title}</span>
                        {rec.meeting_url && <Video size={13} className="text-[#c2956e] dark:text-[#b0855f] shrink-0 opacity-80" />}
                      </button>
                    ))}
                  </div>
                )}

                {meetingUrl && (
                  <button
                    onClick={() => window.open(meetingUrl, "_blank")}
                    className="shrink-0 flex items-center justify-center gap-1.5 px-4 py-2 bg-[#c2956e] text-white rounded-xl text-[11px] font-bold uppercase tracking-widest hover:bg-[#b0855f] transition-colors shadow-sm"
                  >
                    <Video size={14} /> Join
                  </button>
                )}
              </div>

              <div className="space-y-4">
                <div
                  className={`flex items-center justify-between p-4 bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl shadow-sm ${
                    !isReadOnly ? "cursor-pointer" : "opacity-80"
                  }`}
                  onClick={handleToggleAllDay}
                >
                  <div className="flex items-center gap-3 text-[#3d3b33] dark:text-[#f0f0f0]">
                    <CalendarIcon size={18} className="text-[#888]" />
                    <span className="text-sm font-medium">All-day</span>
                  </div>
                  <button
                    type="button"
                    disabled={isReadOnly}
                    className={`w-10 h-5 rounded-full transition-colors relative ${isAllDay ? "bg-[#c2956e]" : "bg-[#e0ddd5] dark:bg-[#444]"}`}
                  >
                    <div
                      className={`w-4 h-4 bg-white rounded-full absolute top-0.5 transition-transform ${
                        isAllDay ? "translate-x-5" : "translate-x-0.5 shadow-sm"
                      }`}
                    />
                  </button>
                </div>

                <div className={`flex flex-col sm:flex-row gap-4 w-full relative ${isReadOnly ? "pointer-events-none opacity-80" : ""}`}>
                  <CustomDateTimePicker
                    value={startTime}
                    onChange={handleStartTimeChange}
                    isAllDay={isAllDay}
                    label="Starts"
                    minDate={undefined}
                    align={isPreviewEnabled ? "left" : "right"}
                  />
                  <div className="flex-1 flex flex-col relative">
                    <CustomDateTimePicker
                      value={endTime}
                      onChange={handleEndTimeChange}
                      isAllDay={isAllDay}
                      label="Ends"
                      minDate={startTime}
                      align="right"
                      showDurationChips={!isAllDay}
                    />
                    {isEndTimeInvalid && !isReadOnly && (
                      <span className="absolute -bottom-4 left-1 text-[9px] text-red-500 font-bold uppercase tracking-widest animate-fade-in">
                        Must be after start time
                      </span>
                    )}
                  </div>
                </div>

                {/* Clickable mobile status bar to jump right to the interactive Schedule timeline */}
                {isPreviewEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileTab("schedule");
                      setPreviewScrollKey((k) => k + 1);
                    }}
                    className={`lg:hidden w-full flex items-center justify-between gap-2 px-4 py-3 rounded-2xl border text-left transition-colors ${
                      !draftCheckAllDay && conflictingEvents.length > 0 && firstConflict
                        ? "bg-amber-50/90 dark:bg-amber-900/25 border-amber-300/70 dark:border-amber-700/60 text-amber-800 dark:text-amber-200"
                        : "bg-white dark:bg-[#252525] border-[#e0ddd5] dark:border-[#333] text-[#4e7354] dark:text-[#9ad0a2]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0 text-xs font-semibold">
                      {!draftCheckAllDay && conflictingEvents.length > 0 && firstConflict ? (
                        <>
                          <AlertTriangle size={14} className="shrink-0" />
                          <span className="truncate">
                            Overlaps {firstConflict.title}
                            {conflictingEvents.length > 1 ? ` +${conflictingEvents.length - 1}` : ""}
                          </span>
                        </>
                      ) : draftCheckAllDay ? (
                        <>
                          <CalendarIcon size={14} className="shrink-0 text-[#888]" />
                          <span className="truncate text-[#888] dark:text-[#a0a0a0]">All-day event</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={14} className="shrink-0" />
                          <span className="truncate">No conflicts on this day</span>
                        </>
                      )}
                    </span>
                    <span className="text-[10px] font-bold uppercase tracking-widest text-[#c2956e] dark:text-[#d1a784] shrink-0">
                      View day
                    </span>
                  </button>
                )}

                <div className={`flex flex-col gap-1.5 relative w-full pt-1 ${isReadOnly ? "pointer-events-none opacity-80" : ""}`}>
                  <span className="text-[10px] font-bold uppercase tracking-widest text-[#888] ml-1">Repeat</span>
                  <div className="relative">
                    <Repeat size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#b0ad9a]" />
                    <select
                      value={repeatSelect}
                      onChange={(e) => setRepeatSelect(e.target.value)}
                      disabled={isReadOnly}
                      className="w-full bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl pl-10 pr-4 py-3 text-sm outline-none focus:border-[#c2956e] dark:focus:border-[#b0855f] text-[#3d3b33] dark:text-white transition-colors appearance-none shadow-sm disabled:opacity-100"
                    >
                      {REPEAT_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {repeatSelect === "custom" && (
                  <div
                    className={`flex justify-between items-center bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl p-2 shadow-sm animate-fade-in ${
                      isReadOnly ? "opacity-80" : ""
                    }`}
                  >
                    {DAYS_OF_WEEK.map((day) => (
                      <button
                        type="button"
                        key={day.id}
                        disabled={isReadOnly}
                        onClick={() => toggleCustomDay(day.id)}
                        className={`w-10 h-10 rounded-xl flex items-center justify-center text-xs font-bold transition-all ${
                          customDays.includes(day.id)
                            ? "bg-[#c2956e] text-white shadow-md"
                            : "text-[#888] hover:bg-[#f0ede8] dark:hover:bg-[#333]"
                        }`}
                      >
                        {day.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${isReadOnly ? "opacity-90" : ""}`}>
                  <div className="relative w-full">
                    <MapPin size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#b0ad9a]" />
                    <input
                      type="text"
                      placeholder="Location..."
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      disabled={isReadOnly}
                      className="w-full bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl pl-10 pr-4 py-3 text-sm outline-none focus:border-[#c2956e] dark:focus:border-[#b0855f] text-[#3d3b33] dark:text-white transition-colors shadow-sm disabled:opacity-100"
                    />
                  </div>
                  <div className="relative w-full">
                    <Video size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#b0ad9a]" />
                    <input
                      type="url"
                      placeholder="Meeting URL..."
                      value={meetingUrl}
                      onChange={(e) => setMeetingUrl(e.target.value)}
                      disabled={isReadOnly}
                      className="w-full bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl pl-10 pr-4 py-3 text-sm outline-none focus:border-[#c2956e] dark:focus:border-[#b0855f] text-[#3d3b33] dark:text-white transition-colors shadow-sm disabled:opacity-100"
                    />
                  </div>
                </div>

                <div className={`relative w-full ${isReadOnly ? "opacity-90" : ""}`}>
                  <AlignLeft size={16} className="absolute left-3.5 top-3.5 text-[#b0ad9a]" />
                  <textarea
                    placeholder="Description or notes..."
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    disabled={isReadOnly}
                    className="w-full bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] rounded-2xl pl-10 pr-4 py-3 min-h-[90px] text-sm outline-none focus:border-[#c2956e] dark:focus:border-[#b0855f] text-[#3d3b33] dark:text-white transition-colors resize-none shadow-sm disabled:opacity-100"
                  />
                </div>

                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 pt-1 w-full">
                  <div className="flex items-center gap-2">
                    <Palette size={16} className="text-[#b0ad9a] ml-1 shrink-0" />
                    <span className="text-[10px] font-bold uppercase tracking-widest text-[#888] sm:hidden">Color</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleColorChange(c.id)}
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-transform ${c.colorClass} ${
                          color === c.id
                            ? "ring-2 ring-offset-2 ring-[#c2956e] dark:ring-offset-[#1a1a1a] scale-110"
                            : "opacity-80 hover:opacity-100 hover:scale-110"
                        }`}
                      >
                        {color === c.id && <CheckCircle2 size={16} className="text-white drop-shadow-md" />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {!isReadOnly && (
              <footer
                className={`px-5 sm:px-6 py-4 sm:py-5 border-t border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-end gap-3 bg-white dark:bg-[#1e1e1e] shrink-0 ${
                  isPreviewEnabled ? "rounded-b-[2rem] sm:rounded-b-[2.5rem] lg:rounded-bl-none" : "rounded-b-[2rem] sm:rounded-b-[2.5rem]"
                }`}
              >
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl font-bold text-[11px] uppercase tracking-widest text-[#888] hover:bg-gray-50 dark:hover:bg-[#2a2a2a] hover:text-[#3d3b33] dark:hover:text-white transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveWrapper}
                  disabled={!title.trim() || isEndTimeInvalid}
                  className="px-6 py-2.5 rounded-xl font-bold text-[11px] uppercase tracking-widest text-white bg-[#c2956e] hover:bg-[#b0855f] disabled:opacity-50 disabled:cursor-not-allowed shadow-md transition-colors"
                >
                  Save Event
                </button>
              </footer>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}