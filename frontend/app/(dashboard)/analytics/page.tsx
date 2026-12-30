// frontend/app/(dashboard)/analytics/page.tsx
"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { supabase } from "@/lib/supabase";
import {
  Sparkles,
  CheckCircle2,
  Timer,
  Flame,
  PenTool,
  Info,
  X,
  BarChart2,
  Target,
  Search,
  ChevronDown,
  ChevronRight,
  Check,
} from "lucide-react";
import StatCard from "@/components/analytics/StatCard";
import ProductivityChart from "@/components/analytics/ProductivityChart";
import FocusDistribution from "@/components/analytics/FocusDistribution";
import TimeOfDayRadar from "@/components/analytics/TimeOfDayRadar";
import ActivityHeatmap from "@/components/analytics/ActivityHeatmap";
import RankBadge from "@/components/analytics/RankBadge";

export interface DailyRecord {
  date: string;
  tasks: { title: string; completed_at: string; task_type: string }[];
  sessions: { title: string; duration_seconds: number; created_at?: string }[];
  taskCount: number;
  focusMinutes: number;
}

export interface AnalyticsData {
  totalFilteredTasks: number;
  totalFocusMinutes: number;
  currentStreak: number;
  bestStreak: number;
  journalCurrentStreak: number;
  journalBestStreak: number;
  dailyMap: Record<string, DailyRecord>;
  rawSessions: any[];
  levelInfo: {
    level: number;
    rank: string;
    progress: number;
    xp: number;
    nextRankXp: number;
    isMaxRank: boolean;
  };
}

// Keep minLevel aligned with each rank's minXp so stored celebration levels match the UI thresholds
export const RANKS = [
  { name: "Novice", minLevel: 1, minXp: 0 },
  { name: "Apprentice", minLevel: 4, minXp: 450 },
  { name: "Scholar", minLevel: 7, minXp: 1800 },
  { name: "Adept", minLevel: 10, minXp: 4050 },
  { name: "Blossom", minLevel: 16, minXp: 11111 },
  { name: "Grandmaster", minLevel: 21, minXp: 20000 },
  { name: "Legend", minLevel: 31, minXp: 45000 },
  { name: "Chronoa Ascendant", minLevel: 51, minXp: 125000 },
];

const getRankForXp = (xp: number) =>
  [...RANKS].reverse().find((r) => xp >= r.minXp) || RANKS[0];

const getRankForLevel = (lvl: number) =>
  [...RANKS].reverse().find((r) => lvl >= r.minLevel)?.name || "Novice";

const getLevelForXp = (xp: number) => {
  const rawLevel = Math.floor(Math.sqrt(xp / 50)) + 1;
  const rankObj = getRankForXp(xp);
  const rankIndex = RANKS.findIndex((r) => r.name === rankObj.name);
  const nextRankObj = RANKS[rankIndex + 1];

  const clampedLow = Math.max(rawLevel, rankObj.minLevel);
  return nextRankObj ? Math.min(clampedLow, nextRankObj.minLevel - 1) : clampedLow;
};

const RANK_MESSAGES: Record<string, string> = {
  Novice: "Your journey begins.",
  Apprentice: "You are mastering the basics.",
  Scholar: "Wisdom guides your workflow.",
  Adept: "Balance and consistency achieved.",
  Blossom: "Your productivity is in full bloom.",
  Grandmaster: "A true master of time and focus.",
  Legend: "Your dedication is legendary.",
  "Chronoa Ascendant": "You have transcended time itself.",
};

