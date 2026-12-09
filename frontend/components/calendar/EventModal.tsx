// frontend/components/calendar/EventModal.tsx
"use client";

import { useState, useEffect, useRef } from "react";
import { startOfDay, endOfDay } from "date-fns";
import { X, Calendar as CalendarIcon, AlignLeft, Palette, Trash2, CheckCircle2, Repeat, MapPin, Video } from "lucide-react";
import { CalendarEvent } from "@/types/app.types";
import { getAllDayDateRange } from "@/lib/calendarTime";
import { useUiStore } from "@/store/uiStore";
import { supabase } from "@/lib/supabase";
import CustomDateTimePicker from "./CustomDateTimePicker";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSave: (event: Partial<CalendarEvent>, updateMode: "this" | "future", originalEventObj?: CalendarEvent | null) => void;
  onDelete?: (event: CalendarEvent, deleteMode: "this" | "future") => void;
  initialEvent?: CalendarEvent | null;
  dragTimeRange?: { start: Date; end: Date } | null;
  defaultBaseDate?: Date | null;
  defaultTitle?: string;
}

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

  // Recurring instances pre-generated up to +1 year should rank by series creation/last edit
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

  // Autocomplete Recommendations State
  const [recommendations, setRecommendations] = useState<any[]>([]);
  const [showRecommendations, setShowRecommendations] = useState(false);
  const titleContainerRef = useRef<HTMLDivElement>(null);
  const titleTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
      setShowRecommendations(false);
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
  }, [title, isOpen]);

  // Fetch intelligent recommendations based on past calendar events and completed tasks
  useEffect(() => {
    const cleanTitle = title.trim();
    if (initialEvent || isReadOnly || !cleanTitle || !isOpen) {
      setRecommendations([]);
      return;
    }

    let cancelled = false;

    const fetchRecs = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user || cancelled) return;

      const escapedTitle = cleanTitle.replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escapedTitle}%`;
      const endOfToday = endOfDay(new Date());
      const endOfTodayIso = endOfToday.toISOString();
      const endOfTodayMs = endOfToday.getTime();

      const buildRecentEventsQuery = (orderByUpdated: boolean) => {
        const query = supabase
          .from("calendar_events")
          .select("*")
          .eq("user_id", user.id)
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
          .eq("user_id", user.id)
          .ilike("title", pattern)
          .lte("start_time", endOfTodayIso)
          .order("start_time", { ascending: false })
          .limit(200),
        supabase
          .from("calendar_events")
          .select("*")
          .eq("user_id", user.id)
          .ilike("title", pattern)
          .gt("start_time", endOfTodayIso)
          .order("start_time", { ascending: true })
          .limit(100),
        supabase.from("calendar_sources").select("id, is_active").eq("user_id", user.id),
        supabase
          .from("tasks")
          .select("*")
          .eq("user_id", user.id)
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
      if (initialEvent) {
        setTitle(initialEvent.title);
        setDescription(initialEvent.description || "");
        setLocation(initialEvent.location || "");
        setMeetingUrl(initialEvent.meeting_url || "");
        setIsAllDay(initialEvent.is_all_day);
        if (initialEvent.is_all_day) {
          const { startDay, endDay } = getAllDayDateRange(initialEvent.start_time, initialEvent.end_time);
          setStartTime(startDay);
          setEndTime(endOfDay(endDay));
        } else {
          setStartTime(new Date(initialEvent.start_time));
          setEndTime(new Date(initialEvent.end_time));
        }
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

        const pattern = initialEvent.series_id ? initialEvent.repeat_pattern || "none" : "none";
        if (pattern.startsWith("custom:")) {
          setRepeatSelect("custom");
          setCustomDays(pattern.split(":")[1].split(",").map(Number));
        } else {
          setRepeatSelect(pattern);
          const customBaseDate = initialEvent.is_all_day
            ? getAllDayDateRange(initialEvent.start_time, initialEvent.end_time).startDay
            : new Date(initialEvent.start_time);
          setCustomDays([customBaseDate.getDay()]);
        }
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

        if (dragTimeRange) {
          setStartTime(dragTimeRange.start);
          setEndTime(dragTimeRange.end);
          setCustomDays([dragTimeRange.start.getDay()]);
        } else {
          const start = new Date();

          if (defaultBaseDate) {
            const isTodayBase =
              start.getFullYear() === defaultBaseDate.getFullYear() &&
              start.getMonth() === defaultBaseDate.getMonth() &&
              start.getDate() === defaultBaseDate.getDate();
            if (!isTodayBase) start.setFullYear(defaultBaseDate.getFullYear(), defaultBaseDate.getMonth(), defaultBaseDate.getDate());
          }

          const m = start.getMinutes();
          if (m < 30) start.setMinutes(30, 0, 0);
          else {
            start.setHours(start.getHours() + 1);
            start.setMinutes(0, 0, 0);
          }

          const end = new Date(start);
          end.setHours(start.getHours() + 1);
          setStartTime(start);
          setEndTime(end);
          setCustomDays([start.getDay()]);
        }
      }
    }
  }, [isOpen, initialEvent, dragTimeRange, defaultBaseDate, defaultTitle]);

  const isEndTimeInvalid = isAllDay ? endTime < startTime : endTime <= startTime;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        e.preventDefault();

        let hasChanges = false;
        if (!initialEvent) {
          hasChanges =
            title.trim() !== (defaultTitle || "") ||
            description.trim() !== "" ||
            location.trim() !== "" ||
            meetingUrl.trim() !== "";
        } else {
          hasChanges =
            title !== initialEvent.title ||
            description !== (initialEvent.description || "") ||
            location !== (initialEvent.location || "") ||
            meetingUrl !== (initialEvent.meeting_url || "") ||
            isAllDay !== initialEvent.is_all_day ||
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
  }, [isOpen, initialEvent, title, description, location, meetingUrl, isAllDay, color, isReadOnly, onClose, showConfirmDialog, defaultTitle]);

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

  const getFinalRepeatPattern = () => {
    if (repeatSelect === "custom") {
      if (customDays.length === 0) return "none";
      return `custom:${customDays.join(",")}`;
    }
    return repeatSelect;
  };

  const handleToggleAllDay = () => {
    if (isReadOnly) return;
    const nextAllDay = !isAllDay;
    setIsAllDay(nextAllDay);

    if (nextAllDay) {
      const s = new Date(startTime);
      s.setHours(0, 0, 0, 0);
      const e = new Date(startTime);
      e.setHours(23, 59, 59, 999);
      setStartTime(s);
      setEndTime(e);
    } else {
      const s = new Date(startTime);
      s.setHours(new Date().getHours() + 1, 0, 0, 0);
      const e = new Date(s);
      e.setHours(s.getHours() + 1, 0, 0, 0);
      setStartTime(s);
      setEndTime(e);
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
      setStartTime(newStart);
      if (diff > 0) {
        setEndTime(new Date(newStart.getTime() + diff));
      } else {
        setEndTime(new Date(newStart.getTime() + 60 * 60000));
      }
    }
  };

  const handleEndTimeChange = (newEnd: Date) => {
    if (isReadOnly) return;
    if (isAllDay) {
      const e = new Date(newEnd);
      e.setHours(23, 59, 59, 999);
      setEndTime(e);
    } else {
      setEndTime(newEnd);
    }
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
        setStartTime(newStart);
        setEndTime(newEnd);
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

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center px-4 bg-black/40 dark:bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[2.5rem] w-full max-w-xl shadow-2xl animate-fade-up flex flex-col max-h-[90vh]">
        <header className="px-6 py-5 border-b border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-white dark:bg-[#1e1e1e] shrink-0 rounded-t-[2.5rem]">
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

        <div className="p-6 md:p-8 overflow-y-auto no-scrollbar space-y-5 flex-1 min-h-0 w-full relative">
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
                isReadOnly ? "bg-transparent text-[#3d3b33] dark:text-white cursor-default" : "bg-transparent text-[#3d3b33] dark:text-white"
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
              <CustomDateTimePicker value={startTime} onChange={handleStartTimeChange} isAllDay={isAllDay} label="Starts" minDate={undefined} />
              <div className="flex-1 flex flex-col relative">
                <CustomDateTimePicker value={endTime} onChange={handleEndTimeChange} isAllDay={isAllDay} label="Ends" minDate={startTime} />
                {isEndTimeInvalid && !isReadOnly && (
                  <span className="absolute -bottom-4 left-1 text-[9px] text-red-500 font-bold uppercase tracking-widest animate-fade-in">
                    Must be after start time
                  </span>
                )}
              </div>
            </div>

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
          <footer className="px-6 py-5 border-t border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-end gap-3 bg-white dark:bg-[#1e1e1e] shrink-0 rounded-b-[2.5rem]">
            <button
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl font-bold text-[11px] uppercase tracking-widest text-[#888] hover:bg-gray-50 dark:hover:bg-[#2a2a2a] hover:text-[#3d3b33] dark:hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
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
  );
}