// frontend/components/home/HomeTaskProgress.tsx
"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import { useUiStore } from "@/store/uiStore";
import { Check, CheckCircle2, ListTodo } from "lucide-react";
import { usePathname } from "next/navigation";

interface TaskProgressData {
  routineTotal: number;
  routineDone: number;
  routinePct: number;
  normalLeft: number;
  normalDoneToday: number;
}

const CACHE_KEY = "chronoa_cache_home_task_progress_v2";

const getLocalYMD = (date: Date = new Date()) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const EMPTY_PROGRESS: TaskProgressData = {
  routineTotal: 0,
  routineDone: 0,
  routinePct: 0,
  normalLeft: 0,
  normalDoneToday: 0,
};

const readCachedProgress = (): { data: TaskProgressData; hasCache: boolean } => {
  if (typeof window === "undefined") {
    return { data: EMPTY_PROGRESS, hasCache: false };
  }
  try {
    // Ignore stale cache if the user signed out in this browser
    if (localStorage.getItem("chronoa_user_name") === null) {
      return { data: EMPTY_PROGRESS, hasCache: false };
    }
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { data: EMPTY_PROGRESS, hasCache: false };
    const parsed = JSON.parse(raw);
    const isSameDay = parsed?.date === getLocalYMD();
    return {
      data: {
        routineTotal: Number(parsed?.routineTotal) || 0,
        routineDone: Number(parsed?.routineDone) || 0,
        routinePct: Number(parsed?.routinePct) || 0,
        normalLeft: Number(parsed?.normalLeft) || 0,
        normalDoneToday: isSameDay ? Number(parsed?.normalDoneToday) || 0 : 0,
      },
      hasCache: true,
    };
  } catch {
    return { data: EMPTY_PROGRESS, hasCache: false };
  }
};

const readInitialTaskProgress = () => {
  if (typeof window === "undefined" || !useUiStore.getState().hasDashboardMounted) {
    return { data: EMPTY_PROGRESS, loading: true };
  }
  const { data, hasCache } = readCachedProgress();
  return { data, loading: !hasCache };
};

