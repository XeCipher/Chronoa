// frontend/lib/notesSync.ts
import { supabase } from "@/lib/supabase";

export interface OfflineQueueItem {
  type: "notes" | "journal";
  id: string;
  content: string;
  title?: string;
  folder_id?: string | null;
  updated_at: string;
  isNew?: boolean;
  syncNonce?: string;
  mayHaveSentKeepalive?: boolean;
}

export interface OfflineQueueStatus {
  pendingCount: number;
  online: boolean;
  hadFailures: boolean;
}

interface AuthSessionLike {
  user?: { id: string } | null;
  access_token?: string | null;
  expires_at?: number | null;
}

export interface CachedAuth {
  userId: string;
  accessToken: string;
  expiresAtMs: number;
}

interface SyncErrorInfo {
  status?: number;
  code?: string;
  message: string;
}

const OFFLINE_QUEUE_KEY = "chronoa_offline_queue";
const AUTH_TIMEOUT_MS = 8000;
const REQUEST_TIMEOUT_MS = 10000;
const TOKEN_REFRESH_BUFFER_MS = 60000;
const MAX_RETRY_BACKOFF_MS = 15000;

let offlineSyncPromise: Promise<{ syncedAny: boolean; hadFailures: boolean }> | null = null;
let syncRequestedWhileRunning = false;
let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;
let authListenerInitialized = false;
let authInitScheduled = false;
let cachedAuth: CachedAuth | null = null;

const recentlySyncedAt = new Map<string, number>();
const keepaliveDispatchedNonces = new Set<string>();
const statusListeners = new Set<(status: OfflineQueueStatus) => void>();

export const createSyncNonce = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const getSupabaseRestConfig = (): { url: string; anonKey: string } | null => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return { url, anonKey };
};

const deferredSetRealtimeAuth = (accessToken: string) => {
  if (typeof window === "undefined" || !accessToken) return;
  setTimeout(() => {
    try {
      supabase.realtime.setAuth(accessToken);
    } catch {
      // Ignore transient realtime client state errors
    }
  }, 0);
};

export const seedCachedAuth = (session: AuthSessionLike | null | undefined) => {
  if (!session?.user?.id || !session.access_token) return;
  cachedAuth = {
    userId: session.user.id,
    accessToken: session.access_token,
    expiresAtMs: session.expires_at
      ? session.expires_at * 1000
      : Date.now() + 30 * 60 * 1000,
  };
};

export const clearCachedAuth = () => {
  cachedAuth = null;
};

export const getCachedAuth = (): CachedAuth | null => cachedAuth;

const ensureAuthCache = () => {
  if (typeof window === "undefined" || authListenerInitialized || authInitScheduled) return;
  authInitScheduled = true;

  // Defer listener registration so boot-time calls don't race Supabase auth initialization
  setTimeout(() => {
    authInitScheduled = false;
    if (authListenerInitialized) return;
    authListenerInitialized = true;

    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session?.user?.id || !session.access_token) {
        clearCachedAuth();
        return;
      }
      seedCachedAuth(session);
      deferredSetRealtimeAuth(session.access_token);
    });
  }, 0);
};

const withTimeout = <T,>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);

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
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const buildRestHeaders = (
  anonKey: string,
  accessToken: string,
  prefer?: string
): Record<string, string> => ({
  apikey: anonKey,
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/json",
  ...(prefer ? { Prefer: prefer } : {}),
});

const parseRestError = async (res: Response): Promise<SyncErrorInfo> => {
  let message = res.statusText || `HTTP ${res.status}`;
  let code: string | undefined;

  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text);
        message =
          parsed?.message ||
          parsed?.error_description ||
          parsed?.error ||
          message;
        code = parsed?.code;
      } catch {
        message = text;
      }
    }
  } catch {
    // Keep HTTP status fallback
  }

  return { status: res.status, code, message };
};

const isAuthError = (err: SyncErrorInfo | any): boolean => {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  return (
    err.status === 401 ||
    err.code === "PGRST301" ||
    msg.includes("jwt") ||
    msg.includes("expired") ||
    msg.includes("unauthorized")
  );
};

