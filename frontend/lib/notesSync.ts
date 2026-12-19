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

interface CachedAuth {
  userId: string;
  accessToken: string;
  expiresAtMs: number;
}

const OFFLINE_QUEUE_KEY = "chronoa_offline_queue";

let offlineSyncPromise: Promise<{ syncedAny: boolean; hadFailures: boolean }> | null = null;
let syncRequestedWhileRunning = false;
let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
let authListenerInitialized = false;
let cachedAuth: CachedAuth | null = null;

const recentlySyncedAt = new Map<string, number>();
const keepaliveDispatchedNonces = new Set<string>();

export const createSyncNonce = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const updateCachedAuth = (session: {
  user?: { id: string } | null;
  access_token?: string | null;
  expires_at?: number | null;
} | null) => {
  if (!session?.user || !session.access_token) return;
  cachedAuth = {
    userId: session.user.id,
    accessToken: session.access_token,
    expiresAtMs: session.expires_at
      ? session.expires_at * 1000
      : Date.now() + 30 * 60 * 1000,
  };
};

const ensureAuthCache = () => {
  if (typeof window === "undefined" || authListenerInitialized) return;
  authListenerInitialized = true;

  supabase.auth.getSession().then(({ data: { session } }) => {
    updateCachedAuth(session);
  });

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || !session?.user || !session.access_token) {
      cachedAuth = null;
      return;
    }
    updateCachedAuth(session);
    supabase.realtime.setAuth(session.access_token);
  });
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

