// frontend/components/tasks/TaskSection.tsx
"use client";

import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { createPortal, flushSync } from "react-dom";
import { supabase } from "@/lib/supabase";
import { Task } from "@/types/app.types";
import RecursiveCheckbox from "../ui/RecursiveCheckbox";
import {
  Plus,
  Edit3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Check,
} from "lucide-react";
import { useUiStore } from "@/store/uiStore";

import {
  DndContext,
  DragOverlay,
  AutoScrollActivator,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  defaultDropAnimationSideEffects,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type Modifier,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";

interface Props {
  type: "routine" | "normal";
  title: string;
  viewMode?: "focus" | "archive" | "trash";
  searchQuery?: string;
}

function generateUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const restrictToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});

const findTaskNode = (nodes: Task[], id: string): Task | null => {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children && node.children.length > 0) {
      const found = findTaskNode(node.children, id);
      if (found) return found;
    }
  }
  return null;
};

const getNodeDepth = (allTasks: Task[], task: Task): number => {
  let depth = 0;
  let currentParentId = task.parent_id;
  while (currentParentId) {
    depth++;
    const parent = allTasks.find((t) => t.id === currentParentId);
    if (!parent) break;
    currentParentId = parent.parent_id;
  }
  return depth;
};

const countSubtasks = (node: Task): number => {
  if (!node.children || node.children.length === 0) return 0;
  let total = node.children.length;
  for (const child of node.children) {
    total += countSubtasks(child);
  }
  return total;
};

// Keep offline-queued parent inserts ahead of their child subtasks to satisfy FK order
const sortPendingInserts = (list: Task[]): Task[] => {
  const byId = new Map(list.map((t) => [t.id, t]));
  const result: Task[] = [];
  const visited = new Set<string>();

  const visit = (t: Task) => {
    if (visited.has(t.id)) return;
    visited.add(t.id);
    if (t.parent_id && byId.has(t.parent_id)) {
      visit(byId.get(t.parent_id)!);
    }
    result.push(t);
  };

  list.forEach(visit);
  return result;
};

const OVERLAY_COLOR_STYLES: Record<string, string> = {
  none: "bg-white/95 dark:bg-[#1e1e1e]/95 ring-1 ring-[#c2956e]/40 dark:ring-[#b0855f]/50",
  rose: "bg-rose-50/95 dark:bg-rose-950/95 ring-1 ring-rose-300 dark:ring-rose-800",
  amber: "bg-amber-50/95 dark:bg-amber-950/95 ring-1 ring-amber-300 dark:ring-amber-800",
  emerald: "bg-emerald-50/95 dark:bg-emerald-950/95 ring-1 ring-emerald-300 dark:ring-emerald-800",
  blue: "bg-blue-50/95 dark:bg-blue-950/95 ring-1 ring-blue-300 dark:ring-blue-800",
  purple: "bg-purple-50/95 dark:bg-purple-950/95 ring-1 ring-purple-300 dark:ring-purple-800",
};

function TaskDragOverlay({ task, depth }: { task: Task; depth: number }) {
  const baseColor = task.color && task.color !== "none" ? task.color : "none";
  const colorClass = OVERLAY_COLOR_STYLES[baseColor] || OVERLAY_COLOR_STYLES.none;
  const titleSize = depth === 0 ? "text-[15px]" : depth === 1 ? "text-[13.5px]" : "text-[12.5px]";
  const titleWeight = depth === 0 ? "font-[500]" : "font-[400]";
  const checkboxSize = depth === 0 ? "w-[18px] h-[18px]" : "w-[15px] h-[15px]";
  const checkboxRadius = depth === 0 ? "rounded-[5px]" : "rounded-[4px]";
  const subtaskCount = countSubtasks(task);

  return (
    <div
      className={`flex items-center gap-3 py-[7px] px-3 rounded-xl backdrop-blur-md shadow-[0_14px_34px_rgba(44,43,39,0.16)] dark:shadow-[0_14px_34px_rgba(0,0,0,0.65)] cursor-grabbing select-none ${colorClass}`}
    >
      <div className="p-2 md:p-1 -ml-3 md:-ml-2 -mr-1 md:mr-1 text-[#c2956e] dark:text-[#d1a784] shrink-0">
        <GripVertical size={14} />
      </div>

      <div
        className={`${checkboxSize} ${checkboxRadius} shrink-0 border flex items-center justify-center ${
          task.is_completed
            ? "bg-[#7ca982] dark:bg-[#6a9a70] border-[#7ca982]"
            : "border-[#d4d0c8] dark:border-[#555] bg-white dark:bg-[#1a1a1a]"
        }`}
      >
        {task.is_completed && (
          <Check size={depth === 0 ? 10 : 9} strokeWidth={3} className="text-white" />
        )}
      </div>

      <span
        className={`flex-1 min-w-0 py-0.5 break-words line-clamp-2 ${titleSize} ${titleWeight} ${
          task.is_completed
            ? "text-[#c4c0b8] dark:text-[#555] line-through"
            : "text-[#3d3b33] dark:text-[#e0e0e0]"
        }`}
      >
        {task.title}
      </span>

      {subtaskCount > 0 && (
        <span className="ml-auto shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#f7f5f0] dark:bg-[#2a2a2a] text-[#c2956e] dark:text-[#d1a784] border border-[#e0ddd5] dark:border-[#3a3a3a]">
          {subtaskCount} {subtaskCount === 1 ? "subtask" : "subtasks"}
        </span>
      )}
    </div>
  );
}