export const readOfflineQueue = (): OfflineQueueItem[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeOfflineQueue = (queue: OfflineQueueItem[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.error("Failed to write offline queue", e);
  }
};

const emitQueueStatus = (hadFailures: boolean) => {
  if (typeof window === "undefined") return;
  const status: OfflineQueueStatus = {
    pendingCount: readOfflineQueue().length,
    online: navigator.onLine,
    hadFailures,
  };
  statusListeners.forEach((listener) => {
    try {
      listener(status);
    } catch {
      // Keep other subscribers unaffected
    }
  });
};

export const subscribeOfflineQueueStatus = (
  listener: (status: OfflineQueueStatus) => void
): (() => void) => {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
};

export const hasPendingOfflineNotes = (): boolean => {
  return readOfflineQueue().length > 0;
};

export const hasPendingOfflineNote = (
  type: "notes" | "journal",
  id: string
): boolean => {
  return readOfflineQueue().some((q) => q.type === type && q.id === id);
};

export const getRecentlySyncedAt = (type: "notes" | "journal", id: string): number => {
  return recentlySyncedAt.get(`${type}:${id}`) || 0;
};

export const enqueueOfflineNoteChange = (
  entry: Omit<OfflineQueueItem, "syncNonce" | "mayHaveSentKeepalive">
) => {
  const queue = readOfflineQueue();
  const idx = queue.findIndex((q) => q.id === entry.id && q.type === entry.type);
  const syncNonce = createSyncNonce();

  if (idx >= 0) {
    const existing = queue[idx];
    queue[idx] = {
      ...existing,
      ...entry,
      isNew: existing.isNew || entry.isNew,
      title: entry.title !== undefined ? entry.title : existing.title,
      folder_id: entry.folder_id !== undefined ? entry.folder_id : existing.folder_id,
      syncNonce,
      mayHaveSentKeepalive: false,
    };
  } else {
    queue.push({
      ...entry,
      syncNonce,
      mayHaveSentKeepalive: false,
    });
  }

  writeOfflineQueue(queue);
};

export const removeFromOfflineQueue = (type: "notes" | "journal", id: string) => {
  const queue = readOfflineQueue();
  const filtered = queue.filter((q) => !(q.type === type && q.id === id));
  if (filtered.length !== queue.length) {
    writeOfflineQueue(filtered);
  }
};

export const removeNotesFromOfflineQueue = (ids: string[]) => {
  if (ids.length === 0) return;
  const idSet = new Set(ids);
  const queue = readOfflineQueue();
  const filtered = queue.filter((q) => !(q.type === "notes" && idSet.has(q.id)));
  if (filtered.length !== queue.length) {
    writeOfflineQueue(filtered);
  }
};

const refreshAndSyncRealtimeAuth = async (): Promise<CachedAuth | null> => {
  try {
    const { data, error } = await withTimeout(
      supabase.auth.refreshSession(),
      AUTH_TIMEOUT_MS,
      "refreshSession"
    );
    if (!error && data.session?.user?.id && data.session.access_token) {
      seedCachedAuth(data.session);
      deferredSetRealtimeAuth(data.session.access_token);
      return cachedAuth;
    }
  } catch (err) {
    console.warn("Notes auth refresh failed:", err);
  }

  // Supabase auto-refresh may have updated cachedAuth while our call timed out
  if (cachedAuth && Date.now() < cachedAuth.expiresAtMs - 5000) {
    return cachedAuth;
  }

  return null;
};

const resolveAuth = async (forceRefresh = false): Promise<CachedAuth | null> => {
  ensureAuthCache();

  if (
    !forceRefresh &&
    cachedAuth &&
    Date.now() < cachedAuth.expiresAtMs - TOKEN_REFRESH_BUFFER_MS
  ) {
    return cachedAuth;
  }

  if (forceRefresh) {
    return await refreshAndSyncRealtimeAuth();
  }

  let sessionCheckFailed = false;
  try {
    const {
      data: { session },
    } = await withTimeout(supabase.auth.getSession(), AUTH_TIMEOUT_MS, "getSession");

    if (session?.user?.id && session.access_token) {
      seedCachedAuth(session);
      if (cachedAuth && Date.now() < cachedAuth.expiresAtMs - TOKEN_REFRESH_BUFFER_MS) {
        return cachedAuth;
      }
      return await refreshAndSyncRealtimeAuth();
    }

    // Explicitly signed out when getSession succeeds with no session
    clearCachedAuth();
    return null;
  } catch (err) {
    sessionCheckFailed = true;
    console.warn("Notes session lookup stalled:", err);
  }

  if (sessionCheckFailed && cachedAuth && Date.now() < cachedAuth.expiresAtMs - 5000) {
    return cachedAuth;
  }

  return await refreshAndSyncRealtimeAuth();
};

const syncSingleQueueItem = async (
  item: OfflineQueueItem,
  auth: CachedAuth
): Promise<{ ok: boolean; error?: SyncErrorInfo | any }> => {
  const rest = getSupabaseRestConfig();
  if (!rest) {
    return { ok: false, error: { message: "Missing Supabase configuration" } };
  }

  // If a prior unload fired a keepalive request, avoid overwriting newer server edits
  if (item.mayHaveSentKeepalive) {
    const checkUrl =
      item.type === "notes"
        ? `${rest.url}/rest/v1/notes?id=eq.${encodeURIComponent(
            item.id
          )}&user_id=eq.${encodeURIComponent(auth.userId)}&select=id,updated_at,title,content`
        : `${rest.url}/rest/v1/journal_entries?entry_date=eq.${encodeURIComponent(
            item.id
          )}&user_id=eq.${encodeURIComponent(
            auth.userId
          )}&select=entry_date,updated_at,content,deleted_at`;

    const checkRes = await fetchWithTimeout(checkUrl, {
      method: "GET",
      headers: buildRestHeaders(rest.anonKey, auth.accessToken),
    });

    if (checkRes.status === 401) {
      return { ok: false, error: await parseRestError(checkRes) };
    }

    if (checkRes.ok) {
      const rows = await checkRes.json();
      const serverRow = Array.isArray(rows) ? rows[0] : null;

      if (serverRow && (item.type === "notes" || !serverRow.deleted_at)) {
        const sameContent = (serverRow.content ?? "") === (item.content ?? "");
        const sameTitle =
          item.type !== "notes" ||
          item.title === undefined ||
          serverRow.title === item.title;
        const serverUpdatedMs = serverRow.updated_at
          ? new Date(serverRow.updated_at).getTime()
          : 0;
        const itemUpdatedMs = new Date(item.updated_at).getTime();

        if ((sameContent && sameTitle) || serverUpdatedMs > itemUpdatedMs) {
          return { ok: true };
        }
      }
    }
  }

  if (item.type === "notes") {
    const upsertNote = async () => {
      const res = await fetchWithTimeout(`${rest.url}/rest/v1/notes?on_conflict=id`, {
        method: "POST",
        headers: buildRestHeaders(
          rest.anonKey,
          auth.accessToken,
          "resolution=merge-duplicates,return=minimal"
        ),
        body: JSON.stringify({
          id: item.id,
          user_id: auth.userId,
          title: item.title ?? "New Note",
          content: item.content ?? "<p></p>",
          folder_id: item.folder_id ?? null,
          updated_at: item.updated_at,
        }),
      });
      return res.ok ? { ok: true } : { ok: false, error: await parseRestError(res) };
    };

    if (item.isNew) {
      return await upsertNote();
    }

    const payload: Record<string, any> = {
      content: item.content,
      updated_at: item.updated_at,
    };
    if (item.title !== undefined) payload.title = item.title;
    if (item.folder_id !== undefined) payload.folder_id = item.folder_id;

    const patchRes = await fetchWithTimeout(
      `${rest.url}/rest/v1/notes?id=eq.${encodeURIComponent(
        item.id
      )}&user_id=eq.${encodeURIComponent(auth.userId)}&select=id`,
      {
        method: "PATCH",
        headers: buildRestHeaders(
          rest.anonKey,
          auth.accessToken,
          "return=representation"
        ),
        body: JSON.stringify(payload),
      }
    );

    if (!patchRes.ok) {
      return { ok: false, error: await parseRestError(patchRes) };
    }

    const rows = await patchRes.json();
    if (Array.isArray(rows) && rows.length === 0) {
      return await upsertNote();
    }

    return { ok: true };
  }

  // Atomic upsert avoids duplicate-key races when creating/updating a daily journal entry
  const journalRes = await fetchWithTimeout(
    `${rest.url}/rest/v1/journal_entries?on_conflict=user_id,entry_date`,
    {
      method: "POST",
      headers: buildRestHeaders(
        rest.anonKey,
        auth.accessToken,
        "resolution=merge-duplicates,return=minimal"
      ),
      body: JSON.stringify({
        user_id: auth.userId,
        entry_date: item.id,
        content: item.content,
        updated_at: item.updated_at,
        deleted_at: null,
      }),
    }
  );

  return journalRes.ok
    ? { ok: true }
    : { ok: false, error: await parseRestError(journalRes) };
};

export const syncOfflineNotesQueue = async (): Promise<{
  syncedAny: boolean;
  hadFailures: boolean;
}> => {
  if (typeof window === "undefined") {
    return { syncedAny: false, hadFailures: false };
  }

  ensureAuthCache();

  if (!navigator.onLine) {
    emitQueueStatus(false);
    return { syncedAny: false, hadFailures: false };
  }

  if (offlineSyncPromise) {
    syncRequestedWhileRunning = true;
    return offlineSyncPromise;
  }

  if (retryTimeoutId) {
    clearTimeout(retryTimeoutId);
    retryTimeoutId = null;
  }

  let shouldRetryImmediately = false;
  let shouldRetryBackoff = false;
  let syncedAny = false;
  let hadFailures = false;

  offlineSyncPromise = (async () => {
    try {
      const queue = readOfflineQueue();
      if (queue.length === 0) {
        consecutiveFailures = 0;
        return { syncedAny: false, hadFailures: false };
      }

      let activeAuth = await resolveAuth(false);
      if (!activeAuth) {
        hadFailures = true;
        shouldRetryBackoff = true;
        return { syncedAny: false, hadFailures: true };
      }

      const syncedTokens = new Map<string, string>();
      let triedTokenRefresh = false;

      for (const item of queue) {
        const itemToken = item.syncNonce || item.updated_at;

        try {
          let result = await syncSingleQueueItem(item, activeAuth);

          if (!result.ok && isAuthError(result.error) && !triedTokenRefresh) {
            triedTokenRefresh = true;
            const refreshed = await resolveAuth(true);
            if (refreshed) {
              activeAuth = refreshed;
              result = await syncSingleQueueItem(item, activeAuth);
            }
          }

          if (result.ok) {
            syncedTokens.set(`${item.type}:${item.id}`, itemToken);
            recentlySyncedAt.set(`${item.type}:${item.id}`, Date.now());
            syncedAny = true;
          } else {
            hadFailures = true;
            console.warn(
              `Failed to sync ${item.type} (${item.id}):`,
              result.error?.message || result.error
            );
          }
        } catch (err) {
          hadFailures = true;
          console.warn(`Error syncing ${item.type} (${item.id}):`, err);
        }
      }

      const latestQueue = readOfflineQueue();
      const remaining = latestQueue.filter((q) => {
        const syncedToken = syncedTokens.get(`${q.type}:${q.id}`);
        const token = q.syncNonce || q.updated_at;
        return !syncedToken || token !== syncedToken;
      });
      writeOfflineQueue(remaining);

      if (remaining.length > 0) {
        if (
          syncRequestedWhileRunning ||
          (syncedTokens.size > 0 &&
            remaining.some((q) => syncedTokens.has(`${q.type}:${q.id}`)))
        ) {
          shouldRetryImmediately = true;
        } else if (hadFailures) {
          shouldRetryBackoff = true;
        }
      }

      consecutiveFailures = hadFailures ? consecutiveFailures + 1 : 0;
      emitQueueStatus(hadFailures);

      return { syncedAny, hadFailures };
    } finally {
      offlineSyncPromise = null;
      syncRequestedWhileRunning = false;

      if (shouldRetryImmediately && navigator.onLine) {
        setTimeout(() => {
          syncOfflineNotesQueue();
        }, 150);
      } else if (shouldRetryBackoff && navigator.onLine) {
        const delay = Math.min(
          MAX_RETRY_BACKOFF_MS,
          2500 * Math.pow(1.5, Math.max(0, consecutiveFailures - 1))
        );
        retryTimeoutId = setTimeout(() => {
          retryTimeoutId = null;
          syncOfflineNotesQueue();
        }, delay);
      }
    }
  })();

  return offlineSyncPromise;
};

/**
 * Synchronous best-effort keepalive dispatch for pagehide/beforeunload so quick edits
 * made right before closing a laptop tab still reach Supabase.
 */
export const flushOfflineNotesKeepalive = () => {
  if (typeof window === "undefined" || !navigator.onLine) return;

  const queue = readOfflineQueue();
  if (queue.length === 0) return;

  const rest = getSupabaseRestConfig();
  if (!rest || !cachedAuth) return;
  if (Date.now() > cachedAuth.expiresAtMs - 5000) return;

  const auth = cachedAuth;
  let updatedQueueFlags = false;

  const nextQueue = queue.map((item) => {
    const token = item.syncNonce || item.updated_at;
    if (keepaliveDispatchedNonces.has(`${item.type}:${item.id}:${token}`)) {
      return item;
    }

    let url = "";
    let method: "POST" | "PATCH" = "PATCH";
    let bodyObj: Record<string, any>;
    let prefer = "return=minimal";

    if (item.type === "notes") {
      if (item.isNew) {
        url = `${rest.url}/rest/v1/notes?on_conflict=id`;
        method = "POST";
        prefer = "resolution=merge-duplicates,return=minimal";
        bodyObj = {
          id: item.id,
          user_id: auth.userId,
          title: item.title ?? "New Note",
          content: item.content ?? "<p></p>",
          folder_id: item.folder_id ?? null,
          updated_at: item.updated_at,
        };
      } else {
        url = `${rest.url}/rest/v1/notes?id=eq.${encodeURIComponent(
          item.id
        )}&user_id=eq.${encodeURIComponent(auth.userId)}`;
        method = "PATCH";
        bodyObj = {
          content: item.content,
          updated_at: item.updated_at,
        };
        if (item.title !== undefined) bodyObj.title = item.title;
        if (item.folder_id !== undefined) bodyObj.folder_id = item.folder_id;
      }
    } else {
      url = `${rest.url}/rest/v1/journal_entries?on_conflict=user_id,entry_date`;
      method = "POST";
      prefer = "resolution=merge-duplicates,return=minimal";
      bodyObj = {
        user_id: auth.userId,
        entry_date: item.id,
        content: item.content,
        updated_at: item.updated_at,
        deleted_at: null,
      };
    }

    const body = JSON.stringify(bodyObj);
    // Browser fetch keepalive enforces a 64KB UTF-8 byte limit across pending requests
    const byteSize =
      typeof Blob !== "undefined" ? new Blob([body]).size : body.length;
    if (byteSize > 48000) {
      return item;
    }

    keepaliveDispatchedNonces.add(`${item.type}:${item.id}:${token}`);
    updatedQueueFlags = true;

    fetch(url, {
      method,
      headers: buildRestHeaders(rest.anonKey, auth.accessToken, prefer),
      body,
      keepalive: true,
    })
      .then((res) => {
        if (res.ok) {
          recentlySyncedAt.set(`${item.type}:${item.id}`, Date.now());
          const latest = readOfflineQueue();
          const cleaned = latest.filter(
            (q) =>
              !(
                q.type === item.type &&
                q.id === item.id &&
                (q.syncNonce || q.updated_at) === token
              )
          );
          if (cleaned.length !== latest.length) {
            writeOfflineQueue(cleaned);
            emitQueueStatus(false);
          }
        }
      })
      .catch(() => {});

    return { ...item, mayHaveSentKeepalive: true };
  });

  if (updatedQueueFlags) {
    writeOfflineQueue(nextQueue);
  }
};