export default function HomeTaskProgress() {
  const { showHomeTaskProgress } = useUiStore();
  const pathname = usePathname();

  const [initialProgress] = useState(readInitialTaskProgress);
  const [progress, setProgress] = useState<TaskProgressData>(initialProgress.data);
  const [loading, setLoading] = useState(initialProgress.loading);

  const [isExpanded, setIsExpanded] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const widgetRef = useRef<HTMLDivElement>(null);
  const lastFetchRef = useRef<number>(0);

  const showFull = isExpanded || isHovered;
  const hasRoutine = progress.routineTotal > 0;
  const hasTasks = progress.normalLeft > 0 || progress.normalDoneToday > 0;

  useEffect(() => {
    const { data, hasCache } = readCachedProgress();
    if (hasCache) {
      setProgress(data);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasRoutine && !hasTasks && isExpanded) {
      setIsExpanded(false);
    }
  }, [hasRoutine, hasTasks, isExpanded]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (widgetRef.current && !widgetRef.current.contains(e.target as Node)) {
        setIsExpanded(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, []);

  const fetchTasks = useCallback(
    async (force = false) => {
      if (!showHomeTaskProgress) return;
      const now = Date.now();
      if (!force && now - lastFetchRef.current < 1500) return;
      lastFetchRef.current = now;

      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const { data } = await supabase
        .from("tasks")
        .select("task_type, is_completed, completed_at, deleted_at")
        .eq("user_id", user.id)
        .is("deleted_at", null);

      if (data) {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const todayStartMs = todayStart.getTime();

        const routines = data.filter((t) => t.task_type === "routine");
        const normals = data.filter((t) => t.task_type === "normal");

        const routineTotal = routines.length;
        const routineDone = routines.filter((t) => t.is_completed).length;
        const routinePct = routineTotal === 0 ? 0 : Math.round((routineDone / routineTotal) * 100);

        const normalLeft = normals.filter((t) => !t.is_completed).length;
        const normalDoneToday = normals.filter(
          (t) => t.is_completed && t.completed_at && new Date(t.completed_at).getTime() >= todayStartMs
        ).length;

        const nextProgress: TaskProgressData = {
          routineTotal,
          routineDone,
          routinePct,
          normalLeft,
          normalDoneToday,
        };

        setProgress((prev) =>
          JSON.stringify(prev) === JSON.stringify(nextProgress) ? prev : nextProgress
        );

        try {
          localStorage.setItem(
            CACHE_KEY,
            JSON.stringify({ ...nextProgress, date: getLocalYMD() })
          );
          localStorage.removeItem("chronoa_cache_home_task_routine_pct");
          localStorage.removeItem("chronoa_cache_home_task_normal_left");
        } catch {}
      }
      setLoading(false);
    },
    [showHomeTaskProgress]
  );

  useEffect(() => {
    if (!showHomeTaskProgress) return;

    fetchTasks(true);

    const channel = supabase
      .channel("home_tasks_progress")
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, () => fetchTasks(true))
      .subscribe();

    const handleFocusAndVisibility = () => {
      if (document.visibilityState === "visible") {
        fetchTasks(false);
      }
    };

    window.addEventListener("focus", handleFocusAndVisibility);
    document.addEventListener("visibilitychange", handleFocusAndVisibility);
    const intervalId = setInterval(() => fetchTasks(false), 5 * 60 * 1000);

    return () => {
      supabase.removeChannel(channel);
      window.removeEventListener("focus", handleFocusAndVisibility);
      document.removeEventListener("visibilitychange", handleFocusAndVisibility);
      clearInterval(intervalId);
    };
  }, [showHomeTaskProgress, fetchTasks]);

  useEffect(() => {
    if (showHomeTaskProgress && pathname === "/home") {
      fetchTasks(false);
    }
  }, [pathname, showHomeTaskProgress, fetchTasks]);

  if (!showHomeTaskProgress || loading || (!hasRoutine && !hasTasks)) return null;

  const isSingleSection = hasRoutine !== hasTasks;

  const renderRoutineSection = (isSingle: boolean) => (
    <div className={`flex items-center ${!isSingle && showFull ? "w-full" : "w-auto"}`}>
      <div className="relative flex items-center justify-center w-9 h-9 md:w-10 md:h-10 shrink-0 transition-transform duration-500 bg-white/20 dark:bg-black/40 rounded-full">
        <svg className="absolute inset-0 w-9 h-9 md:w-10 md:h-10 transform -rotate-90" viewBox="0 0 36 36">
          <circle
            cx="18"
            cy="18"
            r="16"
            fill="none"
            className="stroke-[#e0ddd5]/50 dark:stroke-white/10"
            strokeWidth="3"
          />
          {progress.routinePct > 0 && (
            <circle
              cx="18"
              cy="18"
              r="16"
              fill="none"
              className="stroke-[#7ca982] transition-all duration-1000 ease-out"
              strokeWidth="3"
              strokeDasharray="100"
              strokeDashoffset={100 - progress.routinePct}
              strokeLinecap="round"
            />
          )}
        </svg>
        <span className="text-[8px] md:text-[9px] font-bold text-[#3d3b33] dark:text-white tabular-nums">
          {progress.routinePct}%
        </span>
      </div>

      <div
        className={`flex flex-col justify-center transition-all duration-500 ease-in-out ${
          showFull
            ? isSingle
              ? "ml-2.5 md:ml-3 opacity-100 max-w-[160px]"
              : "ml-3 opacity-100 max-w-[140px]"
            : "ml-0 opacity-0 max-w-0"
        } overflow-hidden whitespace-nowrap`}
      >
        <span className="text-[10px] font-bold uppercase tracking-widest text-[#7ca982] dark:text-[#8cbd92] flex items-center gap-1 leading-tight">
          <CheckCircle2 size={12} /> Routine
        </span>
        <span className="text-xs md:text-sm font-medium text-[#3d3b33] dark:text-[#f0f0f0] leading-tight mt-0.5">
          {progress.routineDone} of {progress.routineTotal} done
        </span>
      </div>
    </div>
  );

  const renderTasksSection = (isSingle: boolean) => {
    const hasPendingTasks = progress.normalLeft >= 1;

    return (
      <div className={`flex items-center ${!isSingle && showFull ? "w-full" : "w-auto"}`}>
        <div
          className={`w-9 h-9 md:w-10 md:h-10 flex items-center justify-center rounded-full shrink-0 transition-all duration-500 ${
            hasPendingTasks
              ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-md"
              : "bg-[#7ca982] dark:bg-[#6a9a70] text-white shadow-md"
          }`}
        >
          {hasPendingTasks ? (
            <span className="text-[14px] md:text-[15px] font-semibold tabular-nums">{progress.normalLeft}</span>
          ) : (
            <Check size={16} strokeWidth={3} className="md:w-[18px] md:h-[18px]" />
          )}
        </div>

        <div
          className={`flex flex-col justify-center transition-all duration-500 ease-in-out ${
            showFull
              ? isSingle
                ? "ml-2.5 md:ml-3 opacity-100 max-w-[160px]"
                : "ml-3 opacity-100 max-w-[140px]"
              : "ml-0 opacity-0 max-w-0"
          } overflow-hidden whitespace-nowrap`}
        >
          <span
            className={`text-[10px] font-bold uppercase tracking-widest flex items-center gap-1 leading-tight ${
              hasPendingTasks
                ? "text-[#c2956e] dark:text-[#d1a784]"
                : "text-[#7ca982] dark:text-[#8cbd92]"
            }`}
          >
            <ListTodo size={12} /> Tasks
          </span>
          <span className="text-xs md:text-sm font-medium text-[#3d3b33] dark:text-[#f0f0f0] leading-tight mt-0.5">
            {hasPendingTasks ? "Remaining" : "All Caught Up"}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={widgetRef}
      onClick={() => setIsExpanded(!isExpanded)}
      onMouseEnter={() => {
        if (window.matchMedia("(hover: hover)").matches) setIsHovered(true);
      }}
      onMouseLeave={() => {
        if (window.matchMedia("(hover: hover)").matches) setIsHovered(false);
      }}
      className={`flex bg-white/20 dark:bg-black/30 hover:bg-white/30 dark:hover:bg-black/40 backdrop-blur-xl border border-white/40 dark:border-white/10 transition-all duration-500 ease-in-out shadow-[0_8px_30px_rgb(0,0,0,0.08)] cursor-pointer overflow-hidden rounded-[2rem] z-40 ${
        isSingleSection
          ? showFull
            ? "flex-row items-center p-1.5 md:p-2 pr-4 md:pr-5 h-[48px] md:h-[56px] max-w-[220px] md:max-w-[240px]"
            : "flex-row items-center p-1.5 md:p-2 h-[48px] md:h-[56px] max-w-[48px] md:max-w-[56px]"
          : showFull
          ? "flex-col items-start p-4 md:p-5 gap-3 w-[188px] md:w-[208px]"
          : "flex-row items-center p-1.5 md:p-2 h-[48px] md:h-[56px] w-[90px] md:w-[104px] gap-1.5 md:gap-2"
      }`}
    >
      {hasRoutine && renderRoutineSection(isSingleSection)}

      {!isSingleSection && (
        <div
          className={`transition-all duration-500 ease-in-out bg-[#3d3b33]/15 dark:bg-white/15 ${
            showFull ? "w-full h-px opacity-100" : "hidden opacity-0"
          }`}
        />
      )}

      {hasTasks && renderTasksSection(isSingleSection)}
    </div>
  );
}