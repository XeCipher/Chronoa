// frontend/lib/taskSync.ts
import { supabase } from "@/lib/supabase";
import { Task } from "@/types/app.types";

export type TaskType = "routine" | "normal";
export type SyncStatus = "idle" | "syncing" | "pending";
export type BulkOpKind = "empty_trash" | "clear_history";

export interface TaskSnapshot {
  tasks: Task[];
  isLoading: boolean;
  syncStatus: SyncStatus;
}

export interface TaskPatchEntry {
  id: string;
  updates: Partial<Task>;
}

interface PendingBulkOp {
  createdAtIso: string;
  keepIds: string[];
}

interface PersistedQueue {
  userId: string;
  inserts: Record<string, Task>;
  patches: Record<string, Partial<Task>>;
  deletes: string[];
  bulkOps: Partial<Record<BulkOpKind, PendingBulkOp>>;
  fieldVersions: Record<string, number>;
}

interface RecentlyConfirmedEntry {
  fields: Partial<Task>;
  times: Record<string, number>;
}

interface QueryErrorLike {
  name?: string;
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
  status?: number;
}

interface TaskStore {
  type: TaskType;
  hydrated: boolean;
  hydratedUserId: string | null;
  userId: string | null;
  hasLoadedCache: boolean;
  hasLoadedServer: boolean;
  tasks: Task[];
  snapshot: TaskSnapshot;
  pendingInserts: Map<string, Task>;
  pendingPatches: Map<string, Partial<Task>>;
  pendingDeletes: Set<string>;
  pendingBulkOps: Map<BulkOpKind, PendingBulkOp>;
  fieldVersions: Map<string, number>;
  inFlightInsertIds: Set<string>;
  recentlyConfirmed: Map<string, RecentlyConfirmedEntry>;
  recentlyConfirmedBulkOps: Map<BulkOpKind, number>;
  lastMutationOrConfirmAt: number;
  lastFetchAt: number;
  fetchSeq: number;
  isDraining: boolean;
  drainRequested: boolean;
  retryAttempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  trailingFetchTimer: ReturnType<typeof setTimeout> | null;
  needsTrailingFetch: boolean;
  persistPendingTimer: ReturnType<typeof setTimeout> | null;
  persistCacheTimer: ReturnType<typeof setTimeout> | null;
  slowSyncTimer: ReturnType<typeof setTimeout> | null;
  isSlowSync: boolean;
  hasPendingRetry: boolean;
  syncStatus: SyncStatus;
  activeDragCount: number;
  listeners: Set<() => void>;
}

export const USER_ID_CACHE_KEY = "chronoa_user_id";

const MUTATION_TIMEOUT_MS = 12000;
const FETCH_TIMEOUT_MS = 15000;
const SESSION_TIMEOUT_MS = 4000;
const CONFIRM_HOLD_MS = 3500;
const SLOW_SYNC_INDICATOR_MS = 600;
const MUTATION_FETCH_COOLDOWN_MS = 1500;
const DELETE_CHUNK_SIZE = 100;
const PATCH_CONCURRENCY = 4;
const RETRY_DELAYS_MS = [1500, 3000, 6000, 12000, 20000];

const getCacheKey = (type: TaskType) => `chronoa_cache_tasks_${type}`;
const getPendingKey = (type: TaskType) => `chronoa_pending_tasks_${type}_v1`;

const createEmptyStore = (type: TaskType): TaskStore => ({
  type,
  hydrated: false,
  hydratedUserId: null,
  userId: null,
  hasLoadedCache: false,
  hasLoadedServer: false,
  tasks: [],
  snapshot: { tasks: [], isLoading: true, syncStatus: "idle" },
  pendingInserts: new Map(),
  pendingPatches: new Map(),
  pendingDeletes: new Set(),
  pendingBulkOps: new Map(),
  fieldVersions: new Map(),
  inFlightInsertIds: new Set(),
  recentlyConfirmed: new Map(),
  recentlyConfirmedBulkOps: new Map(),
  lastMutationOrConfirmAt: 0,
  lastFetchAt: 0,
  fetchSeq: 0,
  isDraining: false,
  drainRequested: false,
  retryAttempt: 0,
  retryTimer: null,
  trailingFetchTimer: null,
  needsTrailingFetch: false,
  persistPendingTimer: null,
  persistCacheTimer: null,
  slowSyncTimer: null,
  isSlowSync: false,
  hasPendingRetry: false,
  syncStatus: "idle",
  activeDragCount: 0,
  listeners: new Set(),
});

const stores: Record<TaskType, TaskStore> = {
  routine: createEmptyStore("routine"),
  normal: createEmptyStore("normal"),
};

let cachedUserId: string | null = null;
let lifecycleAttached = false;

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

export function compareTasks(a: Task, b: Task): number {
  if (a.position !== b.position) return a.position - b.position;
  const createdDiff = (a.created_at || "").localeCompare(b.created_at || "");
  if (createdDiff !== 0) return createdDiff;
  return a.id.localeCompare(b.id);
}

function areTasksEqual(a: Task[], b: Task[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.user_id !== y.user_id ||
      x.title !== y.title ||
      x.is_completed !== y.is_completed ||
      x.task_type !== y.task_type ||
      x.parent_id !== y.parent_id ||
      x.position !== y.position ||
      x.created_at !== y.created_at ||
      x.completed_at !== y.completed_at ||
      x.deleted_at !== y.deleted_at ||
      (x.color ?? null) !== (y.color ?? null) ||
      Boolean(x.keep_alive) !== Boolean(y.keep_alive) ||
      Boolean(x.is_collapsed) !== Boolean(y.is_collapsed)
    ) {
      return false;
    }
  }
  return true;
}