export const hasPendingOfflineNotes = (): boolean => {
  return readOfflineQueue().length > 0;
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

const refreshAndSyncRealtimeAuth = async () => {
  const { data, error } = await supabase.auth.refreshSession();
  if (!error && data.session?.access_token) {
    updateCachedAuth(data.session);
    supabase.realtime.setAuth(data.session.access_token);
    return data.session.user || null;
  }
  return null;
};

const resolveAuthenticatedUser = async () => {
  ensureAuthCache();

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (session?.user && session.access_token) {
    updateCachedAuth(session);
    const expiresAtMs = session.expires_at ? session.expires_at * 1000 : cachedAuth?.expiresAtMs || 0;

    // Proactively refresh before sending writes if the token is expired or close to expiry
    if (expiresAtMs > 0 && Date.now() > expiresAtMs - 60000) {
      const refreshedUser = await refreshAndSyncRealtimeAuth();
      if (refreshedUser) return refreshedUser;
    }

    return session.user;
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user || null;
};

const isAuthError = (err: any): boolean => {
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

const syncSingleQueueItem = async (
  item: OfflineQueueItem,
  userId: string
): Promise<{ ok: boolean; error?: any }> => {
  // If a prior unload fired a keepalive request, avoid overwriting newer server edits
  if (item.mayHaveSentKeepalive) {
    if (item.type === "notes") {
      const { data: serverRow, error: checkErr } = await supabase
        .from("notes")
        .select("id, updated_at, title, content")
        .eq("id", item.id)
        .eq("user_id", userId)
        .maybeSingle();

      if (!checkErr && serverRow) {
        const sameContent = (serverRow.content ?? "") === (item.content ?? "");
        const sameTitle = item.title === undefined || serverRow.title === item.title;
        const serverUpdatedMs = serverRow.updated_at
          ? new Date(serverRow.updated_at).getTime()
          : 0;
        const itemUpdatedMs = new Date(item.updated_at).getTime();

        if ((sameContent && sameTitle) || serverUpdatedMs > itemUpdatedMs) {
          return { ok: true };
        }
      }
    } else {
      const { data: serverRow, error: checkErr } = await supabase
        .from("journal_entries")
        .select("entry_date, updated_at, content, deleted_at")
        .eq("entry_date", item.id)
        .eq("user_id", userId)
        .maybeSingle();

      if (!checkErr && serverRow && !serverRow.deleted_at) {
        const sameContent = (serverRow.content ?? "") === (item.content ?? "");
        const serverUpdatedMs = serverRow.updated_at
          ? new Date(serverRow.updated_at).getTime()
          : 0;
        const itemUpdatedMs = new Date(item.updated_at).getTime();

        if (sameContent || serverUpdatedMs > itemUpdatedMs) {
          return { ok: true };
        }
      }
    }
  }

  if (item.type === "notes") {
    if (item.isNew) {
      const { error } = await supabase.from("notes").upsert(
        {
          id: item.id,
          user_id: userId,
          title: item.title ?? "New Note",
          content: item.content ?? "<p></p>",
          folder_id: item.folder_id ?? null,
          updated_at: item.updated_at,
        },
        { onConflict: "id" }
      );
      return error ? { ok: false, error } : { ok: true };
    }

    const payload: Record<string, any> = {
      content: item.content,
      updated_at: item.updated_at,
    };
    if (item.title !== undefined) payload.title = item.title;
    if (item.folder_id !== undefined) payload.folder_id = item.folder_id;

    const { data, error } = await supabase
      .from("notes")
      .update(payload)
      .eq("id", item.id)
      .eq("user_id", userId)
      .select("id");

    if (error) {
      return { ok: false, error };
    }

    if (data && data.length === 0) {
      const { error: upsertErr } = await supabase.from("notes").upsert(
        {
          id: item.id,
          user_id: userId,
          title: item.title ?? "New Note",
          content: item.content ?? "<p></p>",
          folder_id: item.folder_id ?? null,
          updated_at: item.updated_at,
        },
        { onConflict: "id" }
      );
      return upsertErr ? { ok: false, error: upsertErr } : { ok: true };
    }

    return { ok: true };
  }

  const { data, error } = await supabase
    .from("journal_entries")
    .update({
      content: item.content,
      updated_at: item.updated_at,
      deleted_at: null,
    })
    .eq("entry_date", item.id)
    .eq("user_id", userId)
    .select("entry_date");

  if (error) {
    return { ok: false, error };
  }

  if (data && data.length === 0) {
    const { error: insertError } = await supabase.from("journal_entries").insert({
      user_id: userId,
      entry_date: item.id,
      content: item.content,
      updated_at: item.updated_at,
    });
    return insertError ? { ok: false, error: insertError } : { ok: true };
  }

  return { ok: true };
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
        return { syncedAny: false, hadFailures: false };
      }

      const user = await resolveAuthenticatedUser();
      if (!user) {
        hadFailures = true;
        shouldRetryBackoff = true;
        return { syncedAny: false, hadFailures: true };
      }

      const syncedTokens = new Map<string, string>();
      let triedTokenRefresh = false;

      for (const item of queue) {
        const itemToken = item.syncNonce || item.updated_at;

        try {
          let result = await syncSingleQueueItem(item, user.id);

          if (!result.ok && isAuthError(result.error) && !triedTokenRefresh) {
            triedTokenRefresh = true;
            await refreshAndSyncRealtimeAuth();
            result = await syncSingleQueueItem(item, user.id);
          }

          if (result.ok) {
            syncedTokens.set(`${item.type}:${item.id}`, itemToken);
            recentlySyncedAt.set(`${item.type}:${item.id}`, Date.now());
            syncedAny = true;
          } else {
            hadFailures = true;
          }
        } catch {
          hadFailures = true;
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

      return { syncedAny, hadFailures };
    } finally {
      offlineSyncPromise = null;
      syncRequestedWhileRunning = false;

      if (shouldRetryImmediately && navigator.onLine) {
        setTimeout(() => {
          syncOfflineNotesQueue();
        }, 150);
      } else if (shouldRetryBackoff && navigator.onLine) {
        retryTimeoutId = setTimeout(() => {
          retryTimeoutId = null;
          syncOfflineNotesQueue();
        }, 2500);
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

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey || !cachedAuth) return;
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
    const headers: Record<string, string> = {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    };

    if (item.type === "notes") {
      if (item.isNew) {
        url = `${supabaseUrl}/rest/v1/notes?on_conflict=id`;
        method = "POST";
        headers.Prefer = "resolution=merge-duplicates,return=minimal";
        bodyObj = {
          id: item.id,
          user_id: auth.userId,
          title: item.title ?? "New Note",
          content: item.content ?? "<p></p>",
          folder_id: item.folder_id ?? null,
          updated_at: item.updated_at,
        };
      } else {
        url = `${supabaseUrl}/rest/v1/notes?id=eq.${encodeURIComponent(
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
      url = `${supabaseUrl}/rest/v1/journal_entries?on_conflict=user_id,entry_date`;
      method = "POST";
      headers.Prefer = "resolution=merge-duplicates,return=minimal";
      bodyObj = {
        user_id: auth.userId,
        entry_date: item.id,
        content: item.content,
        updated_at: item.updated_at,
        deleted_at: null,
      };
    }

    const body = JSON.stringify(bodyObj);
    // Browser fetch keepalive enforces a 64KB total payload limit across pending requests
    if (body.length > 48000) {
      return item;
    }

    keepaliveDispatchedNonces.add(`${item.type}:${item.id}:${token}`);
    updatedQueueFlags = true;

    fetch(url, {
      method,
      headers,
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