export default function TaskSection({ type, title, viewMode = "focus", searchQuery = "" }: Props) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [isEditMode, setIsEditMode] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [newTaskId, setNewTaskId] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [dropAnimEnabled, setDropAnimEnabled] = useState(true);

  const {
    taskArchiveDelay,
    moveCompletedToBottom,
    keepParentTaskAlive,
    addTaskAtTop,
    archiveLayout,
    archiveSort,
    mobileRoutineCollapsed,
    setMobileRoutineCollapsed,
    setActiveTaskIdWithMenu,
  } = useUiStore();

  const [now, setNow] = useState(Date.now());
  const sectionRef = useRef<HTMLDivElement>(null);

  const tasksRef = useRef<Task[]>(tasks);
  const isLoadingRef = useRef<boolean>(isLoading);
  isLoadingRef.current = isLoading;

  const userIdRef = useRef<string | null>(null);
  const isDraggingRef = useRef(false);

  // Ordered sync queue & optimistic overlay prevent slow/out-of-order requests from reverting UI
  const lastMutateTime = useRef<number>(0);
  const lastFetchRef = useRef<number>(0);
  const fetchSeqRef = useRef<number>(0);
  const syncChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSyncCountRef = useRef<number>(0);
  const needsTrailingFetchRef = useRef<boolean>(false);
  const trailingFetchTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasFailedSyncRef = useRef<boolean>(false);

  const pendingInsertsRef = useRef<Map<string, Task>>(new Map());
  const pendingPatchesRef = useRef<Map<string, Partial<Task>>>(new Map());
  const pendingDeletesRef = useRef<Set<string>>(new Set());
  const fieldVersionsRef = useRef<Map<string, number>>(new Map());
  const fetchTasksRef = useRef<(isBackgroundSync?: boolean) => Promise<void>>(async () => {});

  const markMutated = useCallback(() => {
    lastMutateTime.current = Date.now();
  }, []);

  const applyTasksUpdate = useCallback((updater: (prev: Task[]) => Task[]) => {
    const next = updater(tasksRef.current);
    if (next === tasksRef.current) return;
    tasksRef.current = next;
    setTasks(next);
  }, []);

  const resolveUserId = useCallback(async (): Promise<string | null> => {
    if (userIdRef.current) return userIdRef.current;
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user?.id) {
        userIdRef.current = session.user.id;
        return session.user.id;
      }
    } catch {}
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user?.id) {
        userIdRef.current = user.id;
        return user.id;
      }
    } catch {}
    return null;
  }, []);

  const recordPatch = useCallback((id: string, updates: Partial<Task>) => {
    const existing = pendingPatchesRef.current.get(id) || {};
    pendingPatchesRef.current.set(id, { ...existing, ...updates });

    const versions: Record<string, number> = {};
    (Object.keys(updates) as (keyof Task)[]).forEach((key) => {
      const keyStr = String(key);
      const verKey = `${id}:${keyStr}`;
      const nextVer = (fieldVersionsRef.current.get(verKey) || 0) + 1;
      fieldVersionsRef.current.set(verKey, nextVer);
      versions[keyStr] = nextVer;
    });
    return versions;
  }, []);

  const snapshotTaskPatch = useCallback((id: string) => {
    const patch = pendingPatchesRef.current.get(id);
    if (!patch) return null;
    const payload: Partial<Task> = { ...patch };
    const versions: Record<string, number> = {};
    (Object.keys(payload) as (keyof Task)[]).forEach((key) => {
      const keyStr = String(key);
      versions[keyStr] = fieldVersionsRef.current.get(`${id}:${keyStr}`) || 0;
    });
    return { payload, versions };
  }, []);

  const clearConfirmedFields = useCallback(
    (id: string, snapshotVersions: Record<string, number>) => {
      const existing = pendingPatchesRef.current.get(id);
      if (!existing) return;

      const next: Partial<Task> = { ...existing };
      let hasRemaining = false;

      (Object.keys(next) as (keyof Task)[]).forEach((key) => {
        const keyStr = String(key);
        const confirmedVer = snapshotVersions[keyStr];
        const latestVer = fieldVersionsRef.current.get(`${id}:${keyStr}`) || 0;
        if (confirmedVer !== undefined && latestVer <= confirmedVer) {
          delete next[key];
        } else {
          hasRemaining = true;
        }
      });

      if (hasRemaining) {
        pendingPatchesRef.current.set(id, next);
      } else {
        pendingPatchesRef.current.delete(id);
      }
    },
    []
  );

  const cleanupDeletedTaskMetadata = useCallback((ids: string[]) => {
    const idSet = new Set(ids);
    ids.forEach((id) => {
      pendingDeletesRef.current.delete(id);
      pendingInsertsRef.current.delete(id);
      pendingPatchesRef.current.delete(id);
    });
    Array.from(fieldVersionsRef.current.keys()).forEach((key) => {
      const sepIdx = key.indexOf(":");
      if (sepIdx !== -1 && idSet.has(key.slice(0, sepIdx))) {
        fieldVersionsRef.current.delete(key);
      }
    });
  }, []);

  const mergeServerTasks = useCallback((serverTasks: Task[]): Task[] => {
    const pendingDeletes = pendingDeletesRef.current;
    const pendingInserts = pendingInsertsRef.current;
    const pendingPatches = pendingPatchesRef.current;

    const merged = serverTasks
      .filter((t) => !pendingDeletes.has(t.id))
      .map((t) => {
        const patch = pendingPatches.get(t.id);
        return patch ? { ...t, ...patch } : t;
      });

    const seenIds = new Set(merged.map((t) => t.id));
    pendingInserts.forEach((task, id) => {
      if (!pendingDeletes.has(id) && !seenIds.has(id)) {
        const patch = pendingPatches.get(id);
        merged.push(patch ? { ...task, ...patch } : task);
        seenIds.add(id);
      }
    });

    merged.sort((a, b) => a.position - b.position);
    return merged;
  }, []);

  const enqueueSync = useCallback((op: () => Promise<void>) => {
    pendingSyncCountRef.current += 1;
    syncChainRef.current = syncChainRef.current
      .then(async () => {
        try {
          await op();
        } catch (err) {
          console.error("Task sync error:", err);
          hasFailedSyncRef.current = true;
        }
      })
      .finally(() => {
        pendingSyncCountRef.current = Math.max(0, pendingSyncCountRef.current - 1);
        if (pendingSyncCountRef.current === 0 && needsTrailingFetchRef.current) {
          needsTrailingFetchRef.current = false;
          if (trailingFetchTimerRef.current) clearTimeout(trailingFetchTimerRef.current);
          trailingFetchTimerRef.current = setTimeout(() => {
            trailingFetchTimerRef.current = null;
            fetchTasksRef.current(true);
          }, 1600);
        }
      });
  }, []);

  const runInsertTask = useCallback(
    async (taskId: string): Promise<boolean> => {
      if (pendingDeletesRef.current.has(taskId)) {
        pendingInsertsRef.current.delete(taskId);
        return true;
      }

      const base = pendingInsertsRef.current.get(taskId);
      if (!base) return true;

      const patchSnap = snapshotTaskPatch(taskId);
      const merged = patchSnap ? { ...base, ...patchSnap.payload } : base;

      const insertPayload: Record<string, any> = {
        id: merged.id,
        user_id: merged.user_id,
        title: merged.title,
        task_type: type,
        parent_id: merged.parent_id,
        position: merged.position,
      };

      if (patchSnap) {
        (
          [
            "is_completed",
            "completed_at",
            "is_collapsed",
            "color",
            "keep_alive",
            "deleted_at",
          ] as const
        ).forEach((key) => {
          if (Object.prototype.hasOwnProperty.call(patchSnap.payload, key)) {
            insertPayload[key] = patchSnap.payload[key];
          }
        });
      }

      const { error } = await supabase.from("tasks").insert(insertPayload);
      if (error) {
        // Treat duplicate key as already created so offline retries stay idempotent
        if (error.code === "23505") {
          pendingInsertsRef.current.delete(taskId);
          return true;
        }
        console.error("Failed to insert task:", error);
        hasFailedSyncRef.current = true;
        return false;
      }

      markMutated();
      pendingInsertsRef.current.delete(taskId);
      if (patchSnap) clearConfirmedFields(taskId, patchSnap.versions);
      return true;
    },
    [type, snapshotTaskPatch, clearConfirmedFields, markMutated]
  );

  const runTaskPatch = useCallback(
    async (id: string): Promise<boolean> => {
      if (pendingDeletesRef.current.has(id) || pendingInsertsRef.current.has(id)) {
        return true;
      }
      const snap = snapshotTaskPatch(id);
      if (!snap || Object.keys(snap.payload).length === 0) return true;

      const { error } = await supabase.from("tasks").update(snap.payload).eq("id", id);
      if (error) {
        console.error("Failed to update task:", error);
        hasFailedSyncRef.current = true;
        return false;
      }

      markMutated();
      clearConfirmedFields(id, snap.versions);
      return true;
    },
    [snapshotTaskPatch, clearConfirmedFields, markMutated]
  );

  const runBatchPatch = useCallback(
    async (ids: string[], updates: Partial<Task>): Promise<boolean> => {
      const keys = Object.keys(updates) as (keyof Task)[];
      if (keys.length === 0 || ids.length === 0) return true;

      const uniqueIds = Array.from(new Set(ids));
      const eligibleIds: string[] = [];
      const capturedVersions = new Map<string, Record<string, number>>();

      for (const id of uniqueIds) {
        if (pendingDeletesRef.current.has(id) || pendingInsertsRef.current.has(id)) continue;
        const patch = pendingPatchesRef.current.get(id);
        if (!patch) continue;

        const stillMatches = keys.every(
          (k) =>
            Object.prototype.hasOwnProperty.call(patch, k) && patch[k] === updates[k]
        );
        if (!stillMatches) continue;

        const verMap: Record<string, number> = {};
        keys.forEach((k) => {
          const keyStr = String(k);
          verMap[keyStr] = fieldVersionsRef.current.get(`${id}:${keyStr}`) || 0;
        });

        eligibleIds.push(id);
        capturedVersions.set(id, verMap);
      }

      if (eligibleIds.length === 0) return true;

      const { error } = await supabase.from("tasks").update(updates).in("id", eligibleIds);
      if (error) {
        console.error("Failed to batch update tasks:", error);
        hasFailedSyncRef.current = true;
        return false;
      }

      markMutated();
      eligibleIds.forEach((id) => {
        const verMap = capturedVersions.get(id);
        if (verMap) clearConfirmedFields(id, verMap);
      });
      return true;
    },
    [clearConfirmedFields, markMutated]
  );

  const runPositionUpdates = useCallback(
    async (updates: { id: string; updates: { position: number } }[]): Promise<boolean> => {
      const eligible: { id: string; position: number; versions: Record<string, number> }[] = [];

      updates.forEach(({ id, updates: posUpdate }) => {
        if (pendingDeletesRef.current.has(id) || pendingInsertsRef.current.has(id)) return;
        const patch = pendingPatchesRef.current.get(id);
        if (
          !patch ||
          !Object.prototype.hasOwnProperty.call(patch, "position") ||
          patch.position !== posUpdate.position
        ) {
          return;
        }
        eligible.push({
          id,
          position: posUpdate.position,
          versions: { position: fieldVersionsRef.current.get(`${id}:position`) || 0 },
        });
      });

      if (eligible.length === 0) return true;

      const results = await Promise.all(
        eligible.map((item) =>
          supabase
            .from("tasks")
            .update({ position: item.position })
            .eq("id", item.id)
            .then((res) => ({ item, error: res.error }))
        )
      );

      let ok = true;
      results.forEach(({ item, error }) => {
        if (error) {
          console.error("Failed to update task position:", error);
          hasFailedSyncRef.current = true;
          ok = false;
        } else {
          clearConfirmedFields(item.id, item.versions);
        }
      });

      if (results.some((r) => !r.error)) {
        markMutated();
      }
      return ok;
    },
    [clearConfirmedFields, markMutated]
  );

  const runDeleteTaskIds = useCallback(
    async (ids: string[]): Promise<boolean> => {
      const activeIds = ids.filter((id) => pendingDeletesRef.current.has(id));
      if (activeIds.length === 0) return true;

      const { error } = await supabase.from("tasks").delete().in("id", activeIds);
      if (error) {
        console.error("Failed to delete tasks permanently:", error);
        hasFailedSyncRef.current = true;
        return false;
      }

      markMutated();
      cleanupDeletedTaskMetadata(activeIds);
      return true;
    },
    [cleanupDeletedTaskMetadata, markMutated]
  );

  const flushPendingChanges = useCallback(() => {
    if (pendingSyncCountRef.current > 0) return;

    const hasPending =
      pendingInsertsRef.current.size > 0 ||
      pendingPatchesRef.current.size > 0 ||
      pendingDeletesRef.current.size > 0;
    if (!hasPending) return;

    enqueueSync(async () => {
      let hadError = false;

      const insertsToFlush = sortPendingInserts(Array.from(pendingInsertsRef.current.values()));
      for (const task of insertsToFlush) {
        const ok = await runInsertTask(task.id);
        if (!ok) hadError = true;
      }

      const patchIds = Array.from(pendingPatchesRef.current.keys());
      for (const id of patchIds) {
        const ok = await runTaskPatch(id);
        if (!ok) hadError = true;
      }

      const deleteIds = Array.from(pendingDeletesRef.current);
      if (deleteIds.length > 0) {
        const ok = await runDeleteTaskIds(deleteIds);
        if (!ok) hadError = true;
      }

      if (!hadError) {
        hasFailedSyncRef.current = false;
        needsTrailingFetchRef.current = true;
      }
    });
  }, [enqueueSync, runInsertTask, runTaskPatch, runDeleteTaskIds]);

  // Scope keyboard drag strictly to siblings under the same parent so expanded children are skipped cleanly
  const siblingKeyboardCoordinates: KeyboardCoordinateGetter = useCallback(
    (event, { currentCoordinates, context }) => {
      if (event.code !== "ArrowDown" && event.code !== "ArrowUp") {
        return undefined;
      }

      event.preventDefault();

      const { active, collisionRect, droppableContainers, droppableRects } = context;
      if (!active || !collisionRect) return undefined;

      const activeContainerId = active.data.current?.sortable?.containerId;
      const activeTask = tasksRef.current.find((t) => t.id === active.id);
      const activeParentId = activeTask ? activeTask.parent_id ?? null : null;

      const siblingRects = droppableContainers
        .getEnabled()
        .filter((container) => {
          if (activeContainerId && container.data.current?.sortable?.containerId) {
            return container.data.current.sortable.containerId === activeContainerId;
          }
          const containerTask = tasksRef.current.find((t) => t.id === container.id);
          return (containerTask ? containerTask.parent_id ?? null : null) === activeParentId;
        })
        .map((container) => ({
          id: container.id,
          rect: droppableRects.get(container.id),
        }))
        .filter(
          (item): item is { id: UniqueIdentifier; rect: NonNullable<typeof item.rect> } =>
            Boolean(item.rect)
        )
        .sort((a, b) => a.rect.top - b.rect.top);

      if (siblingRects.length === 0) return undefined;

      const probeY = collisionRect.top + Math.min(20, collisionRect.height / 2);

      let currentIndex = siblingRects.findIndex(
        ({ rect }) => probeY >= rect.top && probeY <= rect.bottom
      );

      if (currentIndex === -1) {
        let bestDist = Infinity;
        siblingRects.forEach(({ rect }, idx) => {
          const dist = Math.min(Math.abs(probeY - rect.top), Math.abs(probeY - rect.bottom));
          if (dist < bestDist) {
            bestDist = dist;
            currentIndex = idx;
          }
        });
      }

      if (currentIndex === -1) return undefined;

      const targetIndex =
        event.code === "ArrowDown"
          ? Math.min(siblingRects.length - 1, currentIndex + 1)
          : Math.max(0, currentIndex - 1);

      if (targetIndex === currentIndex) return undefined;

      const targetRect = siblingRects[targetIndex].rect;
      const deltaY = targetRect.top - collisionRect.top;

      return {
        x: currentCoordinates.x,
        y: currentCoordinates.y + deltaY,
      };
    },
    []
  );

  // Only match siblings sharing the same parent_id, using pointer Y against vertical spans so tall expanded parents work cleanly
  const siblingCollisionDetection: CollisionDetection = useCallback(
    ({ active, collisionRect, droppableRects, droppableContainers, pointerCoordinates }) => {
      const activeContainerId = active.data.current?.sortable?.containerId;
      const activeTask = tasksRef.current.find((t) => t.id === active.id);
      const activeParentId = activeTask ? activeTask.parent_id ?? null : null;

      const siblingContainers = droppableContainers.filter((container) => {
        if (activeContainerId && container.data.current?.sortable?.containerId) {
          return container.data.current.sortable.containerId === activeContainerId;
        }
        const containerTask = tasksRef.current.find((t) => t.id === container.id);
        return (containerTask ? containerTask.parent_id ?? null : null) === activeParentId;
      });

      const probeY = pointerCoordinates
        ? pointerCoordinates.y
        : collisionRect.top + Math.min(20, collisionRect.height / 2);

      const collisions: {
        id: UniqueIdentifier;
        dist: number;
        centerDist: number;
        data: Record<string, unknown>;
      }[] = [];

      for (const container of siblingContainers) {
        const rect = droppableRects.get(container.id);
        if (!rect) continue;

        let dist = 0;
        if (probeY < rect.top) {
          dist = rect.top - probeY;
        } else if (probeY > rect.bottom) {
          dist = probeY - rect.bottom;
        }

        const centerY = rect.top + rect.height / 2;
        const centerDist = Math.abs(probeY - centerY);

        collisions.push({
          id: container.id,
          dist,
          centerDist,
          data: { droppableContainer: container, value: dist },
        });
      }

      collisions.sort((a, b) => a.dist - b.dist || a.centerDist - b.centerDist);
      return collisions.map(({ id, data }) => ({ id, data }));
    },
    []
  );

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 120,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: siblingKeyboardCoordinates,
    })
  );

  const isCollapsedMobile = type === "routine" ? mobileRoutineCollapsed : false;
  const delayMs = taskArchiveDelay <= 0 ? 1000 : taskArchiveDelay * 60 * 1000;

  useEffect(() => {
    setMounted(true);
  }, []);

  const fetchTasks = useCallback(
    async (isBackgroundSync = false) => {
      if (isBackgroundSync && (isDraggingRef.current || pendingSyncCountRef.current > 0)) {
        needsTrailingFetchRef.current = true;
        return;
      }
      if (isBackgroundSync && Date.now() - lastMutateTime.current < 1500) {
        return;
      }

      const seq = ++fetchSeqRef.current;
      const queryStartedAt = Date.now();
      lastFetchRef.current = queryStartedAt;

      const uid = await resolveUserId();
      if (seq !== fetchSeqRef.current) return;

      let query = supabase
        .from("tasks")
        .select("*")
        .eq("task_type", type)
        .order("position", { ascending: true });

      if (uid) {
        query = query.eq("user_id", uid);
      }

      const { data, error } = await query;
      if (seq !== fetchSeqRef.current) return;

      if (error || !data) {
        setIsLoading(false);
        return;
      }

      if (
        isBackgroundSync &&
        (isDraggingRef.current ||
          pendingSyncCountRef.current > 0 ||
          lastMutateTime.current >= queryStartedAt)
      ) {
        needsTrailingFetchRef.current = true;
        return;
      }

      const merged = mergeServerTasks(data as Task[]);
      applyTasksUpdate((prev) =>
        JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged
      );
      setIsLoading(false);
    },
    [type, resolveUserId, mergeServerTasks, applyTasksUpdate]
  );

  useEffect(() => {
    fetchTasksRef.current = fetchTasks;
  }, [fetchTasks]);

  useEffect(() => {
    const cached = localStorage.getItem(`chronoa_cache_tasks_${type}`);
    if (cached) {
      try {
        const parsed = JSON.parse(cached) as Task[];
        tasksRef.current = parsed;
        setTasks(parsed);
        setIsLoading(false);
      } catch (e) {}
    }

    // Warm up userIdRef immediately from local session so adding a task never waits on auth
    resolveUserId();
    fetchTasksRef.current(false);

    const channelId = `rt_${type}_${Math.random().toString(36).substring(7)}`;
    let timeoutId: NodeJS.Timeout;
    let hasSubscribedOnce = false;

    const channel = supabase
      .channel(channelId)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, (payload) => {
        const changedType =
          (payload.new as { task_type?: string } | null)?.task_type ||
          (payload.old as { task_type?: string } | null)?.task_type;
        if (changedType && changedType !== type) return;

        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => fetchTasksRef.current(true), 400);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (hasSubscribedOnce) {
            if (hasFailedSyncRef.current) flushPendingChanges();
            else fetchTasksRef.current(true);
          }
          hasSubscribedOnce = true;
        }
      });

    const handleRefetch = () => {
      lastMutateTime.current = 0;
      needsTrailingFetchRef.current = false;
      fetchTasksRef.current(false);
    };

    const handleOnline = () => {
      if (hasFailedSyncRef.current) {
        flushPendingChanges();
      } else {
        fetchTasksRef.current(true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (hasFailedSyncRef.current) {
        flushPendingChanges();
      } else if (Date.now() - lastFetchRef.current > 2000) {
        fetchTasksRef.current(true);
      }
    };

    const {
      data: { subscription: authSub },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        userIdRef.current = null;
      } else if (session?.user?.id) {
        userIdRef.current = session.user.id;
      }
    });

    window.addEventListener("chronoa-tasks-refetch", handleRefetch);
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      supabase.removeChannel(channel);
      authSub.unsubscribe();
      clearTimeout(timeoutId);
      if (trailingFetchTimerRef.current) clearTimeout(trailingFetchTimerRef.current);
      window.removeEventListener("chronoa-tasks-refetch", handleRefetch);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [type, resolveUserId, flushPendingChanges]);

  // Only tick the 1s clock while there is at least one completed task waiting to vanish
  const hasPendingAutoArchive = useMemo(() => {
    if (viewMode !== "focus" || isEditMode || taskArchiveDelay < 0) return false;
    const current = Date.now();
    return tasks.some(
      (t) =>
        t.deleted_at === null &&
        t.is_completed &&
        t.completed_at &&
        current - new Date(t.completed_at).getTime() < delayMs + 2000
    );
  }, [tasks, viewMode, isEditMode, taskArchiveDelay, delayMs]);

  useEffect(() => {
    if (!hasPendingAutoArchive) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasPendingAutoArchive]);

  // Debounce cache serialization so collapse and typing animations never stall on mobile
  useEffect(() => {
    if (isLoading) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(`chronoa_cache_tasks_${type}`, JSON.stringify(tasksRef.current));
      } catch {}
    }, 300);
    return () => clearTimeout(timer);
  }, [tasks, isLoading, type]);

  useEffect(() => {
    const flushCache = () => {
      if (isLoadingRef.current) return;
      try {
        localStorage.setItem(`chronoa_cache_tasks_${type}`, JSON.stringify(tasksRef.current));
      } catch {}
    };
    window.addEventListener("pagehide", flushCache);
    return () => {
      window.removeEventListener("pagehide", flushCache);
      flushCache();
    };
  }, [type]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if ((e.target as Element).closest?.(".context-menu-portal")) return;

      if (
        isEditMode &&
        type === "routine" &&
        sectionRef.current &&
        !sectionRef.current.contains(e.target as Node)
      ) {
        setIsEditMode(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isEditMode, type]);

  const onAddRef = useRef<(parentId: string | null, relativeToTask?: Task) => Promise<void>>(() =>
    Promise.resolve()
  );

  useEffect(() => {
    if (type !== "normal") return;
    const handleGlobalAdd = () => onAddRef.current(null);
    window.addEventListener("chronoa-add-task", handleGlobalAdd);
    return () => window.removeEventListener("chronoa-add-task", handleGlobalAdd);
  }, [type]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined") {
        document.body.style.overflow = "";
      }
    };
  }, []);

  const displayTasks = useMemo(() => {
    const map: Record<string, Task> = {};
    tasks.forEach((t) => (map[t.id] = { ...t, children: [] }));
    const roots: Task[] = [];

    tasks.forEach((t) => {
      if (t.parent_id && map[t.parent_id]) {
        map[t.parent_id].children!.push(map[t.id]);
      } else {
        roots.push(map[t.id]);
      }
    });

    const matchesSearch = (t: Task) =>
      !searchQuery || t.title.toLowerCase().includes(searchQuery.toLowerCase());

    const isFlatList =
      viewMode === "trash" || (viewMode === "archive" && archiveLayout === "list");
    if (isFlatList) {
      const list = tasks.filter((t) => {
        const modeMatch =
          viewMode === "trash"
            ? t.deleted_at !== null
            : t.deleted_at === null && t.is_completed;
        return modeMatch && matchesSearch(t);
      });

      list.sort((a, b) => {
        const timeA = new Date(
          viewMode === "trash" ? a.deleted_at! : a.completed_at!
        ).getTime();
        const timeB = new Date(
          viewMode === "trash" ? b.deleted_at! : b.completed_at!
        ).getTime();
        return viewMode === "trash" || archiveSort === "newest"
          ? timeB - timeA
          : timeA - timeB;
      });
      return list;
    }

    // Prune first strictly by viewMode visibility so sibling branches stay intact
    const pruneByMode = (node: Task): boolean => {
      if (node.children) node.children = node.children.filter((c) => pruneByMode(c));

      const hasVisibleChildren = (node.children && node.children.length > 0) || false;

      const selfMatchesMode =
        viewMode === "archive"
          ? node.deleted_at === null && node.is_completed
          : node.deleted_at === null &&
            (!node.is_completed ||
              isEditMode ||
              taskArchiveDelay < 0 ||
              (node.completed_at && now - new Date(node.completed_at).getTime() < delayMs));

      return Boolean(selfMatchesMode || hasVisibleChildren);
    };

    // When searching, retain the complete parent tree (including siblings) whenever any node matches
    const hasSearchMatchInTree = (node: Task): boolean => {
      if (matchesSearch(node)) return true;
      return Boolean(node.children && node.children.some((c) => hasSearchMatchInTree(c)));
    };

    const tree = roots.filter((r) => {
      if (!pruneByMode(r)) return false;
      return !searchQuery.trim() || hasSearchMatchInTree(r);
    });

    const sort = (nodes: Task[]) => {
      nodes.sort((a, b) => {
        if (viewMode === "archive") {
          const timeA = new Date(a.completed_at || a.created_at).getTime();
          const timeB = new Date(b.completed_at || b.created_at).getTime();
          return archiveSort === "newest" ? timeB - timeA : timeA - timeB;
        }
        if (moveCompletedToBottom && !isEditMode) {
          if (a.is_completed !== b.is_completed) return a.is_completed ? 1 : -1;
        }
        return a.position - b.position;
      });
      nodes.forEach((n) => {
        if (n.children) sort(n.children);
      });
      return nodes;
    };

    return sort(tree);
  }, [
    tasks,
    viewMode,
    archiveLayout,
    archiveSort,
    searchQuery,
    isEditMode,
    now,
    delayMs,
    taskArchiveDelay,
    moveCompletedToBottom,
  ]);

  const flattenedVisibleTasks: Task[] = [];
  const gatherVisible = (nodes: Task[]) => {
    nodes.forEach((n) => {
      flattenedVisibleTasks.push(n);
      if (n.children) gatherVisible(n.children);
    });
  };
  if (viewMode === "focus") gatherVisible(displayTasks);

  const baseTasksForProgress =
    type === "routine" ? tasks.filter((t) => t.deleted_at === null) : flattenedVisibleTasks;
  const totalTasksCount = baseTasksForProgress.length;
  const totalCompletedCount = baseTasksForProgress.filter((t) => t.is_completed).length;
  const progressPercent =
    totalTasksCount > 0 ? Math.round((totalCompletedCount / totalTasksCount) * 100) : 0;

  const activeDragTask = useMemo(
    () => (activeDragId ? findTaskNode(displayTasks, activeDragId) : null),
    [activeDragId, displayTasks]
  );

  const activeDragDepth = useMemo(
    () => (activeDragTask ? getNodeDepth(tasks, activeDragTask) : 0),
    [activeDragTask, tasks]
  );

  const onUpdate = async (id: string, updates: Partial<Task>) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const isToggling = Object.prototype.hasOwnProperty.call(updates, "is_completed");
    const isDone = Boolean(updates.is_completed);
    const completionTime = isDone ? new Date().toISOString() : null;
    const nextUpdates: Partial<Task> = isToggling
      ? { ...updates, completed_at: completionTime }
      : { ...updates };

    const tasksToUpdate: { id: string; updates: Partial<Task> }[] = [];

    if (isToggling) {
      const addChildrenToUpdate = (parentId: string) => {
        currentTasks
          .filter((t) => t.parent_id === parentId && t.deleted_at === null)
          .forEach((child) => {
            if (isDone) {
              if (!child.is_completed) {
                tasksToUpdate.push({
                  id: child.id,
                  updates: { is_completed: true, completed_at: completionTime },
                });
              }
              addChildrenToUpdate(child.id);
            } else {
              if (child.is_completed) {
                tasksToUpdate.push({
                  id: child.id,
                  updates: { is_completed: false, completed_at: null },
                });
              }
              addChildrenToUpdate(child.id);
            }
          });
      };
      addChildrenToUpdate(id);

      const checkParentStatus = (taskId: string, status: boolean) => {
        const currentTask = currentTasks.find((t) => t.id === taskId);
        if (!currentTask?.parent_id) return;

        const parentTask = currentTasks.find((t) => t.id === currentTask.parent_id);
        const shouldKeepAlive = keepParentTaskAlive || parentTask?.keep_alive;

        const siblings = currentTasks.filter(
          (t) =>
            t.parent_id === currentTask.parent_id &&
            t.id !== taskId &&
            t.deleted_at === null
        );

        const allSiblingsChecked = siblings.every((s) => {
          const pendingUpdate = tasksToUpdate.find((u) => u.id === s.id);
          if (pendingUpdate && pendingUpdate.updates.is_completed !== undefined) {
            return pendingUpdate.updates.is_completed;
          }
          return s.is_completed;
        });

        if (status && allSiblingsChecked && !shouldKeepAlive) {
          tasksToUpdate.push({
            id: currentTask.parent_id,
            updates: { is_completed: true, completed_at: completionTime },
          });
          checkParentStatus(currentTask.parent_id, true);
        } else if (!status) {
          if (!tasksToUpdate.some((u) => u.id === currentTask.parent_id)) {
            tasksToUpdate.push({
              id: currentTask.parent_id,
              updates: { is_completed: false, completed_at: null },
            });
            checkParentStatus(currentTask.parent_id, false);
          }
        }
      };

      checkParentStatus(id, isDone);
    }

    const bulkById = new Map(tasksToUpdate.map((u) => [u.id, u.updates]));

    recordPatch(id, nextUpdates);
    tasksToUpdate.forEach((bulk) => recordPatch(bulk.id, bulk.updates));

    applyTasksUpdate((prev) =>
      prev.map((t) => {
        if (t.id === id) return { ...t, ...nextUpdates };
        const bulk = bulkById.get(t.id);
        return bulk ? { ...t, ...bulk } : t;
      })
    );

    if (isToggling) {
      const completedIds: string[] = [];
      const uncompletedIds: string[] = [];

      if (isDone) completedIds.push(id);
      else uncompletedIds.push(id);

      tasksToUpdate.forEach((bulk) => {
        if (bulk.updates.is_completed) completedIds.push(bulk.id);
        else uncompletedIds.push(bulk.id);
      });

      const extraUpdates: Partial<Task> = { ...updates };
      delete extraUpdates.is_completed;
      delete extraUpdates.completed_at;
      const hasExtraUpdates = Object.keys(extraUpdates).length > 0;

      enqueueSync(async () => {
        if (completedIds.length > 0) {
          await runBatchPatch(completedIds, {
            is_completed: true,
            completed_at: completionTime,
          });
        }
        if (uncompletedIds.length > 0) {
          await runBatchPatch(uncompletedIds, {
            is_completed: false,
            completed_at: null,
          });
        }
        if (hasExtraUpdates) {
          await runTaskPatch(id);
        }
      });
    } else {
      enqueueSync(async () => {
        await runTaskPatch(id);
      });
    }
  };

  const onToggleCollapseAll = async (task: Task, collapsed: boolean) => {
    markMutated();
    const idsToUpdate: string[] = [task.id];

    const collectNestedParents = (node: Task) => {
      if (!node.children) return;
      node.children.forEach((child) => {
        if (child.children && child.children.length > 0) {
          idsToUpdate.push(child.id);
          collectNestedParents(child);
        }
      });
    };
    collectNestedParents(task);

    if (viewMode === "focus") {
      const idSet = new Set(idsToUpdate);
      idsToUpdate.forEach((id) => recordPatch(id, { is_collapsed: collapsed }));
      applyTasksUpdate((prev) =>
        prev.map((t) => (idSet.has(t.id) ? { ...t, is_collapsed: collapsed } : t))
      );
      enqueueSync(async () => {
        await runBatchPatch(idsToUpdate, { is_collapsed: collapsed });
      });
    } else {
      const stored = localStorage.getItem("chronoa_archive_collapsed");
      const parsed = stored ? JSON.parse(stored) : {};
      idsToUpdate.forEach((id) => {
        parsed[id] = collapsed;
      });
      localStorage.setItem("chronoa_archive_collapsed", JSON.stringify(parsed));
      window.dispatchEvent(new CustomEvent("chronoa-archive-collapse-sync", { detail: parsed }));
    }
  };

  const onAdd = async (parentId: string | null = null, relativeToTask?: Task) => {
    markMutated();
    const uid = userIdRef.current || (await resolveUserId());
    if (!uid) return;

    if (type === "routine" && mobileRoutineCollapsed) setMobileRoutineCollapsed(false);

    const currentTasks = tasksRef.current;
    const currentRelative = relativeToTask
      ? currentTasks.find((t) => t.id === relativeToTask.id) || relativeToTask
      : undefined;

    const ancestorsToUpdate: string[] = [];
    if (parentId) {
      let currentId: string | null = parentId;
      while (currentId) {
        const p = currentTasks.find((t) => t.id === currentId);
        if (p) {
          ancestorsToUpdate.push(p.id);
          currentId = p.parent_id;
        } else {
          break;
        }
      }
    }

    let newPosition = 0;
    const shiftUpdates: { id: string; updates: { position: number } }[] = [];

    if (currentRelative) {
      newPosition = currentRelative.position + 1;
      const affectedSiblings = currentTasks
        .filter((t) => t.parent_id === parentId && t.position >= newPosition)
        .sort((a, b) => a.position - b.position);

      // Only shift the contiguous colliding tail instead of every sibling after the cursor
      let nextExpectedPos = newPosition;
      for (const sib of affectedSiblings) {
        if (sib.position > nextExpectedPos) break;
        const shiftedPos = nextExpectedPos + 1;
        shiftUpdates.push({ id: sib.id, updates: { position: shiftedPos } });
        nextExpectedPos = shiftedPos;
      }
    } else {
      const siblings = currentTasks.filter((t) => t.parent_id === parentId);
      if (siblings.length > 0) {
        if (addTaskAtTop) {
          newPosition = Math.min(...siblings.map((t) => t.position)) - 1;
        } else {
          newPosition = Math.max(...siblings.map((t) => t.position)) + 1;
        }
      }
    }

    const newId = generateUUID();
    const tempTask: Task = {
      id: newId,
      user_id: uid,
      title: "New Item",
      task_type: type,
      parent_id: parentId,
      position: newPosition,
      is_completed: false,
      created_at: new Date().toISOString(),
      completed_at: null,
      deleted_at: null,
      color: null,
      keep_alive: false,
      is_collapsed: false,
      children: [],
    };

    pendingInsertsRef.current.set(newId, tempTask);
    shiftUpdates.forEach((s) => recordPatch(s.id, s.updates));

    const otherAncestors = ancestorsToUpdate.filter((id) => id !== parentId);
    if (parentId) {
      recordPatch(parentId, { is_collapsed: false, is_completed: false, completed_at: null });
    }
    otherAncestors.forEach((id) => {
      recordPatch(id, { is_completed: false, completed_at: null });
    });

    const shiftById = new Map(shiftUpdates.map((s) => [s.id, s.updates]));

    flushSync(() => {
      applyTasksUpdate((prev) => {
        const updatedList = prev.map((t) => {
          const shift = shiftById.get(t.id);
          let nextT = shift ? { ...t, ...shift } : t;

          if (t.id === parentId) {
            nextT = { ...nextT, is_collapsed: false, is_completed: false, completed_at: null };
          } else if (otherAncestors.includes(t.id)) {
            nextT = { ...nextT, is_completed: false, completed_at: null };
          }
          return nextT;
        });
        return [...updatedList, tempTask];
      });
      setNewTaskId(newId);
    });

    enqueueSync(async () => {
      await runInsertTask(newId);
      if (shiftUpdates.length > 0) {
        await runPositionUpdates(shiftUpdates);
      }
      if (parentId) {
        await runBatchPatch([parentId], {
          is_collapsed: false,
          is_completed: false,
          completed_at: null,
        });
      }
      if (otherAncestors.length > 0) {
        await runBatchPatch(otherAncestors, {
          is_completed: false,
          completed_at: null,
        });
      }
    });
  };

  useEffect(() => {
    onAddRef.current = onAdd;
  });

  const onDelete = async (id: string, isPermanent: boolean = false) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const taskToDelete = currentTasks.find((t) => t.id === id);
    const parentId = taskToDelete?.parent_id;

    const idsToDelete = [id];
    const findChildren = (pId: string) => {
      currentTasks
        .filter((t) => t.parent_id === pId)
        .forEach((child) => {
          idsToDelete.push(child.id);
          findChildren(child.id);
        });
    };
    findChildren(id);

    const deleteIdSet = new Set(idsToDelete);
    const tasksToUpdate: { id: string; updates: Partial<Task> }[] = [];
    const completionTime = new Date().toISOString();

    if (parentId) {
      const checkParentStatusAfterDelete = (currentParentId: string) => {
        const parentTask = currentTasks.find((t) => t.id === currentParentId);
        if (!parentTask || parentTask.is_completed) return;

        const shouldKeepAlive = keepParentTaskAlive || parentTask.keep_alive;

        const remainingSiblings = currentTasks.filter(
          (t) =>
            t.parent_id === currentParentId &&
            !deleteIdSet.has(t.id) &&
            t.deleted_at === null
        );

        if (
          remainingSiblings.length > 0 &&
          remainingSiblings.every((s) => s.is_completed) &&
          !shouldKeepAlive
        ) {
          tasksToUpdate.push({
            id: currentParentId,
            updates: { is_completed: true, completed_at: completionTime },
          });
          if (parentTask.parent_id) {
            checkParentStatusAfterDelete(parentTask.parent_id);
          }
        }
      };
      checkParentStatusAfterDelete(parentId);
    }

    const parentIdsToComplete = tasksToUpdate.map((u) => u.id);
    const parentUpdateById = new Map(tasksToUpdate.map((u) => [u.id, u.updates]));
    parentIdsToComplete.forEach((pId) =>
      recordPatch(pId, { is_completed: true, completed_at: completionTime })
    );

    if (isPermanent) {
      idsToDelete.forEach((delId) => pendingDeletesRef.current.add(delId));

      applyTasksUpdate((prev) =>
        prev
          .filter((t) => !deleteIdSet.has(t.id))
          .map((t) => {
            const u = parentUpdateById.get(t.id);
            return u ? { ...t, ...u } : t;
          })
      );

      enqueueSync(async () => {
        await runDeleteTaskIds(idsToDelete);
        if (parentIdsToComplete.length > 0) {
          await runBatchPatch(parentIdsToComplete, {
            is_completed: true,
            completed_at: completionTime,
          });
        }
      });
    } else {
      const deletedTime = new Date().toISOString();
      idsToDelete.forEach((delId) => recordPatch(delId, { deleted_at: deletedTime }));

      applyTasksUpdate((prev) =>
        prev.map((t) => {
          if (deleteIdSet.has(t.id)) return { ...t, deleted_at: deletedTime };
          const u = parentUpdateById.get(t.id);
          return u ? { ...t, ...u } : t;
        })
      );

      enqueueSync(async () => {
        await runBatchPatch(idsToDelete, { deleted_at: deletedTime });
        if (parentIdsToComplete.length > 0) {
          await runBatchPatch(parentIdsToComplete, {
            is_completed: true,
            completed_at: completionTime,
          });
        }
      });
    }
  };

  const onRestore = async (id: string, mode: "from_trash" | "from_archive") => {
    markMutated();
    const currentTasks = tasksRef.current;
    const idsToUpdate = [id];

    const findChildren = (parentId: string) => {
      currentTasks
        .filter((t) => t.parent_id === parentId)
        .forEach((child) => {
          if (!idsToUpdate.includes(child.id)) {
            idsToUpdate.push(child.id);
          }
          findChildren(child.id);
        });
    };
    findChildren(id);

    let current = currentTasks.find((t) => t.id === id);
    while (current && current.parent_id) {
      const parent = currentTasks.find((t) => t.id === current!.parent_id);
      if (parent) {
        if (!idsToUpdate.includes(parent.id)) idsToUpdate.push(parent.id);
        current = parent;
      } else break;
    }

    const idSet = new Set(idsToUpdate);
    const restorePatch: Partial<Task> =
      mode === "from_trash"
        ? { deleted_at: null }
        : { is_completed: false, completed_at: null };

    idsToUpdate.forEach((uId) => recordPatch(uId, restorePatch));
    applyTasksUpdate((prev) =>
      prev.map((t) => (idSet.has(t.id) ? { ...t, ...restorePatch } : t))
    );

    enqueueSync(async () => {
      await runBatchPatch(idsToUpdate, restorePatch);
    });
  };

  const onIndent = async (task: Task) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const currentTask = currentTasks.find((t) => t.id === task.id) || task;

    const visibleSiblings = currentTasks
      .filter(
        (t) =>
          t.parent_id === currentTask.parent_id &&
          t.deleted_at === null &&
          (!t.is_completed ||
            isEditMode ||
            taskArchiveDelay < 0 ||
            (t.completed_at && Date.now() - new Date(t.completed_at).getTime() < delayMs))
      )
      .sort((a, b) => {
        if (moveCompletedToBottom && !isEditMode) {
          if (a.is_completed !== b.is_completed) return a.is_completed ? 1 : -1;
        }
        return a.position - b.position;
      });

    const index = visibleSiblings.findIndex((t) => t.id === currentTask.id);

    if (index > 0) {
      const previousSibling = visibleSiblings[index - 1];
      const newParentId = previousSibling.id;

      const newSiblings = currentTasks.filter((t) => t.parent_id === newParentId);
      const newPosition =
        newSiblings.length > 0 ? Math.max(...newSiblings.map((t) => t.position)) + 1 : 0;

      const ancestorsToUpdate: string[] = [];
      if (!currentTask.is_completed) {
        let currentId: string | null = newParentId;
        while (currentId) {
          const p = currentTasks.find((t) => t.id === currentId);
          if (p) {
            ancestorsToUpdate.push(p.id);
            currentId = p.parent_id;
          } else break;
        }
      }

      const ancestorSet = new Set(ancestorsToUpdate);
      recordPatch(currentTask.id, { parent_id: newParentId, position: newPosition });
      ancestorsToUpdate.forEach((aId) =>
        recordPatch(aId, { is_completed: false, completed_at: null, is_collapsed: false })
      );

      applyTasksUpdate((prev) =>
        prev.map((t) => {
          let updatedT = t;
          if (t.id === currentTask.id) {
            updatedT = { ...updatedT, parent_id: newParentId, position: newPosition };
          }
          if (ancestorSet.has(t.id)) {
            updatedT = {
              ...updatedT,
              is_completed: false,
              completed_at: null,
              is_collapsed: false,
            };
          }
          return updatedT;
        })
      );

      enqueueSync(async () => {
        await runTaskPatch(currentTask.id);
        if (ancestorsToUpdate.length > 0) {
          await runBatchPatch(ancestorsToUpdate, {
            is_completed: false,
            completed_at: null,
            is_collapsed: false,
          });
        }
      });
    }
  };

  const onUnindent = async (task: Task) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const currentTask = currentTasks.find((t) => t.id === task.id) || task;
    if (!currentTask.parent_id) return;

    const parent = currentTasks.find((t) => t.id === currentTask.parent_id);
    if (!parent) return;

    const newParentId = parent.parent_id;
    const newPosition = parent.position + 1;

    const shiftUpdates: { id: string; updates: { position: number } }[] = [];
    const affectedSiblings = currentTasks
      .filter((t) => t.parent_id === newParentId && t.position >= newPosition)
      .sort((a, b) => a.position - b.position);

    let nextExpectedPos = newPosition;
    for (const sib of affectedSiblings) {
      if (sib.position > nextExpectedPos) break;
      const shiftedPos = nextExpectedPos + 1;
      shiftUpdates.push({ id: sib.id, updates: { position: shiftedPos } });
      nextExpectedPos = shiftedPos;
    }

    const ancestorsToUpdate: string[] = [];
    if (!currentTask.is_completed && newParentId) {
      let currentId: string | null = newParentId;
      while (currentId) {
        const p = currentTasks.find((t) => t.id === currentId);
        if (p) {
          ancestorsToUpdate.push(p.id);
          currentId = p.parent_id;
        } else break;
      }
    }

    const shiftById = new Map(shiftUpdates.map((u) => [u.id, u.updates]));
    const ancestorSet = new Set(ancestorsToUpdate);

    recordPatch(currentTask.id, { parent_id: newParentId, position: newPosition });
    shiftUpdates.forEach((u) => recordPatch(u.id, u.updates));
    ancestorsToUpdate.forEach((aId) =>
      recordPatch(aId, { is_completed: false, completed_at: null, is_collapsed: false })
    );

    applyTasksUpdate((prev) =>
      prev.map((t) => {
        let updatedT = t;
        if (t.id === currentTask.id) {
          updatedT = { ...updatedT, parent_id: newParentId, position: newPosition };
        } else {
          const shift = shiftById.get(t.id);
          if (shift) updatedT = { ...updatedT, ...shift };
        }
        if (ancestorSet.has(t.id)) {
          updatedT = {
            ...updatedT,
            is_completed: false,
            completed_at: null,
            is_collapsed: false,
          };
        }
        return updatedT;
      })
    );

    enqueueSync(async () => {
      await runTaskPatch(currentTask.id);
      if (shiftUpdates.length > 0) {
        await runPositionUpdates(shiftUpdates);
      }
      if (ancestorsToUpdate.length > 0) {
        await runBatchPatch(ancestorsToUpdate, {
          is_completed: false,
          completed_at: null,
          is_collapsed: false,
        });
      }
    });
  };

  const onMoveUp = async (task: Task) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const currentTask = currentTasks.find((t) => t.id === task.id) || task;

    const visibleSiblings = currentTasks
      .filter(
        (t) =>
          t.parent_id === currentTask.parent_id &&
          t.deleted_at === null &&
          (!t.is_completed ||
            isEditMode ||
            taskArchiveDelay < 0 ||
            (t.completed_at && Date.now() - new Date(t.completed_at).getTime() < delayMs))
      )
      .sort((a, b) => {
        if (moveCompletedToBottom && !isEditMode) {
          if (a.is_completed !== b.is_completed) return a.is_completed ? 1 : -1;
        }
        return a.position - b.position;
      });

    const visibleIndex = visibleSiblings.findIndex((t) => t.id === currentTask.id);

    if (visibleIndex > 0) {
      const swapTarget = visibleSiblings[visibleIndex - 1];
      const rawSiblings = currentTasks
        .filter((t) => t.parent_id === currentTask.parent_id)
        .sort((a, b) => a.position - b.position);

      const rawTaskIndex = rawSiblings.findIndex((t) => t.id === currentTask.id);
      const newRawSiblings = [...rawSiblings];
      const [removedTask] = newRawSiblings.splice(rawTaskIndex, 1);
      const adjustedTargetIndex = newRawSiblings.findIndex((t) => t.id === swapTarget.id);
      newRawSiblings.splice(adjustedTargetIndex, 0, removedTask);

      const changedUpdates: { id: string; updates: { position: number } }[] = [];
      newRawSiblings.forEach((t, i) => {
        if (t.position !== i) {
          changedUpdates.push({ id: t.id, updates: { position: i } });
        }
      });

      if (changedUpdates.length === 0) return;

      const updateById = new Map(changedUpdates.map((u) => [u.id, u.updates]));
      changedUpdates.forEach((u) => recordPatch(u.id, u.updates));

      applyTasksUpdate((prevTasks) =>
        prevTasks.map((t) => {
          const update = updateById.get(t.id);
          return update ? { ...t, ...update } : t;
        })
      );

      enqueueSync(async () => {
        await runPositionUpdates(changedUpdates);
      });
    }
  };

  const onMoveDown = async (task: Task) => {
    markMutated();
    const currentTasks = tasksRef.current;
    const currentTask = currentTasks.find((t) => t.id === task.id) || task;

    const visibleSiblings = currentTasks
      .filter(
        (t) =>
          t.parent_id === currentTask.parent_id &&
          t.deleted_at === null &&
          (!t.is_completed ||
            isEditMode ||
            taskArchiveDelay < 0 ||
            (t.completed_at && Date.now() - new Date(t.completed_at).getTime() < delayMs))
      )
      .sort((a, b) => {
        if (moveCompletedToBottom && !isEditMode) {
          if (a.is_completed !== b.is_completed) return a.is_completed ? 1 : -1;
        }
        return a.position - b.position;
      });

    const visibleIndex = visibleSiblings.findIndex((t) => t.id === currentTask.id);

    if (visibleIndex > -1 && visibleIndex < visibleSiblings.length - 1) {
      const swapTarget = visibleSiblings[visibleIndex + 1];
      const rawSiblings = currentTasks
        .filter((t) => t.parent_id === currentTask.parent_id)
        .sort((a, b) => a.position - b.position);

      const rawTaskIndex = rawSiblings.findIndex((t) => t.id === currentTask.id);
      const newRawSiblings = [...rawSiblings];
      const [removedTask] = newRawSiblings.splice(rawTaskIndex, 1);
      const adjustedTargetIndex = newRawSiblings.findIndex((t) => t.id === swapTarget.id);
      newRawSiblings.splice(adjustedTargetIndex + 1, 0, removedTask);

      const changedUpdates: { id: string; updates: { position: number } }[] = [];
      newRawSiblings.forEach((t, i) => {
        if (t.position !== i) {
          changedUpdates.push({ id: t.id, updates: { position: i } });
        }
      });

      if (changedUpdates.length === 0) return;

      const updateById = new Map(changedUpdates.map((u) => [u.id, u.updates]));
      changedUpdates.forEach((u) => recordPatch(u.id, u.updates));

      applyTasksUpdate((prevTasks) =>
        prevTasks.map((t) => {
          const update = updateById.get(t.id);
          return update ? { ...t, ...update } : t;
        })
      );

      enqueueSync(async () => {
        await runPositionUpdates(changedUpdates);
      });
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    markMutated();
    isDraggingRef.current = true;
    setActiveTaskIdWithMenu(null);

    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.classList.contains("task-input-field")
    ) {
      document.activeElement.blur();
    }

    const dragId = String(event.active.id);
    const draggedNode = findTaskNode(displayTasks, dragId);
    const hasExpandedChildren = Boolean(
      draggedNode &&
        !draggedNode.is_collapsed &&
        draggedNode.children &&
        draggedNode.children.length > 0
    );

    setDropAnimEnabled(!hasExpandedChildren);
    setActiveDragId(dragId);

    if (typeof window !== "undefined") {
      document.body.style.overflow = "hidden";
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    markMutated();
    isDraggingRef.current = false;
    setActiveDragId(null);

    if (typeof window !== "undefined") {
      document.body.style.overflow = "";
    }

    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const currentTasks = tasksRef.current;
    const activeTask = currentTasks.find((t) => t.id === active.id);
    const overTask = currentTasks.find((t) => t.id === over.id);

    if (activeTask && overTask && activeTask.parent_id === overTask.parent_id) {
      const siblings = currentTasks
        .filter((t) => t.parent_id === activeTask.parent_id)
        .sort((a, b) => a.position - b.position);

      const oldIndex = siblings.findIndex((t) => t.id === active.id);
      const newIndex = siblings.findIndex((t) => t.id === over.id);

      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

      const newSiblings = arrayMove(siblings, oldIndex, newIndex);
      const changedUpdates: { id: string; updates: { position: number } }[] = [];

      newSiblings.forEach((t, i) => {
        if (t.position !== i) {
          changedUpdates.push({ id: t.id, updates: { position: i } });
        }
      });

      if (changedUpdates.length === 0) return;

      const positionUpdates = new Map(changedUpdates.map((u) => [u.id, u.updates.position]));
      changedUpdates.forEach((u) => recordPatch(u.id, u.updates));

      applyTasksUpdate((prev) =>
        prev.map((t) => {
          const nextPos = positionUpdates.get(t.id);
          return nextPos !== undefined ? { ...t, position: nextPos } : t;
        })
      );

      enqueueSync(async () => {
        await runPositionUpdates(changedUpdates);
      });
    }
  };

  const handleDragCancel = () => {
    isDraggingRef.current = false;
    setActiveDragId(null);
    if (typeof window !== "undefined") {
      document.body.style.overflow = "";
    }
  };

  const toggleMobileCollapse = () => {
    if (type === "routine") setMobileRoutineCollapsed(!mobileRoutineCollapsed);
  };

  const getEmptyMessage = () => {
    if (viewMode === "archive") return "No Completed Records";
    if (viewMode === "trash") return "Trash is Empty";
    if (type === "routine") {
      if (tasks.length === 0) return "Add habits or daily tasks to start tracking your routine.";
      return "You're doing great!";
    }
    return "Clear Space";
  };

  const renderContent = () => {
    return (
      <div
        className={`px-3 md:px-5 pt-4 md:pt-5 pb-3 md:pb-4 min-h-[60px] flex-1 flex flex-col ${
          isCollapsedMobile ? "hidden md:flex" : "flex"
        }`}
      >
        {isLoading && tasks.length === 0 ? (
          <div className="space-y-3 py-2 px-3">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="w-[18px] h-[18px] rounded-[5px] bg-[#ebe8e2] dark:bg-[#333] animate-pulse" />
                <div className="h-3 bg-[#ebe8e2] dark:bg-[#333] rounded-full animate-pulse w-full" />
              </div>
            ))}
          </div>
        ) : displayTasks.length === 0 ? (
          <div className="flex flex-col flex-1 items-center justify-center py-10 gap-2 px-4 text-center">
            <span className="text-2xl opacity-20 dark:opacity-10 select-none text-[#3d3b33] dark:text-white">
              ✦
            </span>
            <p className="text-[12px] text-[#c4c0b8] dark:text-[#555] tracking-wide uppercase font-bold leading-relaxed">
              {getEmptyMessage()}
            </p>
          </div>
        ) : (
          <div className="space-y-[2px]">
            {viewMode === "focus" ? (
              <SortableContext
                id="sortable-root"
                items={displayTasks.map((t) => t.id)}
                strategy={verticalListSortingStrategy}
              >
                {displayTasks.map((t) => (
                  <RecursiveCheckbox
                    key={t.id}
                    task={t}
                    isEditMode={type === "normal" ? true : isEditMode}
                    viewMode={viewMode}
                    allTasks={tasks}
                    isFlatList={false}
                    onUpdate={onUpdate}
                    onDelete={onDelete}
                    onRestore={onRestore}
                    onAdd={onAdd}
                    onIndent={onIndent}
                    onUnindent={onUnindent}
                    onMoveUp={onMoveUp}
                    onMoveDown={onMoveDown}
                    onToggleCollapseAll={onToggleCollapseAll}
                    depth={0}
                    newTaskId={newTaskId}
                    setNewTaskId={setNewTaskId}
                    searchQuery={searchQuery}
                  />
                ))}
              </SortableContext>
            ) : (
              displayTasks.map((t) => (
                <RecursiveCheckbox
                  key={t.id}
                  task={t}
                  isEditMode={type === "normal" ? true : isEditMode}
                  viewMode={viewMode}
                  allTasks={tasks}
                  isFlatList={
                    viewMode === "trash" || (viewMode === "archive" && archiveLayout === "list")
                  }
                  onUpdate={onUpdate}
                  onDelete={onDelete}
                  onRestore={onRestore}
                  onAdd={onAdd}
                  onIndent={onIndent}
                  onUnindent={onUnindent}
                  onMoveUp={onMoveUp}
                  onMoveDown={onMoveDown}
                  onToggleCollapseAll={onToggleCollapseAll}
                  depth={0}
                  newTaskId={newTaskId}
                  setNewTaskId={setNewTaskId}
                  searchQuery={searchQuery}
                />
              ))
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={sectionRef}
      className="relative flex flex-col h-full bg-white/70 dark:bg-[#1a1a1a]/80 backdrop-blur-sm border border-[#ebe8e2] dark:border-[#333] rounded-[28px] overflow-hidden shadow-[0_2px_16px_rgba(44,43,39,0.05)] transition-all duration-300"
    >
      <div className="px-5 md:px-8 pt-6 md:pt-8 pb-4 md:pb-5 border-b border-[#f0ede8] dark:border-[#2a2a2a] shrink-0">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-4 w-full">
            <div className="flex items-center gap-2">
              <h2
                className="text-[22px] md:text-[26px] text-[#3d3b33] dark:text-[#f0f0f0] leading-none font-medium font-serif tracking-tight cursor-pointer hover:opacity-80 transition-opacity"
                onClick={() =>
                  document
                    .getElementById("tasks-scroll-container")
                    ?.scrollTo({ top: 0, behavior: "smooth" })
                }
              >
                {title}
              </h2>
              {type === "routine" && (
                <button
                  onClick={toggleMobileCollapse}
                  className="md:hidden p-1.5 -ml-1 text-[#b0ad9a] dark:text-[#7a7a7a] active:bg-gray-100 dark:active:bg-[#333] rounded-lg transition-colors"
                  data-tooltip-id="task-tooltip"
                  data-tooltip-content={isCollapsedMobile ? "Expand" : "Collapse"}
                >
                  {isCollapsedMobile ? <ChevronDown size={20} /> : <ChevronUp size={20} />}
                </button>
              )}
            </div>

            {viewMode === "focus" && (
              <div className="flex items-center gap-2 shrink-0 h-8 md:h-9">
                {type === "normal" && (
                  <button
                    onClick={() => onAdd(null)}
                    className="flex w-8 h-8 md:w-9 md:h-9 items-center justify-center bg-[#f7f5f0] dark:bg-[#252525] text-[#c2956e] dark:text-[#d1a784] rounded-full hover:bg-[#c2956e]/10 dark:hover:bg-[#b0855f]/20 transition-all shadow-sm border border-[#e0ddd5] dark:border-[#333]"
                    data-tooltip-id="task-tooltip"
                    data-tooltip-content="Add Task"
                  >
                    <Plus size={18} strokeWidth={2.5} />
                  </button>
                )}

                {type === "routine" && isEditMode && (
                  <button
                    onClick={() => onAdd(null)}
                    className="flex w-8 h-8 md:w-9 md:h-9 items-center justify-center bg-[#f7f5f0] dark:bg-[#252525] text-[#c2956e] dark:text-[#d1a784] rounded-full hover:bg-[#c2956e]/10 dark:hover:bg-[#b0855f]/20 transition-all shadow-sm border border-[#e0ddd5] dark:border-[#333]"
                    data-tooltip-id="task-tooltip"
                    data-tooltip-content="Add Routine Item"
                  >
                    <Plus size={18} strokeWidth={2.5} />
                  </button>
                )}

                {type === "routine" && (
                  <button
                    onClick={() => {
                      const nextMode = !isEditMode;
                      setIsEditMode(nextMode);
                      if (nextMode && type === "routine" && mobileRoutineCollapsed) {
                        setMobileRoutineCollapsed(false);
                      }
                    }}
                    className={`flex items-center justify-center gap-1.5 px-3 md:px-4 h-8 md:h-9 rounded-full text-[10px] md:text-[11px] font-[600] tracking-[0.08em] uppercase transition-all duration-200 shadow-sm border ${
                      isEditMode
                        ? "bg-[#c2956e] dark:bg-[#b0855f] text-white border-[#c2956e] dark:border-[#b0855f] shadow-md"
                        : "bg-[#f7f5f0] dark:bg-[#252525] text-[#c2956e] dark:text-[#d1a784] border-[#e0ddd5] dark:border-[#333] hover:bg-[#c2956e]/10 dark:hover:bg-[#b0855f]/20"
                    }`}
                  >
                    {isEditMode ? (
                      <>
                        <CheckCircle2 size={14} className="md:w-[15px] md:h-[15px]" />
                        <span className="hidden sm:inline">Done</span>
                      </>
                    ) : (
                      <>
                        <Edit3 size={14} className="md:w-[15px] md:h-[15px]" />
                        <span className="hidden sm:inline">Edit</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>

          {viewMode === "focus" && type === "routine" && totalTasksCount > 0 && (
            <div className="flex items-center gap-2 mt-0.5">
              <div className="w-24 md:w-28 h-[3px] bg-[#ebe8e2] dark:bg-[#333] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#7ca982] dark:bg-[#6a9a70] rounded-full transition-all duration-500"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span className="text-[11px] text-[#b0ad9a] dark:text-[#7a7a7a] tracking-wide">
                {progressPercent}%
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar flex flex-col">
        {viewMode === "focus" ? (
          <DndContext
            id={`tasks-dnd-${type}`}
            sensors={sensors}
            collisionDetection={siblingCollisionDetection}
            modifiers={[restrictToVerticalAxis]}
            autoScroll={{ activator: AutoScrollActivator.Pointer }}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            {renderContent()}
            {mounted &&
              createPortal(
                <DragOverlay
                  dropAnimation={
                    dropAnimEnabled
                      ? {
                          duration: 180,
                          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                          sideEffects: defaultDropAnimationSideEffects({
                            styles: {
                              active: {
                                opacity: "0",
                              },
                            },
                          }),
                        }
                      : null
                  }
                  style={{ height: "auto" }}
                  zIndex={1000}
                >
                  {activeDragTask ? (
                    <TaskDragOverlay task={activeDragTask} depth={activeDragDepth} />
                  ) : null}
                </DragOverlay>,
                document.body
              )}
          </DndContext>
        ) : (
          renderContent()
        )}
      </div>
    </div>
  );
}