function withPromiseTimeout<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Request timed out")), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function runWithAbort<T>(
  runner: (signal: AbortSignal) => PromiseLike<{ data?: T; error: QueryErrorLike | null }>,
  ms: number
): Promise<{ data?: T; error: QueryErrorLike | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await runner(controller.signal);
  } catch (err) {
    const e = err as { name?: string; message?: string; code?: string } | null;
    return {
      error: {
        name: e?.name,
        code: e?.code || (e?.name === "AbortError" ? "TIMEOUT" : "NETWORK_ERROR"),
        message: e?.message || "Network request failed",
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function isDuplicateKeyError(error: QueryErrorLike | null | undefined): boolean {
  return error?.code === "23505";
}

function isForeignKeyParentError(error: QueryErrorLike | null | undefined): boolean {
  if (error?.code !== "23503") return false;
  const combined = `${error.message || ""} ${error.details || ""}`.toLowerCase();
  return combined.includes("parent_id");
}

function isTransientError(error: QueryErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (isDuplicateKeyError(error) || isForeignKeyParentError(error)) return false;

  const code = String(error.code || "").toUpperCase();
  const msg = String(error.message || "").toLowerCase();
  const status = error.status;

  if (code === "TIMEOUT" || code === "NETWORK_ERROR" || code === "PGRST301" || code === "PGRST302") {
    return true;
  }
  if (status && (status === 401 || status === 408 || status === 429 || status >= 500)) {
    return true;
  }
  if (
    msg.includes("fetch") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("abort") ||
    msg.includes("offline") ||
    msg.includes("jwt")
  ) {
    return true;
  }

  // Only permanent Postgres constraint/syntax errors (22xxx, 23xxx, 42xxx) should stop retrying
  if (/^(22|23|42)/.test(code)) {
    return false;
  }

  return true;
}

function sortPendingInserts(list: Task[]): Task[] {
  const byId = new Map(list.map((t) => [t.id, t]));
  const result: Task[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visit = (t: Task) => {
    if (visited.has(t.id) || visiting.has(t.id)) return;
    visiting.add(t.id);
    if (t.parent_id && byId.has(t.parent_id)) {
      visit(byId.get(t.parent_id)!);
    }
    visiting.delete(t.id);
    visited.add(t.id);
    result.push(t);
  };

  list.forEach(visit);
  return result;
}

function canonicalPatchKey(patch: Partial<Task>): string {
  const sorted: Record<string, unknown> = {};
  Object.keys(patch)
    .sort()
    .forEach((k) => {
      sorted[k] = patch[k as keyof Task];
    });
  return JSON.stringify(sorted);
}

function readCachedUserId(): string | null {
  if (cachedUserId) return cachedUserId;
  if (typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(USER_ID_CACHE_KEY);
    if (stored) {
      cachedUserId = stored;
      return stored;
    }
  } catch {}
  return null;
}

function writeCachedUserId(uid: string | null) {
  cachedUserId = uid;
  if (typeof window === "undefined") return;
  try {
    if (uid) localStorage.setItem(USER_ID_CACHE_KEY, uid);
    else localStorage.removeItem(USER_ID_CACHE_KEY);
  } catch {}
}

export function getCachedTaskUserId(): string | null {
  return readCachedUserId();
}

export async function resolveTaskUserId(): Promise<string | null> {
  const fast = readCachedUserId();
  if (fast) return fast;

  try {
    const {
      data: { session },
    } = await withPromiseTimeout(supabase.auth.getSession(), SESSION_TIMEOUT_MS);
    if (session?.user?.id) {
      writeCachedUserId(session.user.id);
      return session.user.id;
    }
  } catch {}

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return null;
  }

  try {
    const {
      data: { user },
    } = await withPromiseTimeout(supabase.auth.getUser(), SESSION_TIMEOUT_MS);
    if (user?.id) {
      writeCachedUserId(user.id);
      return user.id;
    }
  } catch {}

  return null;
}

function hasPendingWork(store: TaskStore): boolean {
  return (
    store.pendingBulkOps.size > 0 ||
    store.pendingDeletes.size > 0 ||
    store.pendingInserts.size > 0 ||
    store.pendingPatches.size > 0
  );
}

function computeSyncStatus(store: TaskStore): SyncStatus {
  if (!hasPendingWork(store)) return "idle";
  if (store.hasPendingRetry) return "pending";
  if (store.isDraining && store.isSlowSync) return "syncing";
  return "idle";
}

function emit(store: TaskStore) {
  const nextStatus = computeSyncStatus(store);
  const nextLoading = !store.hasLoadedCache && !store.hasLoadedServer && store.tasks.length === 0;

  if (
    store.snapshot.tasks !== store.tasks ||
    store.snapshot.isLoading !== nextLoading ||
    store.snapshot.syncStatus !== nextStatus
  ) {
    store.syncStatus = nextStatus;
    store.snapshot = {
      tasks: store.tasks,
      isLoading: nextLoading,
      syncStatus: nextStatus,
    };
  }

  store.listeners.forEach((listener) => listener());
}

function persistPending(store: TaskStore, immediate = false) {
  if (typeof window === "undefined") return;

  const writeNow = () => {
    if (store.persistPendingTimer) {
      clearTimeout(store.persistPendingTimer);
      store.persistPendingTimer = null;
    }
    try {
      if (!hasPendingWork(store)) {
        localStorage.removeItem(getPendingKey(store.type));
        return;
      }
      const ownerId = store.userId || readCachedUserId();
      if (!ownerId) return;

      const payload: PersistedQueue = {
        userId: ownerId,
        inserts: Object.fromEntries(store.pendingInserts),
        patches: Object.fromEntries(store.pendingPatches),
        deletes: Array.from(store.pendingDeletes),
        bulkOps: Object.fromEntries(store.pendingBulkOps),
        fieldVersions: Object.fromEntries(store.fieldVersions),
      };
      localStorage.setItem(getPendingKey(store.type), JSON.stringify(payload));
    } catch {}
  };

  if (immediate) {
    writeNow();
    return;
  }

  if (store.persistPendingTimer) clearTimeout(store.persistPendingTimer);
  store.persistPendingTimer = setTimeout(writeNow, 120);
}

function persistCache(store: TaskStore, immediate = false) {
  if (typeof window === "undefined") return;
  if (!store.hasLoadedCache && !store.hasLoadedServer && store.tasks.length === 0) return;

  const writeNow = () => {
    if (store.persistCacheTimer) {
      clearTimeout(store.persistCacheTimer);
      store.persistCacheTimer = null;
    }
    try {
      localStorage.setItem(getCacheKey(store.type), JSON.stringify(store.tasks));
    } catch {}
  };

  if (immediate) {
    writeNow();
    return;
  }

  if (store.persistCacheTimer) clearTimeout(store.persistCacheTimer);
  store.persistCacheTimer = setTimeout(writeNow, 250);
}

function pruneRecentlyConfirmed(store: TaskStore) {
  const now = Date.now();
  store.recentlyConfirmed.forEach((entry, id) => {
    let remaining = false;
    const nextFields: Partial<Task> = {};
    const nextTimes: Record<string, number> = {};

    (Object.keys(entry.times) as (keyof Task)[]).forEach((k) => {
      const keyStr = String(k);
      if (now - entry.times[keyStr] < CONFIRM_HOLD_MS) {
        (nextFields as Record<string, unknown>)[keyStr] = entry.fields[k];
        nextTimes[keyStr] = entry.times[keyStr];
        remaining = true;
      }
    });

    if (remaining) {
      store.recentlyConfirmed.set(id, { fields: nextFields, times: nextTimes });
    } else {
      store.recentlyConfirmed.delete(id);
    }
  });

  store.recentlyConfirmedBulkOps.forEach((confirmedAt, kind) => {
    if (now - confirmedAt >= CONFIRM_HOLD_MS) {
      store.recentlyConfirmedBulkOps.delete(kind);
    }
  });
}

function pruneFieldVersionsForId(store: TaskStore, id: string) {
  if (store.pendingInserts.has(id) || store.pendingPatches.has(id)) return;
  const prefix = `${id}:`;
  Array.from(store.fieldVersions.keys()).forEach((key) => {
    if (key.startsWith(prefix)) {
      store.fieldVersions.delete(key);
    }
  });
}

function recordPatch(store: TaskStore, id: string, updates: Partial<Task>) {
  const existing = store.pendingPatches.get(id) || {};
  store.pendingPatches.set(id, { ...existing, ...updates });

  const keys = Object.keys(updates) as (keyof Task)[];
  keys.forEach((key) => {
    const verKey = `${id}:${String(key)}`;
    store.fieldVersions.set(verKey, (store.fieldVersions.get(verKey) || 0) + 1);
  });

  // Ensure a newly trashed or completed task isn't hidden by a previously queued bulk clear
  if (hasOwn(updates, "deleted_at") && updates.deleted_at !== null) {
    const op = store.pendingBulkOps.get("empty_trash");
    if (op && !op.keepIds.includes(id)) op.keepIds.push(id);
  }
  if (hasOwn(updates, "is_completed") && updates.is_completed === true) {
    const op = store.pendingBulkOps.get("clear_history");
    if (op && !op.keepIds.includes(id)) op.keepIds.push(id);
  }
}

function snapshotTaskPatch(store: TaskStore, id: string) {
  const patch = store.pendingPatches.get(id);
  if (!patch) return null;
  const payload: Partial<Task> = { ...patch };
  const versions: Record<string, number> = {};
  Object.keys(payload).forEach((key) => {
    versions[key] = store.fieldVersions.get(`${id}:${key}`) || 0;
  });
  return { payload, versions };
}

function clearConfirmedFields(
  store: TaskStore,
  id: string,
  snapshotVersions: Record<string, number>,
  confirmedPayload: Partial<Task>
) {
  const now = Date.now();
  store.lastMutationOrConfirmAt = now;

  const existing = store.pendingPatches.get(id);
  const next: Partial<Task> = existing ? { ...existing } : {};

  const recent = store.recentlyConfirmed.get(id) || { fields: {}, times: {} };

  Object.keys(snapshotVersions).forEach((key) => {
    const confirmedVer = snapshotVersions[key];
    const latestVer = store.fieldVersions.get(`${id}:${key}`) || 0;
    if (latestVer <= confirmedVer) {
      if (hasOwn(confirmedPayload, key)) {
        (recent.fields as Record<string, unknown>)[key] = confirmedPayload[key as keyof Task];
        recent.times[key] = now;
      }
      delete next[key as keyof Task];
    }
  });

  if (Object.keys(recent.times).length > 0) {
    store.recentlyConfirmed.set(id, recent);
  }

  if (Object.keys(next).length > 0) {
    store.pendingPatches.set(id, next);
  } else {
    store.pendingPatches.delete(id);
  }

  pruneFieldVersionsForId(store, id);
}

function cleanupDeletedMetadata(store: TaskStore, ids: string[]) {
  ids.forEach((id) => {
    store.pendingDeletes.delete(id);
    store.pendingInserts.delete(id);
    store.pendingPatches.delete(id);
    store.recentlyConfirmed.delete(id);
    pruneFieldVersionsForId(store, id);
  });
}

function matchesPendingBulkOp(store: TaskStore, task: Task): boolean {
  const emptyTrash = store.pendingBulkOps.get("empty_trash");
  if (emptyTrash && task.deleted_at !== null && !emptyTrash.keepIds.includes(task.id)) {
    return true;
  }

  const clearHistory = store.pendingBulkOps.get("clear_history");
  if (
    clearHistory &&
    store.type === "normal" &&
    task.is_completed &&
    task.deleted_at === null &&
    !clearHistory.keepIds.includes(task.id)
  ) {
    return true;
  }

  return false;
}

function mergeServerTasks(store: TaskStore, serverTasks: Task[], queryStartedAt: number): Task[] {
  pruneRecentlyConfirmed(store);

  const merged: Task[] = [];
  const seenIds = new Set<string>();

  for (const rawTask of serverTasks) {
    if (store.pendingDeletes.has(rawTask.id)) continue;

    let task = rawTask;
    const recent = store.recentlyConfirmed.get(rawTask.id);
    if (recent && queryStartedAt > 0) {
      const applied: Partial<Task> = {};
      let hasApplied = false;
      for (const k of Object.keys(recent.times)) {
        if (recent.times[k] >= queryStartedAt) {
          (applied as Record<string, unknown>)[k] = recent.fields[k as keyof Task];
          hasApplied = true;
        }
      }
      if (hasApplied) {
        task = { ...task, ...applied };
      }
    }

    const patch = store.pendingPatches.get(rawTask.id);
    if (patch) {
      task = { ...task, ...patch };
    }

    if (matchesPendingBulkOp(store, task)) continue;

    merged.push(task);
    seenIds.add(task.id);
  }

  store.pendingInserts.forEach((baseTask, id) => {
    if (store.pendingDeletes.has(id) || seenIds.has(id)) return;
    const patch = store.pendingPatches.get(id);
    const mergedTask = patch ? { ...baseTask, ...patch } : baseTask;
    if (matchesPendingBulkOp(store, mergedTask)) return;
    merged.push(mergedTask);
    seenIds.add(id);
  });

  merged.sort(compareTasks);
  return merged;
}

function hydratePendingForUser(store: TaskStore, uid: string) {
  if (typeof window === "undefined") return;
  if (store.hydratedUserId === uid) return;

  store.userId = uid;
  store.hydratedUserId = uid;

  try {
    const raw = localStorage.getItem(getPendingKey(store.type));
    if (!raw) return;

    const parsed = JSON.parse(raw) as PersistedQueue;
    if (!parsed || parsed.userId !== uid) {
      localStorage.removeItem(getPendingKey(store.type));
      return;
    }

    if (parsed.inserts) {
      Object.entries(parsed.inserts).forEach(([id, task]) => {
        if (!store.pendingInserts.has(id) && !store.pendingDeletes.has(id)) {
          store.pendingInserts.set(id, task);
        }
      });
    }
    if (parsed.patches) {
      Object.entries(parsed.patches).forEach(([id, patch]) => {
        if (!store.pendingDeletes.has(id)) {
          const existing = store.pendingPatches.get(id);
          // Live in-memory edits always win over hydrated values
          store.pendingPatches.set(id, existing ? { ...patch, ...existing } : { ...patch });
        }
      });
    }
    if (Array.isArray(parsed.deletes)) {
      parsed.deletes.forEach((id) => store.pendingDeletes.add(id));
    }
    if (parsed.bulkOps) {
      (Object.keys(parsed.bulkOps) as BulkOpKind[]).forEach((kind) => {
        const entry = parsed.bulkOps[kind];
        if (entry && !store.pendingBulkOps.has(kind)) {
          store.pendingBulkOps.set(kind, {
            createdAtIso: entry.createdAtIso,
            keepIds: Array.isArray(entry.keepIds) ? [...entry.keepIds] : [],
          });
        }
      });
    }
    if (parsed.fieldVersions) {
      Object.entries(parsed.fieldVersions).forEach(([key, ver]) => {
        const curr = store.fieldVersions.get(key) || 0;
        if (ver > curr) store.fieldVersions.set(key, ver);
      });
    }

    if (hasPendingWork(store)) {
      const overlayed = mergeServerTasks(store, store.tasks, 0);
      if (!areTasksEqual(store.tasks, overlayed)) {
        store.tasks = overlayed;
        persistCache(store, false);
      }
      scheduleDrain(store, 0);
    }
  } catch {
    try {
      localStorage.removeItem(getPendingKey(store.type));
    } catch {}
  }
}

export function hydrateTaskStore(type: TaskType) {
  attachBrowserLifecycleListeners();
  const store = stores[type];
  if (typeof window === "undefined") return;

  if (!store.hydrated) {
    store.hydrated = true;
    try {
      const rawCache = localStorage.getItem(getCacheKey(type));
      if (rawCache) {
        const parsed = JSON.parse(rawCache) as Task[];
        if (Array.isArray(parsed)) {
          store.tasks = parsed.sort(compareTasks);
          store.hasLoadedCache = true;
        }
      }
    } catch {}
  }

  const uid = readCachedUserId();
  if (uid) {
    hydratePendingForUser(store, uid);
  }

  emit(store);
}

function scheduleTrailingFetch(store: TaskStore, delayMs = 1600) {
  store.needsTrailingFetch = false;
  if (store.trailingFetchTimer) clearTimeout(store.trailingFetchTimer);
  store.trailingFetchTimer = setTimeout(() => {
    store.trailingFetchTimer = null;
    void fetchTasksFromServer(store.type, true);
  }, Math.max(200, delayMs));
}

function scheduleRetry(store: TaskStore) {
  if (store.retryTimer) clearTimeout(store.retryTimer);
  const idx = Math.min(store.retryAttempt, RETRY_DELAYS_MS.length - 1);
  const delay = RETRY_DELAYS_MS[idx];
  store.retryAttempt += 1;
  store.hasPendingRetry = true;
  emit(store);

  store.retryTimer = setTimeout(() => {
    store.retryTimer = null;
    void drainStore(store);
  }, delay);
}

function clearSlowSyncTimer(store: TaskStore) {
  if (store.slowSyncTimer) {
    clearTimeout(store.slowSyncTimer);
    store.slowSyncTimer = null;
  }
  store.isSlowSync = false;
}

function scheduleDrain(store: TaskStore, delayMs = 0) {
  if (store.retryTimer) {
    clearTimeout(store.retryTimer);
    store.retryTimer = null;
  }
  store.hasPendingRetry = false;
  store.retryAttempt = 0;

  if (store.isDraining) {
    store.drainRequested = true;
    return;
  }

  if (delayMs > 0) {
    setTimeout(() => void drainStore(store), delayMs);
  } else {
    void drainStore(store);
  }
}

function buildInsertPayload(store: TaskStore, base: Task, patchPayload: Partial<Task> | null) {
  const merged = patchPayload ? { ...base, ...patchPayload } : base;
  const insertPayload: Record<string, unknown> = {
    id: merged.id,
    user_id: merged.user_id,
    title: merged.title,
    task_type: store.type,
    parent_id: merged.parent_id,
    position: merged.position,
  };

  if (patchPayload) {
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
      if (hasOwn(patchPayload, key)) {
        insertPayload[key] = patchPayload[key];
      }
    });
  }

  return { merged, insertPayload };
}

async function runInsertBatch(
  store: TaskStore,
  uid: string,
  readyTasks: Task[]
): Promise<{ madeProgress: boolean; hadTransientError: boolean }> {
  const status = { madeProgress: false, hadTransientError: false };

  const prepared = readyTasks.map((base) => {
    const snap = snapshotTaskPatch(store, base.id);
    const { merged, insertPayload } = buildInsertPayload(store, base, snap?.payload ?? null);
    insertPayload.user_id = uid;
    return { base, merged, snap, insertPayload };
  });

  prepared.forEach((item) => store.inFlightInsertIds.add(item.base.id));

  const handleInsertSuccess = (item: (typeof prepared)[number]) => {
    store.pendingInserts.delete(item.base.id);
    if (item.snap) {
      clearConfirmedFields(store, item.base.id, item.snap.versions, item.snap.payload);
    } else {
      store.lastMutationOrConfirmAt = Date.now();
    }
    status.madeProgress = true;
  };

  const handleSingleInsertError = (
    item: (typeof prepared)[number],
    error: QueryErrorLike
  ) => {
    if (isDuplicateKeyError(error)) {
      // Response may have dropped after Postgres committed; keep pendingPatches so newer edits still sync
      store.pendingInserts.delete(item.base.id);
      store.lastMutationOrConfirmAt = Date.now();
      status.madeProgress = true;
      return;
    }

    if (isForeignKeyParentError(error)) {
      const parentId = item.merged.parent_id;
      if (!parentId || !store.pendingInserts.has(parentId)) {
        if (item.merged.deleted_at) {
          cleanupDeletedMetadata(store, [item.base.id]);
        } else {
          const rescued: Task = { ...item.base, parent_id: null };
          store.pendingInserts.set(item.base.id, rescued);
          recordPatch(store, item.base.id, { parent_id: null });
          store.tasks = store.tasks
            .map((t) => (t.id === item.base.id ? { ...t, parent_id: null } : t))
            .sort(compareTasks);
          persistCache(store, false);
          emit(store);
        }
        status.madeProgress = true;
        return;
      }
    }

    console.error("Failed to insert task:", error);
    status.hadTransientError = true;
  };

  try {
    if (prepared.length === 1) {
      const item = prepared[0];
      const { error } = await runWithAbort(
        (signal) => supabase.from("tasks").insert(item.insertPayload).abortSignal(signal),
        MUTATION_TIMEOUT_MS
      );
      if (!error) handleInsertSuccess(item);
      else handleSingleInsertError(item, error);
      return status;
    }

    const { error } = await runWithAbort(
      (signal) =>
        supabase
          .from("tasks")
          .insert(prepared.map((p) => p.insertPayload))
          .abortSignal(signal),
      MUTATION_TIMEOUT_MS
    );

    if (!error) {
      prepared.forEach(handleInsertSuccess);
      return status;
    }

    if (isTransientError(error)) {
      console.error("Failed to batch insert tasks:", error);
      return { madeProgress: false, hadTransientError: true };
    }

    // One duplicate/invalid row shouldn't block the remaining valid inserts in the batch
    for (const item of prepared) {
      const { error: singleErr } = await runWithAbort(
        (signal) => supabase.from("tasks").insert(item.insertPayload).abortSignal(signal),
        MUTATION_TIMEOUT_MS
      );
      if (!singleErr) handleInsertSuccess(item);
      else handleSingleInsertError(item, singleErr);
    }
  } finally {
    prepared.forEach((item) => store.inFlightInsertIds.delete(item.base.id));
  }

  return status;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

async function drainStore(store: TaskStore) {
  if (store.isDraining) {
    store.drainRequested = true;
    return;
  }
  if (!hasPendingWork(store)) {
    clearSlowSyncTimer(store);
    store.hasPendingRetry = false;
    store.retryAttempt = 0;
    emit(store);
    return;
  }

  store.isDraining = true;
  store.drainRequested = false;
  clearSlowSyncTimer(store);
  store.slowSyncTimer = setTimeout(() => {
    if (store.isDraining && hasPendingWork(store)) {
      store.isSlowSync = true;
      emit(store);
    }
  }, SLOW_SYNC_INDICATOR_MS);

  try {
    while (hasPendingWork(store)) {
      const uid = await resolveTaskUserId();
      if (!uid) {
        break;
      }
      hydratePendingForUser(store, uid);

      const cycle = { madeProgress: false, hadTransientError: false };

      // 1. Run bulk clears first so newly added/updated items created after the clear are untouched
      if (store.pendingBulkOps.size > 0) {
        const bulkEntries = Array.from(store.pendingBulkOps.entries());
        for (const [kind, op] of bulkEntries) {
          const { error } = await runWithAbort((signal) => {
            if (kind === "empty_trash") {
              return supabase
                .from("tasks")
                .delete()
                .eq("user_id", uid)
                .eq("task_type", store.type)
                .not("deleted_at", "is", null)
                .abortSignal(signal);
            }

            let q = supabase
              .from("tasks")
              .delete()
              .eq("user_id", uid)
              .eq("task_type", "normal")
              .eq("is_completed", true)
              .is("deleted_at", null);

            if (op.keepIds.length > 0) {
              q = q.not("id", "in", `(${op.keepIds.join(",")})`);
            }
            return q.abortSignal(signal);
          }, MUTATION_TIMEOUT_MS);

          if (!error) {
            store.pendingBulkOps.delete(kind);
            const now = Date.now();
            store.recentlyConfirmedBulkOps.set(kind, now);
            store.lastMutationOrConfirmAt = now;
            cycle.madeProgress = true;
          } else {
            console.error(`Failed bulk task op (${kind}):`, error);
            cycle.hadTransientError = true;
            break;
          }
        }

        if (cycle.hadTransientError) break;
      }

      // 2. Permanent deletes (skip any row whose insert is still in-flight or un-sent)
      if (store.pendingDeletes.size > 0) {
        const deleteIds = Array.from(store.pendingDeletes).filter((id) => {
          if (store.inFlightInsertIds.has(id)) return false;
          if (store.pendingInserts.has(id)) {
            cleanupDeletedMetadata(store, [id]);
            cycle.madeProgress = true;
            return false;
          }
          return true;
        });

        for (let i = 0; i < deleteIds.length; i += DELETE_CHUNK_SIZE) {
          const chunk = deleteIds.slice(i, i + DELETE_CHUNK_SIZE);
          const { error } = await runWithAbort(
            (signal) =>
              supabase
                .from("tasks")
                .delete()
                .eq("user_id", uid)
                .in("id", chunk)
                .abortSignal(signal),
            MUTATION_TIMEOUT_MS
          );

          if (!error) {
            store.lastMutationOrConfirmAt = Date.now();
            cleanupDeletedMetadata(store, chunk);
            cycle.madeProgress = true;
          } else {
            console.error("Failed to delete tasks permanently:", error);
            cycle.hadTransientError = true;
            break;
          }
        }

        if (cycle.hadTransientError) break;
      }

      // 3. Inserts (parent-before-child; independent rows batch into a single request)
      if (store.pendingInserts.size > 0) {
        Array.from(store.pendingInserts.keys()).forEach((id) => {
          if (store.pendingDeletes.has(id) && !store.inFlightInsertIds.has(id)) {
            cleanupDeletedMetadata(store, [id]);
            cycle.madeProgress = true;
          }
        });

        const sorted = sortPendingInserts(Array.from(store.pendingInserts.values()));
        const ready = sorted.filter(
          (t) =>
            !store.inFlightInsertIds.has(t.id) &&
            (!t.parent_id || !store.pendingInserts.has(t.parent_id))
        );

        if (ready.length > 0) {
          const res = await runInsertBatch(store, uid, ready);
          if (res.madeProgress) cycle.madeProgress = true;
          if (res.hadTransientError) {
            cycle.hadTransientError = true;
            break;
          }
        }
      }

      // 4. Patches (group identical non-parent_id payloads, run distinct groups with bounded concurrency)
      if (store.pendingPatches.size > 0) {
        const groups = new Map<
          string,
          { payload: Partial<Task>; items: { id: string; versions: Record<string, number> }[] }
        >();

        store.pendingPatches.forEach((_, id) => {
          if (store.pendingInserts.has(id) || store.pendingDeletes.has(id)) return;
          const snap = snapshotTaskPatch(store, id);
          if (!snap || Object.keys(snap.payload).length === 0) return;

          // Keep parent_id moves isolated so a deleted parent on another device can't stall siblings
          const groupKey = hasOwn(snap.payload, "parent_id")
            ? `single:${id}`
            : canonicalPatchKey(snap.payload);

          const existing = groups.get(groupKey);
          if (existing) {
            existing.items.push({ id, versions: snap.versions });
          } else {
            groups.set(groupKey, {
              payload: snap.payload,
              items: [{ id, versions: snap.versions }],
            });
          }
        });

        const groupList = Array.from(groups.values());
        await runWithConcurrency(groupList, PATCH_CONCURRENCY, async (group) => {
          if (group.items.length === 1) {
            const item = group.items[0];
            const { error } = await runWithAbort(
              (signal) =>
                supabase
                  .from("tasks")
                  .update(group.payload)
                  .eq("id", item.id)
                  .eq("user_id", uid)
                  .abortSignal(signal),
              MUTATION_TIMEOUT_MS
            );

            if (!error) {
              clearConfirmedFields(store, item.id, item.versions, group.payload);
              cycle.madeProgress = true;
              return;
            }

            if (isForeignKeyParentError(error)) {
              const currVer = store.fieldVersions.get(`${item.id}:parent_id`) || 0;
              if (currVer <= (item.versions.parent_id || 0)) {
                const currPatch = store.pendingPatches.get(item.id);
                if (currPatch) {
                  const nextPatch = { ...currPatch };
                  delete nextPatch.parent_id;
                  if (Object.keys(nextPatch).length > 0) {
                    store.pendingPatches.set(item.id, nextPatch);
                  } else {
                    store.pendingPatches.delete(item.id);
                  }
                }
                store.needsTrailingFetch = true;
                cycle.madeProgress = true;
                return;
              }
            }

            console.error("Failed to update task:", error);
            cycle.hadTransientError = true;
            return;
          }

          const ids = group.items.map((x) => x.id);
          const { error } = await runWithAbort(
            (signal) =>
              supabase
                .from("tasks")
                .update(group.payload)
                .eq("user_id", uid)
                .in("id", ids)
                .abortSignal(signal),
            MUTATION_TIMEOUT_MS
          );

          if (!error) {
            group.items.forEach((item) =>
              clearConfirmedFields(store, item.id, item.versions, group.payload)
            );
            cycle.madeProgress = true;
            return;
          }

          if (isTransientError(error)) {
            console.error("Failed to batch update tasks:", error);
            cycle.hadTransientError = true;
            return;
          }

          // Fall back individually on non-network errors so one bad row doesn't stall the rest
          for (const item of group.items) {
            const { error: singleErr } = await runWithAbort(
              (signal) =>
                supabase
                  .from("tasks")
                  .update(group.payload)
                  .eq("id", item.id)
                  .eq("user_id", uid)
                  .abortSignal(signal),
              MUTATION_TIMEOUT_MS
            );
            if (!singleErr) {
              clearConfirmedFields(store, item.id, item.versions, group.payload);
              cycle.madeProgress = true;
            } else {
              console.error("Failed to update task:", singleErr);
              cycle.hadTransientError = true;
            }
          }
        });
      }

      if (cycle.hadTransientError) break;
      if (store.drainRequested) {
        store.drainRequested = false;
        continue;
      }
      if (!cycle.madeProgress) break;
    }
  } finally {
    store.isDraining = false;
    clearSlowSyncTimer(store);
    persistPending(store, true);

    if (hasPendingWork(store)) {
      scheduleRetry(store);
    } else {
      store.retryAttempt = 0;
      store.hasPendingRetry = false;
      emit(store);
      if (store.needsTrailingFetch) {
        scheduleTrailingFetch(store, 1200);
      }
    }
  }
}

export async function fetchTasksFromServer(
  type: TaskType,
  isBackgroundSync = false
): Promise<void> {
  attachBrowserLifecycleListeners();
  const store = stores[type];

  if (isBackgroundSync && (store.activeDragCount > 0 || store.isDraining || hasPendingWork(store))) {
    store.needsTrailingFetch = true;
    return;
  }

  if (isBackgroundSync) {
    const elapsedSinceMutate = Date.now() - store.lastMutationOrConfirmAt;
    if (elapsedSinceMutate < MUTATION_FETCH_COOLDOWN_MS) {
      // Defer instead of dropping so edits from another device still arrive right after cooldown
      scheduleTrailingFetch(store, MUTATION_FETCH_COOLDOWN_MS - elapsedSinceMutate + 150);
      return;
    }
  }

  const seq = ++store.fetchSeq;
  const queryStartedAt = Date.now();
  store.lastFetchAt = queryStartedAt;

  const uid = await resolveTaskUserId();
  if (seq !== store.fetchSeq) return;
  if (uid) hydratePendingForUser(store, uid);

  const { data, error } = await runWithAbort((signal) => {
    let query = supabase
      .from("tasks")
      .select("*")
      .eq("task_type", type)
      .order("position", { ascending: true });

    if (uid) {
      query = query.eq("user_id", uid);
    }
    return query.abortSignal(signal);
  }, FETCH_TIMEOUT_MS);

  if (seq !== store.fetchSeq) return;

  if (error || !data) {
    store.hasLoadedServer = true;
    emit(store);
    return;
  }

  if (
    store.activeDragCount > 0 ||
    (isBackgroundSync &&
      (store.isDraining ||
        hasPendingWork(store) ||
        store.lastMutationOrConfirmAt >= queryStartedAt))
  ) {
    store.needsTrailingFetch = true;
    return;
  }

  const merged = mergeServerTasks(store, data as Task[], queryStartedAt);
  store.hasLoadedServer = true;

  if (!areTasksEqual(store.tasks, merged)) {
    store.tasks = merged;
    persistCache(store, false);
  }

  emit(store);

  if (hasPendingWork(store) && !store.isDraining && !store.retryTimer) {
    scheduleDrain(store, 0);
  } else if (store.lastMutationOrConfirmAt >= queryStartedAt) {
    scheduleTrailingFetch(store, 1200);
  }
}

export function subscribeTaskStore(type: TaskType, listener: () => void): () => void {
  attachBrowserLifecycleListeners();
  const store = stores[type];
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

export function getTaskStoreSnapshot(type: TaskType): TaskSnapshot {
  return stores[type].snapshot;
}

export function getCurrentTasks(type: TaskType): Task[] {
  return stores[type].tasks;
}

export function hasTaskPendingDelete(type: TaskType, id: string): boolean {
  return stores[type].pendingDeletes.has(id);
}

export function setTaskStoreDragging(type: TaskType, isDragging: boolean) {
  const store = stores[type];
  if (isDragging) {
    store.activeDragCount += 1;
  } else {
    store.activeDragCount = Math.max(0, store.activeDragCount - 1);
    if (store.activeDragCount === 0 && store.needsTrailingFetch && !store.isDraining && !hasPendingWork(store)) {
      scheduleTrailingFetch(store, 500);
    }
  }
}

export function flushTaskStore(type: TaskType) {
  const store = stores[type];
  if (hasPendingWork(store)) {
    scheduleDrain(store, 0);
  } else if (Date.now() - store.lastFetchAt > 2000) {
    void fetchTasksFromServer(type, true);
  }
}

export function queueInsertTask(
  type: TaskType,
  newTask: Task,
  additionalPatches: TaskPatchEntry[] = []
) {
  attachBrowserLifecycleListeners();
  const store = stores[type];
  store.userId = store.userId || newTask.user_id;
  store.lastMutationOrConfirmAt = Date.now();

  store.pendingInserts.set(newTask.id, newTask);

  const patchById = new Map<string, Partial<Task>>();
  additionalPatches.forEach(({ id, updates }) => {
    if (Object.keys(updates).length === 0) return;
    recordPatch(store, id, updates);
    patchById.set(id, { ...(patchById.get(id) || {}), ...updates });
  });

  const updated = store.tasks.map((t) => {
    const p = patchById.get(t.id);
    return p ? { ...t, ...p } : t;
  });
  store.tasks = [...updated, newTask];

  persistPending(store, true);
  persistCache(store, false);
  emit(store);
  scheduleDrain(store, 0);
}

export function queuePatchTasks(
  type: TaskType,
  entries: TaskPatchEntry[],
  immediatePersist = false
) {
  attachBrowserLifecycleListeners();
  const store = stores[type];
  const filtered = entries.filter(
    (e) =>
      Object.keys(e.updates).length > 0 &&
      !store.pendingDeletes.has(e.id)
  );
  if (filtered.length === 0) return;

  store.lastMutationOrConfirmAt = Date.now();

  const patchById = new Map<string, Partial<Task>>();
  filtered.forEach(({ id, updates }) => {
    recordPatch(store, id, updates);
    patchById.set(id, { ...(patchById.get(id) || {}), ...updates });
  });

  let changed = false;
  const nextTasks = store.tasks.map((t) => {
    const p = patchById.get(t.id);
    if (!p) return t;
    changed = true;
    return { ...t, ...p };
  });

  if (changed) {
    store.tasks = nextTasks;
  }

  persistPending(store, immediatePersist);
  persistCache(store, false);
  emit(store);
  scheduleDrain(store, 0);
}

export function queueDeleteTasks(
  type: TaskType,
  deleteIds: string[],
  extraPatches: TaskPatchEntry[] = []
) {
  attachBrowserLifecycleListeners();
  const store = stores[type];
  store.lastMutationOrConfirmAt = Date.now();

  const deleteIdSet = new Set(deleteIds);
  const immediateDropIds: string[] = [];

  deleteIds.forEach((id) => {
    if (store.pendingInserts.has(id) && !store.inFlightInsertIds.has(id)) {
      immediateDropIds.push(id);
    } else {
      store.pendingDeletes.add(id);
      store.pendingPatches.delete(id);
    }
  });

  if (immediateDropIds.length > 0) {
    cleanupDeletedMetadata(store, immediateDropIds);
  }

  const patchById = new Map<string, Partial<Task>>();
  extraPatches.forEach(({ id, updates }) => {
    if (deleteIdSet.has(id) || store.pendingDeletes.has(id) || Object.keys(updates).length === 0) {
      return;
    }
    recordPatch(store, id, updates);
    patchById.set(id, { ...(patchById.get(id) || {}), ...updates });
  });

  store.tasks = store.tasks
    .filter((t) => !deleteIdSet.has(t.id))
    .map((t) => {
      const p = patchById.get(t.id);
      return p ? { ...t, ...p } : t;
    });

  persistPending(store, true);
  persistCache(store, true);
  emit(store);
  scheduleDrain(store, 0);
}

function applyBulkClear(type: TaskType, kind: BulkOpKind) {
  hydrateTaskStore(type);
  const store = stores[type];
  store.lastMutationOrConfirmAt = Date.now();

  const isMatch = (t: Task) =>
    kind === "empty_trash"
      ? t.deleted_at !== null
      : type === "normal" && t.is_completed && t.deleted_at === null;

  const matchingIds: string[] = [];
  const immediateDropIds: string[] = [];

  store.tasks.forEach((t) => {
    if (!isMatch(t)) return;
    matchingIds.push(t.id);

    const pendingPatch = store.pendingPatches.get(t.id);
    if (store.pendingInserts.has(t.id) && !store.inFlightInsertIds.has(t.id)) {
      immediateDropIds.push(t.id);
    } else if (store.pendingInserts.has(t.id) && store.inFlightInsertIds.has(t.id)) {
      store.pendingDeletes.add(t.id);
      store.pendingPatches.delete(t.id);
    } else if (
      (kind === "empty_trash" && pendingPatch && hasOwn(pendingPatch, "deleted_at") && pendingPatch.deleted_at !== null) ||
      (kind === "clear_history" && pendingPatch && hasOwn(pendingPatch, "is_completed") && pendingPatch.is_completed === true)
    ) {
      // Server may not have the trashed/completed flag yet, so delete this id explicitly too
      store.pendingDeletes.add(t.id);
      store.pendingPatches.delete(t.id);
    } else {
      store.pendingPatches.delete(t.id);
      pruneFieldVersionsForId(store, t.id);
    }
  });

  if (immediateDropIds.length > 0) {
    cleanupDeletedMetadata(store, immediateDropIds);
  }

  // Keep tasks that were restored locally right before this clear out of the bulk SQL delete
  const keepIds: string[] = [];
  store.pendingPatches.forEach((patch, id) => {
    if (kind === "clear_history" && hasOwn(patch, "is_completed") && patch.is_completed === false) {
      keepIds.push(id);
    }
  });

  store.pendingBulkOps.set(kind, {
    createdAtIso: new Date().toISOString(),
    keepIds,
  });

  if (matchingIds.length > 0) {
    const removeSet = new Set(matchingIds);
    store.tasks = store.tasks.filter((t) => !removeSet.has(t.id));
  }

  persistPending(store, true);
  persistCache(store, true);
  emit(store);
  scheduleDrain(store, 0);
}

export function emptyAllTaskTrash() {
  applyBulkClear("routine", "empty_trash");
  applyBulkClear("normal", "empty_trash");
}

export function clearNormalTaskHistory() {
  applyBulkClear("normal", "clear_history");
}

export function clearTaskStorageCaches() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(USER_ID_CACHE_KEY);
    localStorage.removeItem(getCacheKey("routine"));
    localStorage.removeItem(getCacheKey("normal"));
    localStorage.removeItem(getPendingKey("routine"));
    localStorage.removeItem(getPendingKey("normal"));
  } catch {}
}

export function resetAllTaskSyncStores() {
  cachedUserId = null;
  (["routine", "normal"] as TaskType[]).forEach((type) => {
    const store = stores[type];
    if (store.retryTimer) clearTimeout(store.retryTimer);
    if (store.trailingFetchTimer) clearTimeout(store.trailingFetchTimer);
    if (store.persistPendingTimer) clearTimeout(store.persistPendingTimer);
    if (store.persistCacheTimer) clearTimeout(store.persistCacheTimer);
    clearSlowSyncTimer(store);

    const listeners = store.listeners;
    const fresh = createEmptyStore(type);
    fresh.listeners = listeners;
    stores[type] = fresh;
    emit(stores[type]);
  });
}

function flushAllStoresOnForeground() {
  (["routine", "normal"] as TaskType[]).forEach((type) => {
    const store = stores[type];
    if (store.listeners.size === 0 && !hasPendingWork(store)) return;
    flushTaskStore(type);
  });
}

function persistAllOnHide() {
  (["routine", "normal"] as TaskType[]).forEach((type) => {
    const store = stores[type];
    if (hasPendingWork(store)) persistPending(store, true);
    if (store.hasLoadedCache || store.hasLoadedServer) persistCache(store, true);
  });
}

function attachBrowserLifecycleListeners() {
  if (lifecycleAttached || typeof window === "undefined") return;
  lifecycleAttached = true;

  window.addEventListener("online", () => {
    flushAllStoresOnForeground();
  });

  window.addEventListener("focus", () => {
    if (document.visibilityState === "visible") {
      flushAllStoresOnForeground();
    }
  });

  window.addEventListener("pageshow", () => {
    if (document.visibilityState === "visible") {
      flushAllStoresOnForeground();
    }
  });

  window.addEventListener("pagehide", () => {
    persistAllOnHide();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      persistAllOnHide();
    } else if (document.visibilityState === "visible") {
      flushAllStoresOnForeground();
    }
  });

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      clearTaskStorageCaches();
      resetAllTaskSyncStores();
      return;
    }

    if (session?.user?.id) {
      writeCachedUserId(session.user.id);
      (["routine", "normal"] as TaskType[]).forEach((type) => {
        hydratePendingForUser(stores[type], session.user.id);
      });
    }

    if (event === "TOKEN_REFRESHED" || event === "SIGNED_IN") {
      (["routine", "normal"] as TaskType[]).forEach((type) => {
        const store = stores[type];
        if (hasPendingWork(store)) {
          scheduleDrain(store, 0);
        }
      });
    }
  });
}