const escapeRegExp = (string: string) => {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

const TaskTreeNode = ({
  node,
  selectedIds,
  onToggle,
  searchQuery,
  parentSelected = false,
  expandedTrackNodes,
  onToggleExpand,
}: any) => {
  const hasMatchInChildren = (n: any, query: string): boolean => {
    if (!query || !n.children) return false;
    const q = query.toLowerCase();
    return n.children.some(
      (c: any) => c.title.toLowerCase().includes(q) || hasMatchInChildren(c, query)
    );
  };

  const isMatchInDescendants = searchQuery && hasMatchInChildren(node, searchQuery);

  const isExpanded = isMatchInDescendants
    ? true
    : expandedTrackNodes[node.id] !== undefined
    ? expandedTrackNodes[node.id]
    : node.descendantCount <= 5;

  const isSelected = selectedIds.has(node.id) || parentSelected;

  const hasMatchingDescendant = (n: any): boolean => {
    if (n.title.toLowerCase().includes(searchQuery.toLowerCase())) return true;
    return n.children.some((c: any) => hasMatchingDescendant(c));
  };

  const isVisible = !searchQuery || hasMatchingDescendant(node);

  if (!isVisible) return null;

  const renderTitle = () => {
    if (searchQuery) {
      const parts = node.title.split(new RegExp(`(${escapeRegExp(searchQuery)})`, "gi"));
      return parts.map((part: string, i: number) =>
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
    }
    return node.title;
  };

  return (
    <div className="flex flex-col">
      <div
        className="flex items-center gap-2 py-2.5 px-3 hover:bg-[#f7f5f0] dark:hover:bg-[#222] rounded-xl transition-colors group cursor-pointer"
        onClick={() => {
          if (!parentSelected) onToggle(node.id);
        }}
      >
        <button
          disabled={parentSelected}
          className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-all shrink-0 ${
            parentSelected
              ? "opacity-50 cursor-not-allowed bg-[#7ca982] border-[#7ca982]"
              : isSelected
              ? "bg-[#7ca982] border-[#7ca982]"
              : "bg-white dark:bg-[#1a1a1a] border-[#d4d0c8] dark:border-[#555] group-hover:border-[#7ca982]"
          }`}
        >
          {isSelected && <Check size={12} className="text-white" strokeWidth={3} />}
        </button>

        {node.children && node.children.length > 0 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(node.id, !isExpanded);
            }}
            className="shrink-0 -ml-1 text-[#b0ad9a] hover:text-[#c2956e] dark:hover:text-[#d1a784] transition-colors p-1"
          >
            {isExpanded ? (
              <ChevronDown size={14} />
            ) : (
              <ChevronRight size={14} className="opacity-40 group-hover:opacity-100" />
            )}
          </button>
        )}

        <span
          className={`text-[14px] font-medium truncate ${
            parentSelected ? "opacity-60" : ""
          } text-[#3d3b33] dark:text-[#f0f0f0]`}
        >
          {renderTitle()}
        </span>
      </div>

      {isExpanded && node.children && node.children.length > 0 && (
        <div className="ml-[18px] pl-4 border-l border-[#e0ddd5] dark:border-[#333] mt-1 space-y-1">
          {node.children.map((child: any) => (
            <TaskTreeNode
              key={child.id}
              node={child}
              selectedIds={selectedIds}
              onToggle={onToggle}
              searchQuery={searchQuery}
              parentSelected={isSelected}
              expandedTrackNodes={expandedTrackNodes}
              onToggleExpand={onToggleExpand}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default function AnalyticsPage() {
  const [rawTasks, setRawTasks] = useState<any[]>([]);
  const [rawSessions, setRawSessions] = useState<any[]>([]);
  const [rawJournals, setRawJournals] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [filterType, setFilterType] = useState<"all" | "routine" | "normal">("all");
  const [isRankModalOpen, setIsRankModalOpen] = useState(false);

  // Celebration State
  const [showRankUp, setShowRankUp] = useState(false);
  const [newRankName, setNewRankName] = useState("");
  const lastCheckedLevelRef = useRef<number | null>(null);
  const checkingCelebrationRef = useRef(false);

  const [isTrackerModalOpen, setIsTrackerModalOpen] = useState(false);
  const [selectedTrackedIds, setSelectedTrackedIds] = useState<Set<string>>(new Set());
  const [trackerSearch, setTrackerSearch] = useState("");
  const [expandedTrackNodes, setExpandedTrackNodes] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setSelectedTrackedIds(new Set());
    setTrackerSearch("");
  }, [filterType]);

  useEffect(() => {
    let hasCache = false;
    const cachedTasks = localStorage.getItem("chronoa_cache_rawTasks_v2");
    const cachedSessions = localStorage.getItem("chronoa_cache_rawSessions");
    const cachedJournals = localStorage.getItem("chronoa_cache_rawJournals");
    const cachedExpandedNodes = localStorage.getItem("chronoa_tracker_expanded_nodes");

    if (cachedExpandedNodes) {
      try {
        setExpandedTrackNodes(JSON.parse(cachedExpandedNodes));
      } catch (e) {}
    }

    if (cachedTasks && cachedSessions && cachedJournals) {
      try {
        setRawTasks(JSON.parse(cachedTasks));
        setRawSessions(JSON.parse(cachedSessions));
        setRawJournals(JSON.parse(cachedJournals));
        setLoading(false);
        hasCache = true;
      } catch (e) {}
    }

    const fetchRawData = async () => {
      if (!hasCache) setLoading(true);
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const routineHistoryQuery = supabase
        .from("routine_history")
        .select("id, task_id, task_title, completed_at")
        .eq("user_id", user.id);

      const [tasksRes, sessionsRes, journalRes, rhRes] = await Promise.all([
        supabase
          .from("tasks")
          .select("id, title, parent_id, task_type, is_completed, completed_at, deleted_at")
          .eq("user_id", user.id)
          .is("deleted_at", null),
        supabase
          .from("time_sessions")
          .select("duration_seconds, created_at, title")
          .eq("user_id", user.id),
        supabase
          .from("journal_entries")
          .select("entry_date")
          .eq("user_id", user.id)
          .is("deleted_at", null),
        routineHistoryQuery,
      ]);

      let finalRhData: { id: any; task_id?: any; task_title: any; completed_at: any }[] | null =
        rhRes.data;
      if (rhRes.error) {
        const fallbackRh = await supabase
          .from("routine_history")
          .select("id, task_title, completed_at")
          .eq("user_id", user.id);
        finalRhData = fallbackRh.data;
      }

      const historicalRoutines = (finalRhData || []).map((rh: any) => ({
        id: `rh_${rh.id}`,
        original_task_id: rh.task_id,
        title: rh.task_title,
        parent_id: null,
        task_type: "routine",
        is_completed: true,
        completed_at: rh.completed_at,
        deleted_at: null,
      }));

      const newTasks = [...(tasksRes.data || []), ...historicalRoutines];
      const newSessions = sessionsRes.data || [];
      const newJournals = journalRes.data || [];

      setRawTasks(newTasks);
      setRawSessions(newSessions);
      setRawJournals(newJournals);

      localStorage.setItem("chronoa_cache_rawTasks_v2", JSON.stringify(newTasks));
      localStorage.setItem("chronoa_cache_rawSessions", JSON.stringify(newSessions));
      localStorage.setItem("chronoa_cache_rawJournals", JSON.stringify(newJournals));

      setLoading(false);
    };

    fetchRawData();
  }, []);

  useEffect(() => {
    if (isRankModalOpen || isTrackerModalOpen || showRankUp) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isRankModalOpen, isTrackerModalOpen, showRankUp]);

  const toggleSelection = (id: string) => {
    setSelectedTrackedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleNodeExpand = (id: string, expanded: boolean) => {
    setExpandedTrackNodes((prev) => {
      const next = { ...prev, [id]: expanded };
      localStorage.setItem("chronoa_tracker_expanded_nodes", JSON.stringify(next));
      return next;
    });
  };

  const taskTree = useMemo(() => {
    if (filterType === "all") return [];
    const items = rawTasks.filter((t) => t.task_type === filterType && !t.id.startsWith("rh_"));
    const map = new Map<string, any>();

    items.forEach((t) => map.set(t.id, { ...t, children: [], descendantCount: 0 }));

    const roots: any[] = [];
    items.forEach((t) => {
      if (t.parent_id && map.has(t.parent_id)) {
        map.get(t.parent_id).children.push(map.get(t.id));
      } else {
        roots.push(map.get(t.id));
      }
    });

    const calculateDescendants = (node: any) => {
      let count = 0;
      for (const child of node.children) {
        count += 1 + calculateDescendants(child);
      }
      node.descendantCount = count;
      return count;
    };

    roots.forEach((root) => calculateDescendants(root));

    return roots;
  }, [rawTasks, filterType]);

  const data = useMemo<AnalyticsData | null>(() => {
    if (loading && rawTasks.length === 0) return null;

    let baseTasks = rawTasks.filter((t) => filterType === "all" || t.task_type === filterType);
    const trackedIds = new Set<string>();
    const trackedTitles = new Set<string>();

    if (selectedTrackedIds.size > 0) {
      const collect = (id: string) => {
        trackedIds.add(id);
        const t = rawTasks.find((x) => x.id === id && !x.id.startsWith("rh_"));
        if (t && t.title) trackedTitles.add(t.title.trim());
        rawTasks
          .filter((x) => x.parent_id === id && !x.id.startsWith("rh_"))
          .forEach((child) => collect(child.id));
      };
      selectedTrackedIds.forEach((id) => collect(id));

      baseTasks = baseTasks.filter(
        (t) =>
          trackedIds.has(t.id) ||
          (t.original_task_id && trackedIds.has(t.original_task_id)) ||
          (t.id.startsWith("rh_") && trackedTitles.has(t.title.trim()))
      );
    }

    const copyOfCompletedTasks = baseTasks.filter((t) => t.is_completed && t.completed_at);

    let mappedSessions: any[] = [];
    if (selectedTrackedIds.size > 0) {
      mappedSessions = rawSessions
        .filter((s) => {
          const title = s.title || "";
          const main = title.split(":")[0].trim();
          return trackedTitles.has(main) || trackedTitles.has(title);
        })
        .map((s) => {
          const title = s.title || "";
          const main = title.split(":")[0].trim();
          if (trackedTitles.has(main) && title.includes(":")) {
            const sub = title.substring(title.indexOf(":") + 1).trim();
            return { ...s, title: sub || main };
          }
          return s;
        });
    } else {
      mappedSessions = rawSessions.map((s) => {
        const title = s.title || "";
        return { ...s, title: title.split(":")[0].trim() };
      });
    }

    const globalCompletedTasks = rawTasks.filter((t) => t.is_completed && t.completed_at).length;
    const globalFocusSeconds = rawSessions.reduce((acc, s) => acc + s.duration_seconds, 0);
    const globalFocusMinutes = Math.floor(globalFocusSeconds / 60);
    const totalJournals = rawJournals.length;

    const xp = globalCompletedTasks * 3 + globalFocusMinutes * 1 + totalJournals * 10;
    const currentRankObj = getRankForXp(xp);
    const level = getLevelForXp(xp);
    const currentRankIndex = RANKS.findIndex((r) => r.name === currentRankObj.name);
    const nextRankObj = RANKS[currentRankIndex + 1];

    let rankProgress = 100;
    let nextRankXp = currentRankObj.minXp;

    if (nextRankObj) {
      const xpIntoRank = xp - currentRankObj.minXp;
      const rankXpRequirement = nextRankObj.minXp - currentRankObj.minXp;
      rankProgress = Math.min(100, Math.max(0, (xpIntoRank / rankXpRequirement) * 100));
      nextRankXp = nextRankObj.minXp;
    }

    const getLocalYMD = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
    const dailyMap: Record<string, DailyRecord> = {};
    const ensureDay = (ymd: string) => {
      if (!dailyMap[ymd])
        dailyMap[ymd] = { date: ymd, tasks: [], sessions: [], taskCount: 0, focusMinutes: 0 };
    };

    copyOfCompletedTasks.forEach((t) => {
      if (!t.completed_at) return;
      const ymd = getLocalYMD(new Date(t.completed_at));
      ensureDay(ymd);
      dailyMap[ymd].tasks.push({
        title: t.title,
        completed_at: t.completed_at,
        task_type: t.task_type,
      });
      dailyMap[ymd].taskCount++;
    });

    mappedSessions.forEach((s) => {
      if (!s.created_at) return;
      const ymd = getLocalYMD(new Date(s.created_at));
      const mins = Math.floor(s.duration_seconds / 60);
      ensureDay(ymd);
      dailyMap[ymd].sessions.push({
        title: s.title || "Focus Session",
        duration_seconds: s.duration_seconds,
        created_at: s.created_at,
      });
      dailyMap[ymd].focusMinutes += mins;
    });

    const calculateStreak = (daySet: Set<string>) => {
      let current = 0,
        best = 0;
      const todayYmd = getLocalYMD(new Date());
      const yesterdayDate = new Date();
      yesterdayDate.setDate(yesterdayDate.getDate() - 1);

      let checkDate = new Date();
      if (!daySet.has(todayYmd)) checkDate = yesterdayDate;

      while (daySet.has(getLocalYMD(checkDate))) {
        current++;
        checkDate.setDate(checkDate.getDate() - 1);
      }

      const sorted = Array.from(daySet).sort(
        (a, b) => new Date(a).getTime() - new Date(b).getTime()
      );
      if (sorted.length > 0) {
        let maxS = 1,
          curS = 1;
        for (let i = 1; i < sorted.length; i++) {
          const diffDays = Math.round(
            (new Date(sorted[i]).getTime() - new Date(sorted[i - 1]).getTime()) /
              (1000 * 60 * 60 * 24)
          );
          if (diffDays === 1) {
            curS++;
            if (curS > maxS) maxS = curS;
          } else if (diffDays > 1) {
            curS = 1;
          }
        }
        best = maxS;
      }
      return { current, best };
    };

    const activeDays = new Set(Object.keys(dailyMap));
    const journalDays = new Set(rawJournals.map((j) => j.entry_date).filter(Boolean));

    const activityStreak = calculateStreak(activeDays);
    const journalStreak = calculateStreak(journalDays);
    const filteredFocusMinutes = mappedSessions.reduce(
      (acc, s) => acc + Math.floor(s.duration_seconds / 60),
      0
    );

    return {
      totalFilteredTasks: copyOfCompletedTasks.length,
      totalFocusMinutes: filteredFocusMinutes,
      currentStreak: activityStreak.current,
      bestStreak: activityStreak.best,
      journalCurrentStreak: journalStreak.current,
      journalBestStreak: journalStreak.best,
      dailyMap,
      rawSessions: mappedSessions,
      levelInfo: {
        level,
        rank: currentRankObj.name,
        progress: rankProgress,
        xp,
        nextRankXp,
        isMaxRank: !nextRankObj,
      },
    };
  }, [rawTasks, rawSessions, rawJournals, loading, filterType, selectedTrackedIds]);

  const currentLevel = data?.levelInfo.level;
  const currentRank = data?.levelInfo.rank;

  // Handle Rank Up Celebration (Syncing with DB)
  useEffect(() => {
    if (currentLevel === undefined || !currentRank || loading) return;
    if (lastCheckedLevelRef.current === currentLevel || checkingCelebrationRef.current) return;

    const checkCelebration = async () => {
      checkingCelebrationRef.current = true;
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return;

        const { data: profile, error: profileErr } = await supabase
          .from("profiles")
          .select("last_celebrated_level")
          .eq("id", user.id)
          .single();

        if (profileErr) return;

        const lastCelebratedLevel = profile?.last_celebrated_level || 0;
        const lastCelebratedRank = getRankForLevel(lastCelebratedLevel);

        if (currentLevel > lastCelebratedLevel) {
          if (currentLevel > 1 && currentRank !== lastCelebratedRank) {
            setNewRankName(currentRank);
            setShowRankUp(true);
          }
          await supabase
            .from("profiles")
            .update({ last_celebrated_level: currentLevel })
            .eq("id", user.id);
        }

        lastCheckedLevelRef.current = currentLevel;
      } finally {
        checkingCelebrationRef.current = false;
      }
    };

    checkCelebration();
  }, [currentLevel, currentRank, loading]);

  if (loading && rawTasks.length === 0) {
    return (
      <div className="min-h-full flex flex-col items-center justify-center gap-4 animate-pulse pt-32">
        <Sparkles className="text-[#c2956e] w-8 h-8" />
        <span className="text-xs font-bold uppercase tracking-widest text-[#888]">
          Analyzing Data...
        </span>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col overflow-hidden bg-[#f7f5f0] dark:bg-[#121212]">
      {/* Celebration Overlay */}
      {showRankUp && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-white/95 dark:bg-black/95 backdrop-blur-md animate-fade-in px-4">
          <div className="absolute inset-0 overflow-hidden pointer-events-none flex items-center justify-center">
            <div className="absolute w-[600px] h-[600px] bg-[#c2956e]/20 dark:bg-[#b0855f]/20 rounded-full blur-[100px] animate-pulse" />
          </div>
          <div className="relative z-10 flex flex-col items-center text-center animate-fade-up">
            <RankBadge rank={newRankName} className="w-48 h-48 md:w-64 md:h-64 mb-8 drop-shadow-2xl" />
            <h2 className="text-4xl md:text-5xl font-serif text-[#3d3b33] dark:text-[#f0f0f0] mb-3 tracking-tight">
              Rank Up!
            </h2>
            <p className="text-xl md:text-2xl font-medium text-[#c2956e] dark:text-[#d1a784] mb-2">
              {newRankName}
            </p>
            <p className="text-sm md:text-base text-[#888] dark:text-[#a0a0a0] max-w-md mx-auto mb-10 italic">
              &quot;{RANK_MESSAGES[newRankName] || "You are ascending."}&quot;
            </p>
            <button
              onClick={() => setShowRankUp(false)}
              className="px-8 py-3.5 bg-[#c2956e] dark:bg-[#b0855f] text-white rounded-2xl text-xs font-bold uppercase tracking-[0.2em] shadow-xl hover:scale-105 transition-transform"
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* Fixed Header Layer */}
      <div className="px-4 md:px-8 lg:px-10 pt-4 md:pt-8 lg:pt-10 pb-4 shrink-0">
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 shrink-0 w-full mb-0">
          <div className="flex items-center justify-between w-full md:w-auto relative">
            <div
              className="flex items-center gap-2.5 text-[#3d3b33] dark:text-[#f0f0f0] cursor-pointer hover:opacity-80 transition-opacity"
              onClick={() =>
                document
                  .getElementById("analytics-scroll-container")
                  ?.scrollTo({ top: 0, behavior: "smooth" })
              }
            >
              <BarChart2 size={24} className="text-[#c2956e]" />
              <h1 className="text-2xl md:text-4xl font-serif font-medium tracking-tight">
                Analytics
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 md:gap-3 w-full md:w-auto overflow-x-auto no-scrollbar pb-1 md:pb-0 shrink-0 justify-start">
            {filterType !== "all" && (
              <button
                onClick={() => setIsTrackerModalOpen(true)}
                data-tooltip-id="global-tooltip"
                data-tooltip-content={`Track Specific ${
                  filterType === "routine" ? "Routines" : "Tasks"
                }`}
                className={`order-2 md:order-1 relative flex items-center justify-center w-[40px] h-[40px] md:w-[42px] md:h-[42px] rounded-xl transition-colors shadow-sm border shrink-0 ${
                  selectedTrackedIds.size > 0
                    ? "bg-[#c2956e] text-white border-[#c2956e]"
                    : "bg-white dark:bg-[#1a1a1a] text-[#888] border-[#e0ddd5] dark:border-[#333] hover:text-[#c2956e]"
                }`}
              >
                <Target size={18} />
                {selectedTrackedIds.size > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 border-2 border-[#f7f5f0] dark:border-[#121212] text-[8px] font-bold text-white">
                    {selectedTrackedIds.size}
                  </span>
                )}
              </button>
            )}

            <div className="order-1 md:order-2 flex w-max md:w-auto bg-[#ebe8e2]/50 dark:bg-[#1a1a1a] p-1.5 rounded-[1.25rem] border border-[#e0ddd5] dark:border-[#333] shadow-inner shrink-0">
              {["all", "routine", "normal"].map((f) => (
                <button
                  key={f}
                  onClick={() => setFilterType(f as any)}
                  className={`flex-1 md:flex-none flex items-center justify-center gap-2 px-4 md:px-5 py-2 md:py-2.5 rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all ${
                    filterType === f
                      ? "bg-white dark:bg-[#2a2a2a] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                      : "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white"
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
        </header>
      </div>

      {/* Scrollable Content Layer */}
      <div
        id="analytics-scroll-container"
        className="flex-1 overflow-y-scroll overflow-x-hidden no-scrollbar px-4 md:px-8 lg:px-10 pb-6 md:pb-12 flex flex-col gap-4 md:gap-8"
      >
        <div className="w-full bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[2.5rem] p-6 md:p-8 shadow-sm flex flex-col md:flex-row items-center gap-6 md:gap-10">
          <div className="flex items-center gap-6 shrink-0">
            <RankBadge rank={data?.levelInfo.rank || "Novice"} className="w-20 h-20" />
            <div>
              <div className="flex items-center gap-2 mb-1">
                <p className="text-[10px] text-[#c2956e] dark:text-[#b0855f] font-bold uppercase tracking-widest">
                  Chronoa Rank
                </p>
                <button onClick={() => setIsRankModalOpen(true)} className="outline-none p-1 -m-1">
                  <Info size={14} className="text-[#888] hover:text-[#c2956e] transition-colors" />
                </button>
              </div>
              <h2 className="text-2xl md:text-3xl font-medium text-[#3d3b33] dark:text-white leading-none font-serif">
                {data?.levelInfo.rank}
              </h2>
            </div>
          </div>

          <div className="flex-1 w-full mt-2 md:mt-0">
            <div className="flex justify-between items-end mb-2">
              <span className="text-xs font-medium text-[#888] dark:text-[#aaa]">
                Rank Progress
              </span>
              <span className="text-[10px] font-bold tracking-widest text-[#3d3b33] dark:text-[#e0e0e0] uppercase">
                {(data?.levelInfo.xp ?? 0).toLocaleString()}{" "}
                {data?.levelInfo.isMaxRank
                  ? "XP"
                  : `/ ${(data?.levelInfo.nextRankXp ?? 0).toLocaleString()} XP`}
              </span>
            </div>
            <div className="w-full h-3 bg-[#f0ede8] dark:bg-[#2a2a2a] rounded-full overflow-hidden border border-black/5 dark:border-white/5">
              <div
                className="h-full bg-gradient-to-r from-[#c2956e] to-[#a882c2] transition-all duration-1000 ease-out"
                style={{ width: `${data?.levelInfo.progress ?? 0}%` }}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-6">
          <StatCard
            title={
              selectedTrackedIds.size > 0
                ? "Tracked Tasks Done"
                : filterType === "all"
                ? "Tasks Done"
                : filterType === "routine"
                ? "Routines Done"
                : "Normal Tasks"
            }
            value={data?.totalFilteredTasks || 0}
            icon={CheckCircle2}
            color="sage"
          />
          <StatCard
            title="Focus Time"
            value={`${Math.floor((data?.totalFocusMinutes || 0) / 60)}h ${
              (data?.totalFocusMinutes || 0) % 60
            }m`}
            icon={Timer}
            color="amber"
          />
          <StatCard
            title="Activity Streak"
            value={`${data?.currentStreak || 0} Days`}
            subValue={data?.bestStreak}
            icon={Flame}
            color="purple"
          />
          <StatCard
            title="Journal Streak"
            value={`${data?.journalCurrentStreak || 0} Days`}
            subValue={data?.journalBestStreak}
            icon={PenTool}
            color="blue"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-6">
          <div className="lg:col-span-2">
            <ProductivityChart dailyMap={data?.dailyMap || {}} />
          </div>
          <div className="lg:col-span-1">
            <TimeOfDayRadar dailyMap={data?.dailyMap || {}} />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
          <ActivityHeatmap dailyMap={data?.dailyMap || {}} />
          <FocusDistribution rawSessions={data?.rawSessions || []} />
        </div>
      </div>

      {isTrackerModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center px-4">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={() => setIsTrackerModalOpen(false)}
          />
          <div className="bg-[#f7f5f0] dark:bg-[#161616] border border-[#e0ddd5] dark:border-[#333] w-full max-w-2xl rounded-[2.5rem] shadow-2xl relative z-10 flex flex-col overflow-hidden max-h-[85vh] animate-fade-up">
            <header className="px-8 py-6 border-b border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-white dark:bg-[#1a1a1a]">
              <div>
                <h3 className="text-2xl font-serif text-[#3d3b33] dark:text-white">
                  Track {filterType === "routine" ? "Routines" : "Tasks"}
                </h3>
                <p className="text-[10px] text-[#b0ad9a] dark:text-[#7a7a7a] font-bold uppercase tracking-widest mt-1">
                  Select specific items to analyze
                </p>
              </div>
              <button
                onClick={() => setIsTrackerModalOpen(false)}
                className="p-2 rounded-full bg-[#f0ede8] dark:bg-[#222] hover:bg-[#e0ddd5] dark:hover:bg-[#333] transition-colors text-[#3d3b33] dark:text-white"
              >
                <X size={20} />
              </button>
            </header>

            <div className="p-6 border-b border-[#e0ddd5] dark:border-[#2a2a2a] bg-[#f7f5f0] dark:bg-[#161616] shrink-0">
              <div className="relative">
                <Search
                  className="absolute left-4 top-1/2 -translate-y-1/2 text-[#b0ad9a]"
                  size={16}
                />
                <input
                  type="text"
                  placeholder="Search..."
                  value={trackerSearch}
                  onChange={(e) => setTrackerSearch(e.target.value)}
                  spellCheck={false}
                  className="w-full bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-2xl pl-11 pr-4 py-3 text-sm outline-none focus:border-[#c2956e] text-[#3d3b33] dark:text-[#f0f0f0] transition-all shadow-sm"
                />
              </div>
            </div>

            <div className="p-6 overflow-y-auto no-scrollbar flex-1 space-y-2 bg-white dark:bg-[#1a1a1a]">
              {taskTree.length > 0 ? (
                taskTree.map((node) => (
                  <TaskTreeNode
                    key={node.id}
                    node={node}
                    selectedIds={selectedTrackedIds}
                    onToggle={toggleSelection}
                    searchQuery={trackerSearch}
                    expandedTrackNodes={expandedTrackNodes}
                    onToggleExpand={toggleNodeExpand}
                  />
                ))
              ) : (
                <p className="text-center text-[#b0ad9a] dark:text-[#7a7a7a] text-sm italic">
                  No {filterType}s found.
                </p>
              )}
            </div>

            <footer className="px-8 py-5 border-t border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-[#f7f5f0] dark:bg-[#161616] shrink-0">
              <button
                onClick={() => setSelectedTrackedIds(new Set())}
                className="text-[10px] font-bold text-[#888] hover:text-[#3d3b33] dark:hover:text-white uppercase tracking-widest transition-colors"
              >
                Clear Selection
              </button>
              <button
                onClick={() => setIsTrackerModalOpen(false)}
                className="px-6 py-3 bg-[#c2956e] dark:bg-[#b0855f] text-white rounded-xl text-[10px] font-bold uppercase tracking-widest shadow-md hover:scale-105 transition-all"
              >
                Apply Tracker
              </button>
            </footer>
          </div>
        </div>
      )}

      {isRankModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center px-4">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={() => setIsRankModalOpen(false)}
          />
          <div className="bg-[#f7f5f0] dark:bg-[#161616] border border-[#e0ddd5] dark:border-[#333] w-full max-w-3xl rounded-[2.5rem] shadow-2xl relative z-10 flex flex-col overflow-hidden max-h-[85vh]">
            <header className="px-8 py-6 border-b border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-white dark:bg-[#1a1a1a]">
              <div>
                <h3 className="text-3xl font-serif text-[#3d3b33] dark:text-white">
                  Chronoa Ranks
                </h3>
                <p className="text-[10px] text-[#b0ad9a] dark:text-[#7a7a7a] font-bold uppercase tracking-widest mt-1">
                  Evolve through consistency
                </p>
              </div>
              <button
                onClick={() => setIsRankModalOpen(false)}
                className="p-2 rounded-full bg-[#f0ede8] dark:bg-[#222] hover:bg-[#e0ddd5] dark:hover:bg-[#333] transition-colors text-[#3d3b33] dark:text-white"
              >
                <X size={20} />
              </button>
            </header>

            <div className="p-8 overflow-y-auto overscroll-y-contain no-scrollbar space-y-8">
              <div className="flex gap-4 p-4 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#2a2a2a] rounded-2xl">
                <Info className="text-[#c2956e] shrink-0 mt-0.5" size={20} />
                <div className="text-sm text-[#3d3b33] dark:text-[#e0e0e0] leading-relaxed">
                  <span className="font-bold">How XP Works:</span> You earn XP automatically as you
                  use Chronoa.
                  <ul className="mt-4 flex flex-col sm:flex-row sm:items-center gap-y-3 gap-x-10">
                    <li className="flex items-center gap-2.5">
                      <div className="w-2 h-2 rounded-full bg-[#7ca982] shrink-0 shadow-[0_0_8px_rgba(124,169,130,0.3)]" />
                      <span className="text-[11px] font-bold uppercase tracking-widest text-[#3d3b33] dark:text-white whitespace-nowrap">
                        3 XP{" "}
                        <span className="text-[#888] dark:text-[#7a7a7a] font-medium ml-0.5">
                          / Task
                        </span>
                      </span>
                    </li>
                    <li className="flex items-center gap-2.5">
                      <div className="w-2 h-2 rounded-full bg-[#c2956e] shrink-0 shadow-[0_0_8px_rgba(194,149,110,0.3)]" />
                      <span className="text-[11px] font-bold uppercase tracking-widest text-[#3d3b33] dark:text-white whitespace-nowrap">
                        1 XP{" "}
                        <span className="text-[#888] dark:text-[#7a7a7a] font-medium ml-0.5">
                          / Focus Min
                        </span>
                      </span>
                    </li>
                    <li className="flex items-center gap-2.5">
                      <div className="w-2 h-2 rounded-full bg-[#6e90c2] shrink-0 shadow-[0_0_8px_rgba(110,144,194,0.3)]" />
                      <span className="text-[11px] font-bold uppercase tracking-widest text-[#3d3b33] dark:text-white whitespace-nowrap">
                        10 XP{" "}
                        <span className="text-[#888] dark:text-[#7a7a7a] font-medium ml-0.5">
                          / Journal
                        </span>
                      </span>
                    </li>
                  </ul>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                {RANKS.map((r, i) => (
                  <div
                    key={i}
                    className="flex flex-col items-center p-4 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#2a2a2a] rounded-[1.5rem] shadow-sm text-center"
                  >
                    <RankBadge rank={r.name} className="w-16 h-16 mb-4" />
                    <h4 className="font-bold text-[#3d3b33] dark:text-[#f0f0f0] text-sm mb-1">
                      {r.name}
                    </h4>
                    <span className="text-[10px] text-[#b0ad9a] dark:text-[#7a7a7a] uppercase tracking-widest font-semibold">
                      {r.minXp.toLocaleString()} XP
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}