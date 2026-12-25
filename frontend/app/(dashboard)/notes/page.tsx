// frontend/app/(dashboard)/notes/page.tsx
"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import React from "react";
import { supabase } from "@/lib/supabase";
import DistractionFreeEditor from "@/components/notes/DistractionFreeEditor";
import {
  Search,
  Plus,
  Trash2,
  BookOpen,
  FileText,
  ChevronLeft,
  RotateCcw,
  Library,
  Sparkles,
  CalendarDays,
  X,
  ChevronRight,
  ArrowLeft,
  Folder,
  FolderPlus,
  Edit3,
  FolderInput,
} from "lucide-react";
import { useUiStore } from "@/store/uiStore";
import { usePathname } from "next/navigation";

type Tab = "notes" | "journal";

interface PendingNoteFields {
  title?: string;
  content?: string;
  folder_id?: string | null;
  updated_at: string;
}

interface PendingJournalFields {
  content: string;
  updated_at: string;
}

interface NoteWriteState {
  inFlight: boolean;
  needsInsert: boolean;
  deleted: boolean;
  failed: boolean;
  failedPayload: PendingNoteFields | null;
  pending: PendingNoteFields | null;
  waiters: Array<(ok: boolean) => void>;
  currentPromise: Promise<void> | null;
  lifecyclePromise: Promise<void> | null;
}

interface JournalWriteState {
  inFlight: boolean;
  deleted: boolean;
  failed: boolean;
  failedPayload: PendingJournalFields | null;
  pending: PendingJournalFields | null;
  waiters: Array<(ok: boolean) => void>;
  currentPromise: Promise<void> | null;
  lifecyclePromise: Promise<void> | null;
}

interface BroadcastEntry {
  timer: NodeJS.Timeout | null;
  lastSentAt: number;
  event: string;
  payload: Record<string, any>;
}

const TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: "notes", label: "Notes", icon: FileText },
  { id: "journal", label: "Journal", icon: BookOpen },
];

const createClientId = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const stripHtmlToPlain = (html: string) =>
  (html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();

const getLocalYYYYMMDD = (date: Date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const withSessionTimeout = <T,>(promise: PromiseLike<T>, ms = 5000): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Session lookup timed out")), ms);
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

const Snippet = React.memo(({ plain, query }: { plain: string; query: string }) => {
  if (!plain) return <span className="text-[#b0ad9a] dark:text-[#555] opacity-50 italic">No content.</span>;
  if (!query.trim()) return <span className="opacity-70">{plain.slice(0, 80)}</span>;
  const idx = plain.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return <span className="opacity-70">{plain.slice(0, 80)}</span>;
  const start = Math.max(0, idx - 20);
  const end = Math.min(plain.length, idx + query.length + 40);
  const snippet = plain.slice(start, end);
  const parts = snippet.split(new RegExp(`(${escapeRegExp(query)})`, "gi"));
  return (
    <span className="opacity-80">
      {start > 0 && "..."}
      {parts.map((p, i) =>
        p.toLowerCase() === query.toLowerCase() ? (
          <span key={i} className="bg-[#c2956e]/30 dark:bg-[#b0855f]/40 text-[#3d3b33] dark:text-white px-0.5 rounded font-medium">
            {p}
          </span>
        ) : (
          p
        )
      )}
      {end < plain.length && "..."}
    </span>
  );
});
Snippet.displayName = "Snippet";

export default function NotesPage() {
  const pathname = usePathname();
  const {
    notesTab,
    setNotesTab,
    setMobileNoteOpen,
    showConfirmDialog,
    isEditorFullscreen,
    setEditorFullscreen,
    notesFolderId,
    setNotesFolderId,
    notesSelectedId,
    setNotesSelectedId,
    journalSelectedId,
    setJournalSelectedId,
    notesListVisible,
    setNotesListVisible,
    journalListVisible,
    setJournalListVisible,
    notesTrashOpen,
    setNotesTrashOpen,
    notesLibraryScrollTop,
    setNotesLibraryScrollTop,
    resetNotesWorkspace,
  } = useUiStore();

  const [notes, setNotes] = useState<any[]>([]);
  const [journals, setJournals] = useState<any[]>([]);
  const [trash, setTrash] = useState<any[]>([]);
  const [folders, setFolders] = useState<any[]>([]);

  const notesRef = useRef<any[]>([]);
  const journalsRef = useRef<any[]>([]);
  const trashRef = useRef<any[]>([]);
  const userIdRef = useRef<string | null>(null);
  const notesTabRef = useRef(notesTab);
  const isTrashOpenRef = useRef(notesTrashOpen);

  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  useEffect(() => {
    journalsRef.current = journals;
  }, [journals]);
  useEffect(() => {
    trashRef.current = trash;
  }, [trash]);
  useEffect(() => {
    notesTabRef.current = notesTab;
  }, [notesTab]);
  useEffect(() => {
    isTrashOpenRef.current = notesTrashOpen;
  }, [notesTrashOpen]);

  const [searchQuery, setSearchQuery] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [noteToFocus, setNoteToFocus] = useState<string | null>(null);

  const [trashSelectedId, setTrashSelectedId] = useState<string | null>(null);
  const [trashListVisible, setTrashListVisible] = useState(true);

  const [isDesktopViewport, setIsDesktopViewport] = useState(true);
  const [isEditorHydrated, setIsEditorHydrated] = useState(false);
  const [isClosingMobile, setIsClosingMobile] = useState(false);
  const [mobileToolbarContainer, setMobileToolbarContainer] = useState<HTMLDivElement | null>(null);

  const selectedFolderId = notesFolderId;
  const setSelectedFolderId = setNotesFolderId;
  const isTrashOpen = notesTrashOpen;
  const setIsTrashOpen = setNotesTrashOpen;

  const selectedId = isTrashOpen
    ? trashSelectedId
    : notesTab === "notes"
    ? notesSelectedId
    : journalSelectedId;

  const setSelectedId = useCallback(
    (id: string | null) => {
      if (isTrashOpen) setTrashSelectedId(id);
      else if (notesTab === "notes") setNotesSelectedId(id);
      else setJournalSelectedId(id);
    },
    [isTrashOpen, notesTab, setNotesSelectedId, setJournalSelectedId]
  );

  const isListVisible = isTrashOpen
    ? trashListVisible
    : notesTab === "notes"
    ? notesListVisible
    : journalListVisible;

  const setIsListVisible = useCallback(
    (val: boolean) => {
      setMobileNoteOpen(!val);
      if (isTrashOpen) setTrashListVisible(val);
      else if (notesTab === "notes") setNotesListVisible(val);
      else setJournalListVisible(val);
    },
    [isTrashOpen, notesTab, setNotesListVisible, setJournalListVisible, setMobileNoteOpen]
  );

  const [loading, setLoading] = useState(true);
  const [hasFetchedServer, setHasFetchedServer] = useState(false);
  const [autoSelectPending, setAutoSelectPending] = useState(() => !selectedId && !isTrashOpen);
  const [isScrolled, setIsScrolled] = useState(false);

  const [showCalendar, setShowCalendar] = useState(false);
  const [calMonth, setCalMonth] = useState(new Date());

  const [isMoveModalOpen, setIsMoveModalOpen] = useState(false);
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string | null>(null);

  const desktopCalRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const lastFetchRef = useRef<number>(0);
  const fetchSeqRef = useRef<number>(0);
  const prevPathnameRef = useRef<string | null>(null);
  const libScrollTopRef = useRef<number>(notesLibraryScrollTop);
  const hasRestoredLibScrollRef = useRef(false);
  const isCreatingNoteRef = useRef(false);
  const editTitleRef = useRef(editTitle);
  const selectedIdRef = useRef(selectedId);
  const closeTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hydrateTimerRef = useRef<NodeJS.Timeout | null>(null);
  const titleTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const scrollContainerTouchRef = useRef<{ x: number; y: number; time: number } | null>(null);

  // In-memory per-item write serializers keep direct Supabase writes strictly ordered with zero delay
  const noteWriteStatesRef = useRef<Map<string, NoteWriteState>>(new Map());
  const journalWriteStatesRef = useRef<Map<string, JournalWriteState>>(new Map());
  const lastLocalWriteAtRef = useRef<Map<string, number>>(new Map());

  // Realtime Broadcast & Channel Refs
  const clientTabIdRef = useRef<string>(createClientId());
  const realtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const realtimeSubscribedRef = useRef(false);
  const realtimeUidRef = useRef<string | null>(null);
  const liveBroadcastStateRef = useRef<Map<string, { updated_at: string; receivedAt: number }>>(new Map());
  const liveBroadcastQueueRef = useRef<Map<string, BroadcastEntry>>(new Map());
  const fetchDataRef = useRef<(force?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    editTitleRef.current = editTitle;
  }, [editTitle]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    const syncViewport = () => setIsDesktopViewport(window.innerWidth >= 1024);
    syncViewport();
    window.addEventListener("resize", syncViewport);
    return () => window.removeEventListener("resize", syncViewport);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user?.id) {
        userIdRef.current = session.user.id;
      }
    });
  }, []);

  const clearTransitionTimers = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (hydrateTimerRef.current) {
      clearTimeout(hydrateTimerRef.current);
      hydrateTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearTransitionTimers();
  }, [clearTransitionTimers]);

  const getNoteWriteState = useCallback((id: string): NoteWriteState => {
    let st = noteWriteStatesRef.current.get(id);
    if (!st) {
      st = {
        inFlight: false,
        needsInsert: false,
        deleted: false,
        failed: false,
        failedPayload: null,
        pending: null,
        waiters: [],
        currentPromise: null,
        lifecyclePromise: null,
      };
      noteWriteStatesRef.current.set(id, st);
    }
    return st;
  }, []);

  const getJournalWriteState = useCallback((entryDate: string): JournalWriteState => {
    let st = journalWriteStatesRef.current.get(entryDate);
    if (!st) {
      st = {
        inFlight: false,
        deleted: false,
        failed: false,
        failedPayload: null,
        pending: null,
        waiters: [],
        currentPromise: null,
        lifecyclePromise: null,
      };
      journalWriteStatesRef.current.set(entryDate, st);
    }
    return st;
  }, []);

  const resolveUserId = useCallback(async (): Promise<string | null> => {
    if (userIdRef.current) return userIdRef.current;

    try {
      const {
        data: { session },
      } = await withSessionTimeout(supabase.auth.getSession());
      if (session?.user?.id) {
        userIdRef.current = session.user.id;
        return session.user.id;
      }
    } catch {
      // Fall through to getUser
    }

    try {
      const {
        data: { user },
      } = await withSessionTimeout(supabase.auth.getUser());
      if (user?.id) {
        userIdRef.current = user.id;
        return user.id;
      }
    } catch {
      // Unresolved right now
    }

    return null;
  }, []);

  const broadcastSync = useCallback((event: string, payload: Record<string, any>) => {
    const ch = realtimeChannelRef.current;
    if (!ch || !realtimeSubscribedRef.current) return;
    const chState = (ch as { state?: string }).state;
    if (chState && chState !== "joined") return;
    ch.send({
      type: "broadcast",
      event,
      payload: {
        ...payload,
        senderId: clientTabIdRef.current,
        sentAt: Date.now(),
      },
    }).catch(() => {});
  }, []);

  const scheduleItemBroadcast = useCallback(
    (key: string, event: string, payload: Record<string, any>, immediate = false) => {
      const existing = liveBroadcastQueueRef.current.get(key) || {
        timer: null,
        lastSentAt: 0,
        event,
        payload,
      };
      existing.event = event;
      existing.payload = payload;

      const elapsed = Date.now() - existing.lastSentAt;
      if (immediate || elapsed >= 150) {
        if (existing.timer) {
          clearTimeout(existing.timer);
          existing.timer = null;
        }
        existing.lastSentAt = Date.now();
        liveBroadcastQueueRef.current.set(key, existing);
        broadcastSync(event, payload);
      } else {
        liveBroadcastQueueRef.current.set(key, existing);
        if (!existing.timer) {
          existing.timer = setTimeout(() => {
            const entry = liveBroadcastQueueRef.current.get(key);
            if (!entry) return;
            entry.timer = null;
            entry.lastSentAt = Date.now();
            broadcastSync(entry.event, entry.payload);
          }, 150 - elapsed);
        }
      }
    },
    [broadcastSync]
  );

  const cancelItemBroadcast = useCallback((key: string) => {
    const existing = liveBroadcastQueueRef.current.get(key);
    if (existing?.timer) {
      clearTimeout(existing.timer);
      existing.timer = null;
    }
    liveBroadcastQueueRef.current.delete(key);
  }, []);

  const flushAllItemBroadcasts = useCallback(() => {
    liveBroadcastQueueRef.current.forEach((entry) => {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
        entry.lastSentAt = Date.now();
        broadcastSync(entry.event, entry.payload);
      }
    });
  }, [broadcastSync]);

  const broadcastNoteUpsert = useCallback(
    (id: string, patch: Record<string, any>, immediate = false) => {
      const key = `notes:${id}`;
      const prevEntry = liveBroadcastQueueRef.current.get(key);
      const currNote = notesRef.current.find((n) => n.id === id);
      const mergedNote = {
        id,
        user_id: currNote?.user_id || userIdRef.current,
        title: currNote?.title,
        folder_id: currNote?.folder_id ?? null,
        ...(prevEntry?.timer ? prevEntry.payload?.note : {}),
        ...patch,
      };
      scheduleItemBroadcast(key, "note-upsert", { note: mergedNote }, immediate);
    },
    [scheduleItemBroadcast]
  );

  const broadcastJournalUpsert = useCallback(
    (entryDate: string, patch: Record<string, any>, immediate = false) => {
      const key = `journal:${entryDate}`;
      const prevEntry = liveBroadcastQueueRef.current.get(key);
      const mergedJournal = {
        entry_date: entryDate,
        ...(prevEntry?.timer ? prevEntry.payload?.journal : {}),
        ...patch,
      };
      scheduleItemBroadcast(key, "journal-upsert", { journal: mergedJournal }, immediate);
    },
    [scheduleItemBroadcast]
  );

  const drainNoteQueue = useCallback(
    (id: string) => {
      const st = getNoteWriteState(id);
      if (st.inFlight) return;

      st.inFlight = true;
      const run = async () => {
        try {
          const pendingLifecycle = st.lifecyclePromise;
          if (pendingLifecycle) {
            await pendingLifecycle;
          }

          while (true) {
            const current = getNoteWriteState(id);
            if (!current.pending || current.deleted) break;

            const payload = current.pending;
            current.pending = null;
            const waitersForBatch = current.waiters;
            current.waiters = [];

            const uid = await resolveUserId();
            let ok = false;

            if (uid) {
              lastLocalWriteAtRef.current.set(`notes:${id}`, Date.now());
              if (current.needsInsert) {
                const { error } = await supabase.from("notes").upsert(
                  {
                    id,
                    user_id: uid,
                    title: payload.title ?? "New Note",
                    content: payload.content ?? "<p></p>",
                    folder_id: payload.folder_id ?? null,
                    updated_at: payload.updated_at,
                    deleted_at: null,
                  },
                  { onConflict: "id" }
                );
                ok = !error;
                if (ok) {
                  getNoteWriteState(id).needsInsert = false;
                } else {
                  console.error("Error saving new note:", error);
                }
              } else {
                const updateBody: Record<string, any> = {
                  updated_at: payload.updated_at,
                };
                if (payload.title !== undefined) updateBody.title = payload.title;
                if (payload.content !== undefined) updateBody.content = payload.content;
                if (payload.folder_id !== undefined) updateBody.folder_id = payload.folder_id;

                const { error } = await supabase
                  .from("notes")
                  .update(updateBody)
                  .eq("id", id)
                  .eq("user_id", uid);
                ok = !error;
                if (error) {
                  console.error("Error updating note:", error);
                }
              }
            }

            // Re-read state after await so edits queued mid-request aren't missed
            const latest = getNoteWriteState(id);
            if (ok) {
              lastLocalWriteAtRef.current.set(`notes:${id}`, Date.now());
              latest.failed = false;
              latest.failedPayload = null;
            } else if (!latest.deleted) {
              latest.failed = true;
              if (latest.pending) {
                latest.pending = {
                  ...payload,
                  ...latest.pending,
                };
              } else {
                latest.failedPayload = payload;
              }
            }

            waitersForBatch.forEach((resolve) => resolve(ok));
          }
        } finally {
          const latest = getNoteWriteState(id);
          latest.inFlight = false;
          latest.currentPromise = null;
          if (latest.pending && !latest.deleted) {
            drainNoteQueue(id);
          } else if (latest.waiters.length > 0) {
            const remaining = latest.waiters;
            latest.waiters = [];
            remaining.forEach((resolve) => resolve(!latest.deleted && !latest.failed));
          }
        }
      };

      st.currentPromise = run();
    },
    [getNoteWriteState, resolveUserId]
  );

  const enqueueNoteWrite = useCallback(
    (id: string, fields: PendingNoteFields, isNew = false): Promise<boolean> => {
      const st = getNoteWriteState(id);
      if (isNew) {
        st.deleted = false;
        st.needsInsert = true;
        st.failed = false;
        st.failedPayload = null;
      }
      if (st.deleted) return Promise.resolve(false);

      st.pending = {
        ...(st.failedPayload || {}),
        ...(st.pending || {}),
        ...fields,
      };
      lastLocalWriteAtRef.current.set(`notes:${id}`, Date.now());

      return new Promise<boolean>((resolve) => {
        st.waiters.push(resolve);
        drainNoteQueue(id);
      });
    },
    [getNoteWriteState, drainNoteQueue]
  );

  const drainJournalQueue = useCallback(
    (entryDate: string) => {
      const st = getJournalWriteState(entryDate);
      if (st.inFlight) return;

      st.inFlight = true;
      const run = async () => {
        try {
          const pendingLifecycle = st.lifecyclePromise;
          if (pendingLifecycle) {
            await pendingLifecycle;
          }

          while (true) {
            const current = getJournalWriteState(entryDate);
            if (!current.pending || current.deleted) break;

            const payload = current.pending;
            current.pending = null;
            const waitersForBatch = current.waiters;
            current.waiters = [];

            const uid = await resolveUserId();
            let ok = false;

            if (uid) {
              lastLocalWriteAtRef.current.set(`journal:${entryDate}`, Date.now());
              const { error } = await supabase.from("journal_entries").upsert(
                {
                  user_id: uid,
                  entry_date: entryDate,
                  content: payload.content,
                  updated_at: payload.updated_at,
                  deleted_at: null,
                },
                { onConflict: "user_id,entry_date" }
              );
              ok = !error;
              if (error) {
                console.error("Error saving journal entry:", error);
              }
            }

            // Re-read state after await so edits queued mid-request aren't missed
            const latest = getJournalWriteState(entryDate);
            if (ok) {
              lastLocalWriteAtRef.current.set(`journal:${entryDate}`, Date.now());
              latest.failed = false;
              latest.failedPayload = null;
            } else if (!latest.deleted) {
              latest.failed = true;
              if (latest.pending) {
                latest.pending = {
                  ...payload,
                  ...latest.pending,
                };
              } else {
                latest.failedPayload = payload;
              }
            }

            waitersForBatch.forEach((resolve) => resolve(ok));
          }
        } finally {
          const latest = getJournalWriteState(entryDate);
          latest.inFlight = false;
          latest.currentPromise = null;
          if (latest.pending && !latest.deleted) {
            drainJournalQueue(entryDate);
          } else if (latest.waiters.length > 0) {
            const remaining = latest.waiters;
            latest.waiters = [];
            remaining.forEach((resolve) => resolve(!latest.deleted && !latest.failed));
          }
        }
      };

      st.currentPromise = run();
    },
    [getJournalWriteState, resolveUserId]
  );

  const enqueueJournalWrite = useCallback(
    (entryDate: string, fields: PendingJournalFields): Promise<boolean> => {
      const st = getJournalWriteState(entryDate);
      if (st.deleted) return Promise.resolve(false);

      st.pending = {
        ...(st.failedPayload || {}),
        ...(st.pending || {}),
        ...fields,
      };
      lastLocalWriteAtRef.current.set(`journal:${entryDate}`, Date.now());

      return new Promise<boolean>((resolve) => {
        st.waiters.push(resolve);
        drainJournalQueue(entryDate);
      });
    },
    [getJournalWriteState, drainJournalQueue]
  );

  const prevNotesTab = useRef(notesTab);
  useEffect(() => {
    if (prevNotesTab.current !== notesTab) {
      prevNotesTab.current = notesTab;
      clearTransitionTimers();
      setIsClosingMobile(false);
      setTrashSelectedId(null);
      setNoteToFocus(null);
      setSearchQuery("");
      setShowCalendar(false);
      const targetSelectedId = notesTab === "notes" ? notesSelectedId : journalSelectedId;
      setAutoSelectPending(!targetSelectedId && !isTrashOpen);
    }
  }, [notesTab, notesSelectedId, journalSelectedId, isTrashOpen, clearTransitionTimers]);

  const prevFolderId = useRef(selectedFolderId);
  useEffect(() => {
    if (prevFolderId.current !== selectedFolderId) {
      prevFolderId.current = selectedFolderId;
      clearTransitionTimers();
      setIsClosingMobile(false);
      setNotesSelectedId(null);
      setNoteToFocus(null);
      if (typeof window !== "undefined" && window.innerWidth < 1024) {
        setNotesListVisible(true);
      } else {
        setAutoSelectPending(true);
      }
    }
  }, [selectedFolderId, setNotesSelectedId, setNotesListVisible, clearTransitionTimers]);

  useEffect(() => {
    return () => {
      setEditorFullscreen(false);
    };
  }, [setEditorFullscreen]);

  // Restore and persist Library sidebar scroll position across tab switches
  useEffect(() => {
    if (!loading && !hasRestoredLibScrollRef.current) {
      hasRestoredLibScrollRef.current = true;
      const el = document.getElementById("notes-library-scroll-container");
      if (el && notesLibraryScrollTop > 0) {
        requestAnimationFrame(() => {
          el.scrollTop = notesLibraryScrollTop;
        });
      }
    }
  }, [loading, notesLibraryScrollTop]);

  useEffect(() => {
    return () => {
      setNotesLibraryScrollTop(libScrollTopRef.current);
    };
  }, [setNotesLibraryScrollTop]);

  // Reset active tab back to its main root state and open the first item on desktop
  const resetTabToMain = useCallback(
    (tab: Tab) => {
      clearTransitionTimers();
      setIsClosingMobile(false);
      setNotesTab(tab);
      setIsTrashOpen(false);
      setTrashSelectedId(null);
      setTrashListVisible(true);
      setNoteToFocus(null);
      setSearchQuery("");
      setShowCalendar(false);
      libScrollTopRef.current = 0;
      setNotesLibraryScrollTop(0);
      document.getElementById("notes-library-scroll-container")?.scrollTo({ top: 0, behavior: "smooth" });

      const isDesktop = typeof window !== "undefined" && window.innerWidth >= 1024;

      if (tab === "notes") {
        prevFolderId.current = null;
        setSelectedFolderId(null);
        if (isDesktop) {
          const rootNotes = notesRef.current.filter((n) => (n.folder_id || null) === null);
          setNotesSelectedId(rootNotes.length > 0 ? rootNotes[0].id : null);
          setAutoSelectPending(rootNotes.length === 0);
        } else {
          setNotesSelectedId(null);
          setNotesListVisible(true);
          setMobileNoteOpen(false);
        }
      } else {
        if (isDesktop) {
          const firstJournal = journalsRef.current[0];
          setJournalSelectedId(firstJournal ? firstJournal.entry_date : null);
          setAutoSelectPending(!firstJournal);
        } else {
          setJournalSelectedId(null);
          setJournalListVisible(true);
          setMobileNoteOpen(false);
        }
      }
    },
    [
      clearTransitionTimers,
      setNotesTab,
      setIsTrashOpen,
      setNotesLibraryScrollTop,
      setSelectedFolderId,
      setNotesSelectedId,
      setNotesListVisible,
      setJournalSelectedId,
      setJournalListVisible,
      setMobileNoteOpen,
    ]
  );

  // Reset View Event Listener (Nav tab tapped while already on Notes)
  useEffect(() => {
    const handleReset = (e: any) => {
      if (e.detail === "/notes") {
        clearTransitionTimers();
        setIsClosingMobile(false);
        prevFolderId.current = null;
        libScrollTopRef.current = 0;
        resetNotesWorkspace();
        setTrashSelectedId(null);
        setTrashListVisible(true);
        setNoteToFocus(null);

        if (typeof window !== "undefined" && window.innerWidth < 1024) {
          setNotesListVisible(true);
          setJournalListVisible(true);
          setMobileNoteOpen(false);
        } else {
          setAutoSelectPending(true);
        }

        setShowCalendar(false);
        setSearchQuery("");
        document.getElementById("notes-library-scroll-container")?.scrollTo({ top: 0, behavior: "smooth" });
      }
    };
    window.addEventListener("chronoa-reset-tab", handleReset);
    return () => window.removeEventListener("chronoa-reset-tab", handleReset);
  }, [resetNotesWorkspace, setNotesListVisible, setJournalListVisible, setMobileNoteOpen, clearTransitionTimers]);

  const commitNoteTitle = useCallback(
    (rawTitle: string, targetId: string | null) => {
      if (!targetId) return;
      const existingNote = notesRef.current.find((n) => n.id === targetId);
      if (!existingNote) return;

      const st = noteWriteStatesRef.current.get(targetId);
      if (st?.deleted) return;

      const t = rawTitle.trim() || "Untitled";
      const latestKnownTitle =
        st?.pending?.title ??
        st?.failedPayload?.title ??
        existingNote.title;
      if (latestKnownTitle === t && !st?.failed) return;

      const updatedNow = new Date().toISOString();
      setNotes((prev) => prev.map((n) => (n.id === targetId ? { ...n, title: t, updated_at: updatedNow } : n)));
      broadcastNoteUpsert(targetId, { title: t, updated_at: updatedNow });
      enqueueNoteWrite(targetId, { title: t, updated_at: updatedNow });
    },
    [broadcastNoteUpsert, enqueueNoteWrite]
  );

  const handleCloseMobileEditor = useCallback(() => {
    if (notesTab === "notes" && !isTrashOpen && selectedIdRef.current) {
      commitNoteTitle(editTitleRef.current, selectedIdRef.current);
    }
    (document.activeElement as HTMLElement)?.blur();

    if (hydrateTimerRef.current) {
      clearTimeout(hydrateTimerRef.current);
      hydrateTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
    }

    // Keep the note mounted while <main> slides offscreen so the user never sees a sudden blank swap
    setIsClosingMobile(true);
    setIsListVisible(true);

    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setSelectedId(null);
      setIsClosingMobile(false);
      setIsEditorHydrated(false);
      setNoteToFocus(null);
    }, 360);
  }, [notesTab, isTrashOpen, commitNoteTitle, setIsListVisible, setSelectedId]);

  // Global Escape Key Listener for Exiting Fullscreen & Navigating Back
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isEditorFullscreen) {
          setEditorFullscreen(false);
          return;
        }

        if (isMoveModalOpen) {
          setIsMoveModalOpen(false);
          return;
        }

        const target = e.target as HTMLElement;
        if (["INPUT", "TEXTAREA"].includes(target.tagName) || target.isContentEditable) {
          return;
        }

        if (isTrashOpen) {
          clearTransitionTimers();
          setIsClosingMobile(false);
          setIsTrashOpen(false);
          setTrashSelectedId(null);
          setTrashListVisible(true);
          setNoteToFocus(null);
          const targetId = notesTab === "notes" ? notesSelectedId : journalSelectedId;
          setAutoSelectPending(!targetId);
          setShowCalendar(false);
          return;
        }

        if (selectedFolderId && isListVisible) {
          const currentFolder = folders.find((f) => f.id === selectedFolderId);
          setSelectedFolderId(currentFolder?.parent_id || null);
          return;
        }

        if (!isListVisible) {
          if (typeof window !== "undefined" && window.innerWidth < 1024) {
            handleCloseMobileEditor();
          } else {
            setSelectedId(null);
            setIsListVisible(true);
            setNoteToFocus(null);
          }
          return;
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isEditorFullscreen,
    setEditorFullscreen,
    isMoveModalOpen,
    isTrashOpen,
    setIsTrashOpen,
    isListVisible,
    setIsListVisible,
    selectedFolderId,
    setSelectedFolderId,
    folders,
    notesTab,
    notesSelectedId,
    journalSelectedId,
    setSelectedId,
    handleCloseMobileEditor,
    clearTransitionTimers,
  ]);

  const handleTabChange = (id: Tab) => {
    if (id === notesTab) {
      resetTabToMain(id);
      return;
    }
    clearTransitionTimers();
    setIsClosingMobile(false);
    setNotesTab(id);
    setTrashSelectedId(null);
    setNoteToFocus(null);
    setSearchQuery("");
    const targetId = id === "notes" ? notesSelectedId : journalSelectedId;
    setAutoSelectPending(!targetId && !isTrashOpen);
    setShowCalendar(false);
  };

  useEffect(() => {
    const cachedNotes = localStorage.getItem("chronoa_cache_notes");
    const cachedJournals = localStorage.getItem("chronoa_cache_journals");
    const cachedTrash = localStorage.getItem("chronoa_cache_trash");
    const cachedFolders = localStorage.getItem("chronoa_cache_folders");

    if (cachedNotes) {
      try {
        setNotes(JSON.parse(cachedNotes));
        setLoading(false);
      } catch (e) {}
    }
    if (cachedJournals) {
      try {
        setJournals(JSON.parse(cachedJournals));
        setLoading(false);
      } catch (e) {}
    }
    if (cachedTrash) {
      try {
        setTrash(JSON.parse(cachedTrash));
      } catch (e) {}
    }
    if (cachedFolders) {
      try {
        setFolders(JSON.parse(cachedFolders));
      } catch (e) {}
    }
  }, []);

  const fetchData = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastFetchRef.current < 1000) return;
      lastFetchRef.current = now;

      const fetchSeq = ++fetchSeqRef.current;

      const uid = await resolveUserId();
      if (!uid) {
        setLoading(false);
        return;
      }

      if (fetchSeq !== fetchSeqRef.current) return;

      const queryStartedAt = Date.now();

      const [nData, jData, fData, tData, jTrashData] = await Promise.all([
        supabase.from("notes").select("*").is("deleted_at", null).order("updated_at", { ascending: false }),
        supabase.from("journal_entries").select("*").is("deleted_at", null).order("entry_date", { ascending: false }),
        supabase.from("note_folders").select("*").eq("user_id", uid).order("created_at", { ascending: true }),
        supabase.from("notes").select("*").not("deleted_at", "is", null),
        supabase.from("journal_entries").select("*").not("deleted_at", "is", null),
      ]);

      if (fetchSeq !== fetchSeqRef.current) return;

      // Expire stale broadcast markers after 8s so DB state eventually remains authoritative
      liveBroadcastStateRef.current.forEach((meta, key) => {
        if (Date.now() - meta.receivedAt > 8000) {
          liveBroadcastStateRef.current.delete(key);
        }
      });

      if (!nData.error && nData.data) {
        let newNotes = nData.data.filter((n: any) => !noteWriteStatesRef.current.get(n.id)?.deleted);
        const seenNoteIds = new Set(newNotes.map((n: any) => n.id));
        const trashedIds = new Set(!tData.error && tData.data ? tData.data.map((t: any) => t.id) : []);

        newNotes = newNotes.map((n: any) => {
          const st = noteWriteStatesRef.current.get(n.id);
          const hasActiveWrite = Boolean(st && (st.inFlight || st.pending || st.failed || st.lifecyclePromise));
          const liveMeta = liveBroadcastStateRef.current.get(`notes:${n.id}`);
          const recentLocalWrite = (lastLocalWriteAtRef.current.get(`notes:${n.id}`) || 0) >= queryStartedAt;

          if (hasActiveWrite || liveMeta || recentLocalWrite) {
            const localCopy = notesRef.current.find((ln) => ln.id === n.id);
            if (localCopy) {
              if (st && (st.inFlight || st.pending || st.failed)) {
                return localCopy;
              }
              const localMs = new Date(localCopy.updated_at || 0).getTime();
              const serverMs = new Date(n.updated_at || 0).getTime();
              if (localMs > serverMs) {
                return localCopy;
              }
              if (liveMeta && serverMs >= new Date(liveMeta.updated_at).getTime()) {
                liveBroadcastStateRef.current.delete(`notes:${n.id}`);
              }
            }
          }

          return n;
        });

        noteWriteStatesRef.current.forEach((st, noteId) => {
          if (st.deleted || seenNoteIds.has(noteId) || trashedIds.has(noteId)) return;
          if (st.needsInsert || st.inFlight || st.pending || st.failed) {
            const localCopy = notesRef.current.find((ln) => ln.id === noteId);
            if (localCopy) {
              seenNoteIds.add(noteId);
              newNotes.unshift(localCopy);
            }
          }
        });

        liveBroadcastStateRef.current.forEach((meta, key) => {
          if (!key.startsWith("notes:")) return;
          const noteId = key.slice(6);
          if (seenNoteIds.has(noteId) || trashedIds.has(noteId) || noteWriteStatesRef.current.get(noteId)?.deleted) return;
          const localCopy = notesRef.current.find((ln) => ln.id === noteId);
          if (localCopy && Date.now() - meta.receivedAt <= 8000) {
            seenNoteIds.add(noteId);
            newNotes.unshift(localCopy);
          }
        });

        setNotes((prev) => (JSON.stringify(prev) === JSON.stringify(newNotes) ? prev : newNotes));
      }

      if (!fData.error && fData.data) {
        const newFolders = fData.data;
        setFolders((prev) => (JSON.stringify(prev) === JSON.stringify(newFolders) ? prev : newFolders));
      }

      if (!jData.error && jData.data) {
        const todayStr = getLocalYYYYMMDD(new Date());
        let jList = jData.data.filter((j: any) => !journalWriteStatesRef.current.get(j.entry_date)?.deleted);

        const emptyJournals = jList.filter((j: any) => {
          if (j.entry_date === todayStr) return false;
          if (!isTrashOpenRef.current && notesTabRef.current === "journal" && selectedIdRef.current === j.entry_date) return false;
          const st = journalWriteStatesRef.current.get(j.entry_date);
          if (st && (st.inFlight || st.pending || st.failed || st.lifecyclePromise)) return false;
          if ((lastLocalWriteAtRef.current.get(`journal:${j.entry_date}`) || 0) >= queryStartedAt) return false;
          if (liveBroadcastStateRef.current.has(`journal:${j.entry_date}`)) return false;
          const plain = (j.content || "").replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, "").trim();
          return plain === "";
        });

        if (emptyJournals.length > 0) {
          const emptyDates = emptyJournals.map((j: any) => j.entry_date);
          await supabase.from("journal_entries").delete().in("entry_date", emptyDates).eq("user_id", uid);
          jList = jList.filter((j: any) => !emptyJournals.includes(j));
        }

        jList = jList.map((j: any) => {
          const st = journalWriteStatesRef.current.get(j.entry_date);
          const hasActiveWrite = Boolean(st && (st.inFlight || st.pending || st.failed || st.lifecyclePromise));
          const liveMeta = liveBroadcastStateRef.current.get(`journal:${j.entry_date}`);
          const recentLocalWrite = (lastLocalWriteAtRef.current.get(`journal:${j.entry_date}`) || 0) >= queryStartedAt;

          if (hasActiveWrite || liveMeta || recentLocalWrite) {
            const localCopy = journalsRef.current.find((lj) => lj.entry_date === j.entry_date);
            if (localCopy) {
              if (st && (st.inFlight || st.pending || st.failed)) {
                return localCopy;
              }
              const localMs = new Date(localCopy.updated_at || 0).getTime();
              const serverMs = new Date(j.updated_at || 0).getTime();
              if (localMs > serverMs) {
                return localCopy;
              }
              if (liveMeta && serverMs >= new Date(liveMeta.updated_at).getTime()) {
                liveBroadcastStateRef.current.delete(`journal:${j.entry_date}`);
              }
            }
          }
          return j;
        });

        const seenDates = new Set(jList.map((j: any) => j.entry_date));
        const trashedDates = new Set(!jTrashData.error && jTrashData.data ? jTrashData.data.map((t: any) => t.entry_date) : []);

        journalWriteStatesRef.current.forEach((st, entryDate) => {
          if (st.deleted || seenDates.has(entryDate) || trashedDates.has(entryDate)) return;
          if (st.inFlight || st.pending || st.failed) {
            const localCopy = journalsRef.current.find((lj) => lj.entry_date === entryDate);
            if (localCopy) {
              seenDates.add(entryDate);
              jList.unshift(localCopy);
            }
          }
        });

        liveBroadcastStateRef.current.forEach((meta, key) => {
          if (!key.startsWith("journal:")) return;
          const entryDate = key.slice(8);
          if (seenDates.has(entryDate) || trashedDates.has(entryDate) || journalWriteStatesRef.current.get(entryDate)?.deleted) return;
          const localCopy = journalsRef.current.find((lj) => lj.entry_date === entryDate);
          if (localCopy && Date.now() - meta.receivedAt <= 8000) {
            seenDates.add(entryDate);
            jList.unshift(localCopy);
          }
        });

        if (!jList.some((j: any) => j.entry_date === todayStr)) {
          jList.unshift({ entry_date: todayStr, content: "<p></p>" });
        }

        setJournals((prev) => (JSON.stringify(prev) === JSON.stringify(jList) ? prev : jList));
      }

      if (!tData.error && !jTrashData.error) {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const validTrashNotes = (tData.data || [])
          .filter((note: any) => {
            if (new Date(note.deleted_at) <= thirtyDaysAgo) return false;
            const st = noteWriteStatesRef.current.get(note.id);
            return !(st && st.lifecyclePromise && !st.deleted);
          })
          .map((n: any) => ({ ...n, isJournal: false }));
        const validTrashJournals = (jTrashData.data || [])
          .filter((j: any) => {
            if (new Date(j.deleted_at) <= thirtyDaysAgo) return false;
            const st = journalWriteStatesRef.current.get(j.entry_date);
            return !(st && st.lifecyclePromise && !st.deleted);
          })
          .map((j: any) => ({ ...j, isJournal: true }));

        const combinedTrash = [...validTrashNotes, ...validTrashJournals].sort(
          (a, b) => new Date(b.deleted_at).getTime() - new Date(a.deleted_at).getTime()
        );

        setTrash((prev) => (JSON.stringify(prev) === JSON.stringify(combinedTrash) ? prev : combinedTrash));
      }

      setLoading(false);
      setHasFetchedServer(true);
    },
    [resolveUserId]
  );

  useEffect(() => {
    fetchDataRef.current = fetchData;
  }, [fetchData]);

  useEffect(() => {
    if (prevPathnameRef.current !== null && pathname === "/notes") {
      fetchData(true);
    }
    prevPathnameRef.current = pathname;
  }, [pathname, fetchData]);

  useEffect(() => {
    let isMounted = true;
    let hasSubscribedOnce = false;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let realtimeFetchTimer: NodeJS.Timeout | null = null;
    let authEventTimer: NodeJS.Timeout | null = null;
    let setupInFlight = false;
    let pendingForceRecreate = false;

    const scheduleRealtimeFetch = () => {
      if (realtimeFetchTimer) clearTimeout(realtimeFetchTimer);
      realtimeFetchTimer = setTimeout(() => {
        realtimeFetchTimer = null;
        if (isMounted) fetchDataRef.current(true);
      }, 150);
    };

    const handleRemoteNoteUpsert = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current || !payload.note?.id) return;
      const incoming = payload.note;

      const st = noteWriteStatesRef.current.get(incoming.id);
      if (st && (st.inFlight || st.pending || st.failed || st.deleted)) return;

      liveBroadcastStateRef.current.set(`notes:${incoming.id}`, {
        updated_at: incoming.updated_at || new Date().toISOString(),
        receivedAt: Date.now(),
      });

      setNotes((prev) => {
        const idx = prev.findIndex((n) => n.id === incoming.id);
        if (idx >= 0) {
          const existing = prev[idx];
          const existingMs = new Date(existing.updated_at || 0).getTime();
          const incomingMs = new Date(incoming.updated_at || 0).getTime();
          if (existingMs > incomingMs) return prev;

          const isEditingThisTitle =
            selectedIdRef.current === incoming.id &&
            document.activeElement?.getAttribute("data-note-title-input") === "true";
          const allowTitleUpdate = incoming.title !== undefined && !isEditingThisTitle;

          const merged = {
            ...existing,
            ...(allowTitleUpdate ? { title: incoming.title } : {}),
            ...(incoming.content !== undefined ? { content: incoming.content } : {}),
            ...(incoming.folder_id !== undefined ? { folder_id: incoming.folder_id } : {}),
            updated_at: incoming.updated_at || existing.updated_at,
          };
          const next = [...prev];
          next[idx] = merged;
          next.sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime());
          return next;
        }

        const created = {
          id: incoming.id,
          user_id: incoming.user_id || userIdRef.current,
          title: incoming.title ?? "New Note",
          content: incoming.content ?? "<p></p>",
          folder_id: incoming.folder_id ?? null,
          updated_at: incoming.updated_at || new Date().toISOString(),
          deleted_at: null,
        };
        return [created, ...prev];
      });
    };

    const handleRemoteJournalUpsert = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current || !payload.journal?.entry_date) return;
      const incoming = payload.journal;

      const st = journalWriteStatesRef.current.get(incoming.entry_date);
      if (st && (st.inFlight || st.pending || st.failed || st.deleted)) return;

      liveBroadcastStateRef.current.set(`journal:${incoming.entry_date}`, {
        updated_at: incoming.updated_at || new Date().toISOString(),
        receivedAt: Date.now(),
      });

      setJournals((prev) => {
        const idx = prev.findIndex((j) => j.entry_date === incoming.entry_date);
        if (idx >= 0) {
          const existing = prev[idx];
          const existingMs = new Date(existing.updated_at || 0).getTime();
          const incomingMs = new Date(incoming.updated_at || 0).getTime();
          if (existingMs > incomingMs) return prev;

          const next = [...prev];
          next[idx] = {
            ...existing,
            content: incoming.content ?? existing.content,
            updated_at: incoming.updated_at || existing.updated_at,
          };
          return next;
        }

        const next = [
          {
            entry_date: incoming.entry_date,
            content: incoming.content ?? "<p></p>",
            updated_at: incoming.updated_at || new Date().toISOString(),
          },
          ...prev,
        ];
        next.sort((a, b) => new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime());
        return next;
      });
    };

    const handleRemoteItemTrashed = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current || !payload.id) return;
      const { id, isJournal, deleted_at } = payload;

      if (isJournal) {
        cancelItemBroadcast(`journal:${id}`);
        const st = getJournalWriteState(id);
        st.deleted = true;
        st.pending = null;
        st.failed = false;
        st.failedPayload = null;
        liveBroadcastStateRef.current.delete(`journal:${id}`);
        const existing = journalsRef.current.find((j) => j.entry_date === id);
        setJournals((prev) => prev.filter((j) => j.entry_date !== id));
        if (existing) {
          setTrash((prev) => {
            if (prev.some((t) => t.isJournal && t.entry_date === id)) return prev;
            return [{ ...existing, deleted_at, isJournal: true }, ...prev];
          });
        }
      } else {
        cancelItemBroadcast(`notes:${id}`);
        const st = getNoteWriteState(id);
        st.deleted = true;
        st.pending = null;
        st.failed = false;
        st.failedPayload = null;
        liveBroadcastStateRef.current.delete(`notes:${id}`);
        const existing = notesRef.current.find((n) => n.id === id);
        setNotes((prev) => prev.filter((n) => n.id !== id));
        if (existing) {
          setTrash((prev) => {
            if (prev.some((t) => !t.isJournal && t.id === id)) return prev;
            return [{ ...existing, deleted_at, isJournal: false }, ...prev];
          });
        }
      }
    };

    const handleRemoteItemRestored = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current || !payload.item) return;
      const { item } = payload;
      const id = item.entry_date || item.id;

      setTrash((prev) => prev.filter((t) => (t.entry_date || t.id) !== id));
      if (item.isJournal) {
        const st = journalWriteStatesRef.current.get(id);
        if (st) {
          st.deleted = false;
          st.failed = false;
          st.failedPayload = null;
        }
        setJournals((prev) => {
          if (prev.some((j) => j.entry_date === id)) return prev;
          return [{ ...item, deleted_at: null }, ...prev].sort(
            (a, b) => new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime()
          );
        });
      } else {
        const st = noteWriteStatesRef.current.get(id);
        if (st) {
          st.deleted = false;
          st.failed = false;
          st.failedPayload = null;
        }
        setNotes((prev) => {
          if (prev.some((n) => n.id === id)) return prev;
          return [{ ...item, deleted_at: null }, ...prev].sort(
            (a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime()
          );
        });
      }
    };

    const handleRemoteItemDeleted = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current || !payload.id) return;
      const isJournal = Boolean(payload.isJournal);
      cancelItemBroadcast(`${isJournal ? "journal" : "notes"}:${payload.id}`);
      const st = isJournal
        ? getJournalWriteState(payload.id)
        : getNoteWriteState(payload.id);
      st.deleted = true;
      st.pending = null;
      st.failed = false;
      st.failedPayload = null;
      setTrash((prev) => prev.filter((t) => (t.entry_date || t.id) !== payload.id));
    };

    const handleRemoteTrashEmptied = (payload: any) => {
      if (!payload || payload.senderId === clientTabIdRef.current) return;
      const isJournal = Boolean(payload.isJournal);
      trashRef.current
        .filter((t) => t.isJournal === isJournal)
        .forEach((t) => {
          const itemId = t.entry_date || t.id;
          cancelItemBroadcast(`${isJournal ? "journal" : "notes"}:${itemId}`);
          const st = isJournal
            ? getJournalWriteState(itemId)
            : getNoteWriteState(itemId);
          st.deleted = true;
          st.pending = null;
          st.failed = false;
          st.failedPayload = null;
        });
      setTrash((prev) => prev.filter((t) => t.isJournal !== isJournal));
    };

    const ensureRealtimeChannel = async (
      forceRecreate = false,
      overrideUserId?: string,
      overrideAccessToken?: string
    ) => {
      if (!isMounted) return;
      if (setupInFlight) {
        if (forceRecreate) pendingForceRecreate = true;
        return;
      }
      setupInFlight = true;

      try {
        let uid = overrideUserId || null;
        let accessToken = overrideAccessToken || null;

        if (!uid || !accessToken) {
          try {
            const {
              data: { session },
            } = await withSessionTimeout(supabase.auth.getSession());
            if (session?.user?.id) {
              userIdRef.current = session.user.id;
              uid = uid || session.user.id;
              accessToken = accessToken || session.access_token || null;
            }
          } catch {
            // Fall back to userIdRef below if available
          }
        }

        if (!uid) uid = await resolveUserId();
        if (!isMounted || !uid) return;

        userIdRef.current = uid;

        if (accessToken) {
          try {
            supabase.realtime.setAuth(accessToken);
          } catch {
            // Ignore transient realtime auth update issues
          }
        }

        const existingChannel = realtimeChannelRef.current;
        const existingState = (existingChannel as { state?: string } | null)?.state;
        const socketConnected =
          typeof supabase.realtime.isConnected === "function"
            ? supabase.realtime.isConnected()
            : true;

        if (
          !forceRecreate &&
          existingChannel &&
          realtimeUidRef.current === uid &&
          realtimeSubscribedRef.current &&
          (!existingState || existingState === "joined") &&
          socketConnected
        ) {
          return;
        }

        // Detach the old ref before awaiting removeChannel so its CLOSED event can't clobber the new channel
        if (existingChannel) {
          realtimeChannelRef.current = null;
          realtimeSubscribedRef.current = false;
          await Promise.race([
            supabase.removeChannel(existingChannel).catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, 2000)),
          ]);
        }

        if (!isMounted) return;

        const channel = supabase.channel(`notes_sync_${uid}`, {
          config: { broadcast: { self: false } },
        });

        realtimeChannelRef.current = channel;
        realtimeUidRef.current = uid;
        realtimeSubscribedRef.current = false;

        channel
          .on("broadcast", { event: "note-upsert" }, ({ payload }) => handleRemoteNoteUpsert(payload))
          .on("broadcast", { event: "journal-upsert" }, ({ payload }) => handleRemoteJournalUpsert(payload))
          .on("broadcast", { event: "item-trashed" }, ({ payload }) => handleRemoteItemTrashed(payload))
          .on("broadcast", { event: "item-restored" }, ({ payload }) => handleRemoteItemRestored(payload))
          .on("broadcast", { event: "item-deleted" }, ({ payload }) => handleRemoteItemDeleted(payload))
          .on("broadcast", { event: "trash-emptied" }, ({ payload }) => handleRemoteTrashEmptied(payload))
          .on("broadcast", { event: "folders-sync" }, ({ payload }) => {
            if (payload?.senderId !== clientTabIdRef.current) fetchDataRef.current(true);
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, () => {
            scheduleRealtimeFetch();
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "journal_entries" }, () => {
            scheduleRealtimeFetch();
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "note_folders" }, () => {
            scheduleRealtimeFetch();
          })
          .subscribe((status) => {
            if (!isMounted || realtimeChannelRef.current !== channel) return;
            if (status === "SUBSCRIBED") {
              realtimeSubscribedRef.current = true;
              if (hasSubscribedOnce) {
                fetchDataRef.current(true);
              }
              hasSubscribedOnce = true;
            } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              realtimeSubscribedRef.current = false;
              if (reconnectTimer) clearTimeout(reconnectTimer);
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                if (isMounted) {
                  ensureRealtimeChannel(true);
                  fetchDataRef.current(true);
                }
              }, 1500);
            }
          });
      } finally {
        setupInFlight = false;
        if (pendingForceRecreate && isMounted) {
          pendingForceRecreate = false;
          ensureRealtimeChannel(true);
        }
      }
    };

    fetchDataRef.current(true);
    ensureRealtimeChannel(true);

    const handleOnline = () => {
      ensureRealtimeChannel(true);
      fetchDataRef.current(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        ensureRealtimeChannel(false);
        if (Date.now() - lastFetchRef.current > 400) {
          fetchDataRef.current(true);
        }
      }
    };

    const handleFocus = () => {
      if (document.visibilityState === "visible") {
        ensureRealtimeChannel(false);
        if (Date.now() - lastFetchRef.current > 400) {
          fetchDataRef.current(true);
        }
      }
    };

    const handlePageShow = () => {
      if (document.visibilityState === "visible") {
        ensureRealtimeChannel(false);
        if (Date.now() - lastFetchRef.current > 400) {
          fetchDataRef.current(true);
        }
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("pageshow", handlePageShow);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Gentle visible-tab sync fallback in case a mobile WebSocket silently disconnects
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        ensureRealtimeChannel(false);
        fetchDataRef.current(false);
      }
    }, 10000);

    const {
      data: { subscription: authSub },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        userIdRef.current = null;
        return;
      }

      if (session?.user?.id) {
        userIdRef.current = session.user.id;
      }

      if (event === "TOKEN_REFRESHED" || event === "SIGNED_IN" || event === "INITIAL_SESSION") {
        // Defer auth/realtime/db calls out of the callback to prevent supabase-js lock deadlocks
        const accessToken = session?.access_token;
        const userId = session?.user?.id;
        if (authEventTimer) clearTimeout(authEventTimer);
        authEventTimer = setTimeout(() => {
          authEventTimer = null;
          if (!isMounted) return;
          if (accessToken) {
            try {
              supabase.realtime.setAuth(accessToken);
            } catch {
              // Ignore transient realtime auth update issues
            }
          }
          if (event === "INITIAL_SESSION") {
            ensureRealtimeChannel(false, userId, accessToken);
            return;
          }
          ensureRealtimeChannel(!realtimeSubscribedRef.current, userId, accessToken);
          fetchDataRef.current(true);
        }, 0);
      }
    });

    return () => {
      isMounted = false;
      flushAllItemBroadcasts();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("pageshow", handlePageShow);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearInterval(interval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (realtimeFetchTimer) clearTimeout(realtimeFetchTimer);
      if (authEventTimer) clearTimeout(authEventTimer);
      const channelToRemove = realtimeChannelRef.current;
      realtimeChannelRef.current = null;
      realtimeSubscribedRef.current = false;
      if (channelToRemove) {
        supabase.removeChannel(channelToRemove).catch(() => {});
      }
      authSub.unsubscribe();
    };
  }, [resolveUserId, cancelItemBroadcast, flushAllItemBroadcasts, getNoteWriteState, getJournalWriteState]);

  // Debounce read-cache updates so rapid typing never stalls on synchronous JSON serialization
  useEffect(() => {
    if (loading || !hasFetchedServer) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem("chronoa_cache_notes", JSON.stringify(notes));
        localStorage.setItem("chronoa_cache_journals", JSON.stringify(journals));
        localStorage.setItem("chronoa_cache_trash", JSON.stringify(trash));
        localStorage.setItem("chronoa_cache_folders", JSON.stringify(folders));
      } catch (e) {}
    }, 500);
    return () => clearTimeout(timer);
  }, [notes, journals, trash, folders, loading, hasFetchedServer]);

  useEffect(() => {
    if (!showCalendar) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.closest(".chronoa-calendar-container") ||
        target.closest(".desktop-cal-toggle") ||
        target.closest(".mobile-cal-toggle")
      ) {
        return;
      }
      setShowCalendar(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showCalendar]);

  // Reset header state only when switching notes/tabs/trash so background syncs don't cancel title typing
  useEffect(() => {
    if (selectedId) {
      const item = isTrashOpen
        ? trashRef.current.find((t) => (t.entry_date || t.id) === selectedId)
        : notesTab === "notes"
        ? notesRef.current.find((n) => n.id === selectedId)
        : journalsRef.current.find((j) => j.entry_date === selectedId);
      setEditTitle(item?.title || "");
    } else {
      setEditTitle("");
    }
    setIsScrolled(false);
  }, [selectedId, notesTab, isTrashOpen]);

  // Keep visible title updated when remote sync updates the currently open note
  useEffect(() => {
    if (!selectedId || notesTab !== "notes" || isTrashOpen) return;
    if (document.activeElement?.getAttribute("data-note-title-input") === "true") return;
    const st = noteWriteStatesRef.current.get(selectedId);
    if (st && (st.inFlight || st.pending || st.failed)) return;

    const item = notes.find((n) => n.id === selectedId);
    if (item && (item.title || "") !== editTitleRef.current) {
      setEditTitle(item.title || "");
    }
  }, [selectedId, notesTab, isTrashOpen, notes]);

  useEffect(() => {
    setMobileNoteOpen(!isListVisible);
  }, [isListVisible, setMobileNoteOpen]);

  useEffect(() => {
    return () => {
      setMobileNoteOpen(false);
    };
  }, [setMobileNoteOpen]);

  const handleSelectItem = (id: string, autoFocus: boolean = false) => {
    const isMobileOrTablet = typeof window !== "undefined" && window.innerWidth < 1024;
    const isReopeningSameClosingItem = isMobileOrTablet && isClosingMobile && selectedId === id;

    clearTransitionTimers();
    setIsClosingMobile(false);

    if (isMobileOrTablet) {
      if (!isReopeningSameClosingItem) {
        // Defer heavy TipTap mount until the 320ms slide-in completes so iPhone stays locked at 60/120fps
        setIsEditorHydrated(false);
      }
      hydrateTimerRef.current = setTimeout(() => {
        hydrateTimerRef.current = null;
        setIsEditorHydrated(true);
      }, 340);
    } else {
      setIsEditorHydrated(true);
    }

    setSelectedId(id);
    if (autoFocus) {
      setNoteToFocus(id);
    } else {
      setNoteToFocus(null);
    }

    // Reset or restore scroll position immediately on frame 0 before slide starts
    const targetEditorKey = `${isTrashOpen ? "trash" : notesTab}-${id}`;
    const savedCursor = !isTrashOpen ? useUiStore.getState().editorCursorStates[targetEditorKey] : undefined;
    requestAnimationFrame(() => {
      const scroller = document.getElementById("notes-scroll-container");
      if (scroller) {
        const nextTop = savedCursor ? savedCursor.scrollTop : 0;
        scroller.scrollTop = nextTop;
        setIsScrolled(nextTop > 10);
      }
    });

    if (isMobileOrTablet) setIsListVisible(false);
  };

  const createFolder = async () => {
    showConfirmDialog({
      title: "New Folder",
      message: "Enter a name for your new folder.",
      isPrompt: true,
      promptPlaceholder: "Folder name...",
      confirmText: "Create",
      onConfirm: async (name?: string) => {
        if (!name || !name.trim()) return;
        const uid = await resolveUserId();
        if (!uid) return;

        const payload: any = { user_id: uid, name: name.trim() };
        if (selectedFolderId) payload.parent_id = selectedFolderId;

        const { data, error } = await supabase.from("note_folders").insert(payload).select().single();

        if (error) {
          console.error("Error creating folder:", error);
          showConfirmDialog({
            title: "Error",
            message: `Could not create folder: ${error.message}`,
            confirmText: "OK",
            onConfirm: () => {},
          });
          return;
        }

        if (data) {
          setFolders((prev) => [...prev, data]);
          broadcastSync("folders-sync", {});
        }
      },
    });
  };

  const renameFolder = (folder: any) => {
    showConfirmDialog({
      title: "Rename Folder",
      message: "Enter a new name for this folder.",
      isPrompt: true,
      promptDefaultValue: folder.name,
      promptPlaceholder: "Folder name...",
      confirmText: "Rename",
      onConfirm: async (newName?: string) => {
        if (!newName || !newName.trim() || newName.trim() === folder.name) return;
        const trimmed = newName.trim();
        setFolders((prev) => prev.map((f) => (f.id === folder.id ? { ...f, name: trimmed } : f)));
        const { error } = await supabase.from("note_folders").update({ name: trimmed }).eq("id", folder.id);
        if (error) console.error("Error renaming folder:", error);
        else broadcastSync("folders-sync", {});
      },
    });
  };

  const deleteFolder = async (folderId: string) => {
    showConfirmDialog({
      title: "Delete Folder",
      message: "Are you sure? This folder, along with all subfolders and notes inside it, will be permanently deleted.",
      isDestructive: true,
      onConfirm: async () => {
        const getDescendants = (id: string, all: any[]): string[] => {
          const desc: string[] = [];
          const children = all.filter((f) => f.parent_id === id);
          for (const child of children) {
            desc.push(child.id);
            desc.push(...getDescendants(child.id, all));
          }
          return desc;
        };

        const foldersToDelete = [folderId, ...getDescendants(folderId, folders)];
        const notesToDelete = notesRef.current
          .filter((n) => n.folder_id && foldersToDelete.includes(n.folder_id))
          .map((n) => n.id);

        const pendingOps: Promise<void>[] = [];
        notesToDelete.forEach((noteId) => {
          cancelItemBroadcast(`notes:${noteId}`);
          const st = getNoteWriteState(noteId);
          st.deleted = true;
          st.pending = null;
          st.failed = false;
          st.failedPayload = null;
          if (st.currentPromise) pendingOps.push(st.currentPromise);
          if (st.lifecyclePromise) pendingOps.push(st.lifecyclePromise);
        });

        setFolders((prev) => prev.filter((f) => !foldersToDelete.includes(f.id)));
        setNotes((prev) => prev.filter((n) => !notesToDelete.includes(n.id)));

        if (selectedFolderId && foldersToDelete.includes(selectedFolderId)) {
          const f = folders.find((x) => x.id === folderId);
          setSelectedFolderId(f?.parent_id || null);
        }

        if (notesToDelete.includes(selectedId as string)) {
          setSelectedId(null);
          setIsListVisible(true);
        }

        if (pendingOps.length > 0) await Promise.all(pendingOps);

        if (notesToDelete.length > 0) {
          const { error } = await supabase.from("notes").delete().in("id", notesToDelete);
          if (error) console.error("Error deleting folder notes:", error);
        }
        if (foldersToDelete.length > 0) {
          const { error } = await supabase.from("note_folders").delete().in("id", foldersToDelete);
          if (error) console.error("Error deleting folders:", error);
        }

        broadcastSync("folders-sync", {});
        fetchData(true);
      },
    });
  };

  const createNote = async () => {
    if (isCreatingNoteRef.current) return;
    isCreatingNoteRef.current = true;

    try {
      const uid = await resolveUserId();
      if (!uid) return;

      const updatedNow = new Date().toISOString();
      const newId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const optimisticNote = {
        id: newId,
        user_id: uid,
        title: "New Note",
        content: "<p></p>",
        folder_id: selectedFolderId || null,
        updated_at: updatedNow,
        deleted_at: null,
      };

      setNotes((prev) => [optimisticNote, ...prev]);
      broadcastNoteUpsert(newId, optimisticNote, true);

      // Open immediately so the slide animation starts with zero network latency
      handleSelectItem(newId, true);

      enqueueNoteWrite(
        newId,
        {
          title: optimisticNote.title,
          content: optimisticNote.content,
          folder_id: optimisticNote.folder_id,
          updated_at: updatedNow,
        },
        true
      );
    } finally {
      isCreatingNoteRef.current = false;
    }
  };

  const createJournalForDate = async (dateStr: string) => {
    const todayStr = getLocalYYYYMMDD(new Date());
    if (dateStr > todayStr) return;

    if (journals.some((j) => j.entry_date === dateStr)) {
      handleSelectItem(dateStr);
      setShowCalendar(false);
      return;
    }

    const updatedNow = new Date().toISOString();
    const newJournal = { entry_date: dateStr, content: "<p></p>", updated_at: updatedNow };
    setJournals((prev) =>
      [...prev, newJournal].sort(
        (a, b) => new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime()
      )
    );
    broadcastJournalUpsert(dateStr, newJournal, true);
    lastLocalWriteAtRef.current.set(`journal:${dateStr}`, Date.now());
    handleSelectItem(dateStr, true);
    setShowCalendar(false);

    const st = getJournalWriteState(dateStr);
    st.deleted = false;
    const priorLifecycle = st.lifecyclePromise;
    const op = (async () => {
      if (priorLifecycle) await priorLifecycle;
      const uid = await resolveUserId();
      if (!uid) return;
      const { error } = await supabase
        .from("journal_entries")
        .upsert(
          { user_id: uid, entry_date: dateStr, content: "<p></p>" },
          { onConflict: "user_id,entry_date", ignoreDuplicates: true }
        );
      if (error) console.error("Error creating journal entry:", error);
    })();
    st.lifecyclePromise = op.finally(() => {
      if (st.lifecyclePromise === op) st.lifecyclePromise = null;
    });
  };

  const moveToFolder = async (id: string, folderId: string | null) => {
    if (!id || isTrashOpen || notesTab !== "notes") return;
    if (noteWriteStatesRef.current.get(id)?.deleted) return;

    const cleanFolderId = folderId === "" ? null : folderId;
    const updatedNow = new Date().toISOString();

    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, folder_id: cleanFolderId, updated_at: updatedNow } : n)));
    broadcastNoteUpsert(id, { folder_id: cleanFolderId, updated_at: updatedNow }, true);
    await enqueueNoteWrite(id, { folder_id: cleanFolderId, updated_at: updatedNow });
  };

  const saveContent = async (
    html: string,
    id: string,
    explicitType?: "notes" | "journal"
  ): Promise<boolean> => {
    if (!id || isTrashOpen) return true;
    const targetType: "notes" | "journal" = explicitType || (notesTab === "journal" ? "journal" : "notes");
    const updatedNow = new Date().toISOString();

    if (targetType === "notes") {
      if (noteWriteStatesRef.current.get(id)?.deleted) return true;
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, content: html, updated_at: updatedNow } : n)));
      broadcastNoteUpsert(id, { content: html, updated_at: updatedNow });
      return await enqueueNoteWrite(id, { content: html, updated_at: updatedNow });
    }

    if (journalWriteStatesRef.current.get(id)?.deleted) return true;
    setJournals((prev) => prev.map((j) => (j.entry_date === id ? { ...j, content: html, updated_at: updatedNow } : j)));
    broadcastJournalUpsert(id, { content: html, updated_at: updatedNow });
    return await enqueueJournalWrite(id, { content: html, updated_at: updatedNow });
  };

  const getNextId = (idToDelete: string) => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) return null;
    const idx = filteredItems.findIndex((item) => (item.entry_date || item.id) === idToDelete);
    if (idx > -1) {
      if (idx + 1 < filteredItems.length) return filteredItems[idx + 1].entry_date || filteredItems[idx + 1].id;
      if (idx - 1 >= 0) return filteredItems[idx - 1].entry_date || filteredItems[idx - 1].id;
    }
    return null;
  };

  const moveToTrash = async (id: string) => {
    clearTransitionTimers();
    setIsClosingMobile(false);
    const nextId = getNextId(id);
    const deleted_at = new Date().toISOString();
    const uid = await resolveUserId();

    if (notesTab === "journal") {
      cancelItemBroadcast(`journal:${id}`);
      const journal = journals.find((j) => j.entry_date === id);
      setJournals((prev) => prev.filter((j) => j.entry_date !== id));
      if (journal) {
        setTrash((prev) => [{ ...journal, deleted_at, isJournal: true }, ...prev]);
      }
      broadcastSync("item-trashed", { id, isJournal: true, deleted_at });
      setSelectedId(nextId);
      if (!nextId) setIsListVisible(true);

      const st = getJournalWriteState(id);
      st.deleted = true;
      st.pending = null;
      st.failed = false;
      st.failedPayload = null;
      const priorWrite = st.currentPromise;
      const priorLifecycle = st.lifecyclePromise;
      const op = (async () => {
        if (priorWrite) await priorWrite;
        if (priorLifecycle) await priorLifecycle;
        if (!uid) return;
        const { error } = await supabase
          .from("journal_entries")
          .update({ deleted_at })
          .eq("entry_date", id)
          .eq("user_id", uid);
        if (error) console.error("Error moving journal to trash:", error);
      })();
      st.lifecyclePromise = op.finally(() => {
        if (st.lifecyclePromise === op) st.lifecyclePromise = null;
      });
    } else {
      cancelItemBroadcast(`notes:${id}`);
      const note = notes.find((n) => n.id === id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      if (note) {
        setTrash((prev) => [{ ...note, deleted_at, isJournal: false }, ...prev]);
      }
      broadcastSync("item-trashed", { id, isJournal: false, deleted_at });
      setSelectedId(nextId);
      if (!nextId) setIsListVisible(true);

      const st = getNoteWriteState(id);
      st.deleted = true;
      st.pending = null;
      st.failed = false;
      st.failedPayload = null;
      const priorWrite = st.currentPromise;
      const priorLifecycle = st.lifecyclePromise;
      const op = (async () => {
        if (priorWrite) await priorWrite;
        if (priorLifecycle) await priorLifecycle;
        if (!uid || st.needsInsert) return;
        const { error } = await supabase
          .from("notes")
          .update({ deleted_at })
          .eq("id", id)
          .eq("user_id", uid);
        if (error) console.error("Error moving note to trash:", error);
      })();
      st.lifecyclePromise = op.finally(() => {
        if (st.lifecyclePromise === op) st.lifecyclePromise = null;
      });
    }
  };

  const restoreNote = async (item: any) => {
    clearTransitionTimers();
    setIsClosingMobile(false);
    const id = item.entry_date || item.id;
    setTrash((prev) => prev.filter((t) => (t.entry_date || t.id) !== id));
    const uid = await resolveUserId();

    if (item.isJournal) {
      setJournals((prev) =>
        [{ ...item, deleted_at: null }, ...prev].sort(
          (a, b) => new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime()
        )
      );
      broadcastSync("item-restored", { item: { ...item, deleted_at: null } });
      setSelectedId(null);
      setIsListVisible(true);

      const st = getJournalWriteState(id);
      const priorWrite = st.currentPromise;
      const priorLifecycle = st.lifecyclePromise;
      st.deleted = false;
      st.failed = false;
      st.failedPayload = null;
      const op = (async () => {
        if (priorWrite) await priorWrite;
        if (priorLifecycle) await priorLifecycle;
        if (!uid) return;
        const { error } = await supabase
          .from("journal_entries")
          .update({ deleted_at: null })
          .eq("entry_date", id)
          .eq("user_id", uid);
        if (error) console.error("Error restoring journal:", error);
      })();
      st.lifecyclePromise = op.finally(() => {
        if (st.lifecyclePromise === op) st.lifecyclePromise = null;
      });
    } else {
      setNotes((prev) =>
        [{ ...item, deleted_at: null }, ...prev].sort(
          (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
        )
      );
      broadcastSync("item-restored", { item: { ...item, deleted_at: null } });
      setSelectedId(null);
      setIsListVisible(true);

      const st = getNoteWriteState(id);
      const priorWrite = st.currentPromise;
      const priorLifecycle = st.lifecyclePromise;
      st.deleted = false;
      st.failed = false;
      st.failedPayload = null;
      const op = (async () => {
        if (priorWrite) await priorWrite;
        if (priorLifecycle) await priorLifecycle;
        if (!uid) return;
        if (st.needsInsert) {
          const { error } = await supabase.from("notes").upsert(
            {
              id,
              user_id: uid,
              title: item.title || "Untitled",
              content: item.content || "<p></p>",
              folder_id: item.folder_id ?? null,
              updated_at: item.updated_at || new Date().toISOString(),
              deleted_at: null,
            },
            { onConflict: "id" }
          );
          if (error) console.error("Error restoring new note:", error);
          else getNoteWriteState(id).needsInsert = false;
        } else {
          const { error } = await supabase
            .from("notes")
            .update({ deleted_at: null })
            .eq("id", id)
            .eq("user_id", uid);
          if (error) console.error("Error restoring note:", error);
        }
      })();
      st.lifecyclePromise = op.finally(() => {
        if (st.lifecyclePromise === op) st.lifecyclePromise = null;
      });
    }
  };

  const permanentlyDelete = (item: any) => {
    showConfirmDialog({
      title: "Permanent Deletion",
      message: "Are you sure you want to delete this permanently? It cannot be recovered.",
      isDestructive: true,
      onConfirm: async () => {
        clearTransitionTimers();
        setIsClosingMobile(false);
        const id = item.entry_date || item.id;
        const nextId = getNextId(id);
        const uid = await resolveUserId();

        setTrash((prev) => prev.filter((t) => (t.entry_date || t.id) !== id));
        broadcastSync("item-deleted", { id, isJournal: Boolean(item.isJournal) });
        setSelectedId(nextId);
        if (!nextId) setIsListVisible(true);

        if (item.isJournal) {
          cancelItemBroadcast(`journal:${id}`);
          const st = getJournalWriteState(id);
          st.deleted = true;
          st.pending = null;
          st.failed = false;
          st.failedPayload = null;
          const priorWrite = st.currentPromise;
          const priorLifecycle = st.lifecyclePromise;
          const op = (async () => {
            if (priorWrite) await priorWrite;
            if (priorLifecycle) await priorLifecycle;
            if (!uid) return;
            const { error } = await supabase
              .from("journal_entries")
              .delete()
              .eq("entry_date", id)
              .eq("user_id", uid);
            if (error) console.error("Error permanently deleting journal:", error);
          })();
          st.lifecyclePromise = op.finally(() => {
            if (st.lifecyclePromise === op) st.lifecyclePromise = null;
          });
        } else {
          cancelItemBroadcast(`notes:${id}`);
          const st = getNoteWriteState(id);
          st.deleted = true;
          st.pending = null;
          st.failed = false;
          st.failedPayload = null;
          const priorWrite = st.currentPromise;
          const priorLifecycle = st.lifecyclePromise;
          const op = (async () => {
            if (priorWrite) await priorWrite;
            if (priorLifecycle) await priorLifecycle;
            if (st.needsInsert) return;
            const { error } = await supabase.from("notes").delete().eq("id", id);
            if (error) console.error("Error permanently deleting note:", error);
          })();
          st.lifecyclePromise = op.finally(() => {
            if (st.lifecyclePromise === op) st.lifecyclePromise = null;
          });
        }
      },
    });
  };

  const emptyTrash = () => {
    showConfirmDialog({
      title: "Empty Trash",
      message: `Permanently delete all items in your ${notesTab} trash? This cannot be undone.`,
      isDestructive: true,
      onConfirm: async () => {
        clearTransitionTimers();
        setIsClosingMobile(false);
        const uid = await resolveUserId();

        if (notesTab === "journal") {
          const trashDates = trashRef.current.filter((t) => t.isJournal).map((t) => t.entry_date);
          const pendingOps: Promise<void>[] = [];
          trashDates.forEach((dateStr) => {
            cancelItemBroadcast(`journal:${dateStr}`);
            const st = getJournalWriteState(dateStr);
            st.deleted = true;
            st.pending = null;
            st.failed = false;
            st.failedPayload = null;
            if (st.currentPromise) pendingOps.push(st.currentPromise);
            if (st.lifecyclePromise) pendingOps.push(st.lifecyclePromise);
          });

          setTrash((prev) => prev.filter((t) => !t.isJournal));
          broadcastSync("trash-emptied", { isJournal: true });
          setSelectedId(null);
          setIsListVisible(true);

          if (pendingOps.length > 0) await Promise.all(pendingOps);
          if (uid) {
            const { error } = await supabase
              .from("journal_entries")
              .delete()
              .eq("user_id", uid)
              .not("deleted_at", "is", null);
            if (error) console.error("Error emptying journal trash:", error);
          }
        } else {
          const trashNoteIds = trashRef.current.filter((t) => !t.isJournal).map((t) => t.id);
          const pendingOps: Promise<void>[] = [];
          trashNoteIds.forEach((noteId) => {
            cancelItemBroadcast(`notes:${noteId}`);
            const st = getNoteWriteState(noteId);
            st.deleted = true;
            st.pending = null;
            st.failed = false;
            st.failedPayload = null;
            if (st.currentPromise) pendingOps.push(st.currentPromise);
            if (st.lifecyclePromise) pendingOps.push(st.lifecyclePromise);
          });

          setTrash((prev) => prev.filter((t) => t.isJournal));
          broadcastSync("trash-emptied", { isJournal: false });
          setSelectedId(null);
          setIsListVisible(true);

          if (pendingOps.length > 0) await Promise.all(pendingOps);
          if (uid) {
            const { error } = await supabase
              .from("notes")
              .delete()
              .eq("user_id", uid)
              .not("deleted_at", "is", null);
            if (error) console.error("Error emptying notes trash:", error);
          }
        }
      },
    });
  };

  const formatDateLabel = (dateStr: string) => {
    if (!dateStr) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const [y, m, d] = dateStr.split("-").map(Number);
      return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }
    return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  // Precompute plain text snippets once per data change to keep list transitions fast
  const plainTextMap = useMemo(() => {
    const map = new Map<string, string>();
    notes.forEach((n) => map.set(n.id, stripHtmlToPlain(n.content)));
    journals.forEach((j) => map.set(j.entry_date, stripHtmlToPlain(j.content)));
    trash.forEach((t) => map.set(`trash:${t.entry_date || t.id}`, stripHtmlToPlain(t.content)));
    return map;
  }, [notes, journals, trash]);

  const filteredItems = useMemo(() => {
    let list = isTrashOpen
      ? trash.filter((t) => t.isJournal === (notesTab === "journal"))
      : notesTab === "notes"
      ? notes
      : journals;

    if (!searchQuery.trim()) {
      if (notesTab === "notes" && !isTrashOpen) {
        list = list.filter((n) => (n.folder_id || null) === (selectedFolderId || null));
      }
      return list;
    }

    const q = searchQuery.toLowerCase();
    return list.filter((item) => {
      const isJournal = isTrashOpen ? item.isJournal : notesTab === "journal";
      const title = isJournal ? formatDateLabel(item.entry_date) : item.title;
      const mapKey = isTrashOpen ? `trash:${item.entry_date || item.id}` : item.entry_date || item.id;
      const plain = (plainTextMap.get(mapKey) || "").toLowerCase();
      return title?.toLowerCase().includes(q) || plain.includes(q);
    });
  }, [notes, journals, trash, notesTab, searchQuery, isTrashOpen, selectedFolderId, plainTextMap]);

  const currentFolders = useMemo(() => {
    if (notesTab !== "notes" || isTrashOpen || searchQuery.trim()) return [];
    return folders
      .filter((f) => (f.parent_id || null) === (selectedFolderId || null))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [folders, selectedFolderId, notesTab, isTrashOpen, searchQuery]);

  useEffect(() => {
    if (autoSelectPending && !loading && !isTrashOpen) {
      if (filteredItems.length > 0) {
        if (window.innerWidth >= 1024) {
          const firstItem = filteredItems[0];
          const firstId = firstItem.entry_date || firstItem.id;
          setSelectedId(firstId);
          setNoteToFocus(null);
        } else {
          setSelectedId(null);
          setNoteToFocus(null);
        }
      } else {
        setSelectedId(null);
      }
      setAutoSelectPending(false);
    }
  }, [autoSelectPending, loading, filteredItems, isTrashOpen, notesTab, setSelectedId]);

  const selectedItem = useMemo(() => {
    if (!selectedId) return null;
    if (isTrashOpen) return trash.find((t) => (t.entry_date || t.id) === selectedId);
    if (notesTab === "notes") return notes.find((n) => n.id === selectedId);
    return journals.find((j) => j.entry_date === selectedId);
  }, [selectedId, notesTab, notes, journals, trash, isTrashOpen]);

  // Recover if NotesPage mounts with an open item on mobile/tablet so editor never stays stuck in preview
  useEffect(() => {
    if (!isDesktopViewport && !isListVisible && selectedItem && !isEditorHydrated && !isClosingMobile && !hydrateTimerRef.current) {
      hydrateTimerRef.current = setTimeout(() => {
        hydrateTimerRef.current = null;
        setIsEditorHydrated(true);
      }, 50);
    }
  }, [isDesktopViewport, isListVisible, selectedItem, isEditorHydrated, isClosingMobile]);

  // Ensure restored folder/note still exists once server data arrives
  useEffect(() => {
    if (!hasFetchedServer || loading) return;

    if (notesTab === "notes" && !isTrashOpen && selectedFolderId) {
      if (!folders.some((f) => f.id === selectedFolderId)) {
        setSelectedFolderId(null);
      }
    }

    if (selectedId && !selectedItem) {
      setSelectedId(null);
      if (typeof window !== "undefined" && window.innerWidth < 1024) {
        setIsListVisible(true);
      } else if (!isTrashOpen) {
        setAutoSelectPending(true);
      }
    }
  }, [
    hasFetchedServer,
    loading,
    notesTab,
    isTrashOpen,
    selectedFolderId,
    folders,
    selectedId,
    selectedItem,
    setSelectedFolderId,
    setSelectedId,
    setIsListVisible,
  ]);

  const currentFolder = folders.find((f) => f.id === selectedFolderId);

  const getFolderPath = (folderId: string | null) => {
    if (!folderId) return [];
    const path = [];
    let curr = folders.find((f) => f.id === folderId);
    while (curr) {
      path.unshift(curr);
      curr = folders.find((f) => f.id === curr.parent_id);
    }
    return path;
  };

  const moveModalSubfolders = useMemo(() => {
    return folders
      .filter((f) => (f.parent_id || null) === (moveTargetFolderId || null))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [folders, moveTargetFolderId]);

  const renderCalendar = (isMobilePopover = false) => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const days = [];
    for (let i = 0; i < firstDay; i++) days.push(null);
    for (let i = 1; i <= daysInMonth; i++) days.push(new Date(year, month, i));

    return (
      <div
        ref={isMobilePopover ? null : desktopCalRef}
        className={`chronoa-calendar-container ${
          isMobilePopover
            ? "p-4 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-2xl shadow-xl z-50 w-[260px]"
            : "absolute top-12 right-0 mt-2 p-4 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-2xl shadow-xl z-50 w-[260px] animate-fade-up"
        }`}
      >
        <div className="flex justify-between items-center mb-4">
          <button onClick={() => setCalMonth(new Date(year, month - 1, 1))} className="p-1 text-[#888] hover:text-[#c2956e]">
            <ChevronLeft size={16} />
          </button>
          <span className="text-sm font-bold text-[#3d3b33] dark:text-[#f0f0f0] uppercase tracking-widest">
            {calMonth.toLocaleString("default", { month: "short" })} {year}
          </span>
          <button onClick={() => setCalMonth(new Date(year, month + 1, 1))} className="p-1 text-[#888] hover:text-[#c2956e]">
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center mb-2">
          {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
            <span key={i} className="text-[9px] font-bold text-[#b0ad9a]">
              {d}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map((d, i) => {
            if (!d) return <div key={i} />;
            const dateStr = getLocalYYYYMMDD(d);
            const isFuture = dateStr > getLocalYYYYMMDD(new Date());
            const hasEntry = journals.some((j) => j.entry_date === dateStr);
            const isToday = dateStr === getLocalYYYYMMDD(new Date());

            return (
              <button
                key={i}
                onClick={() => !isFuture && createJournalForDate(dateStr)}
                disabled={isFuture}
                className={`relative flex items-center justify-center h-8 rounded-lg text-xs font-medium transition-colors 
                  ${isFuture ? "opacity-30 cursor-not-allowed text-[#b0ad9a] dark:text-[#555]" : "hover:bg-[#c2956e]/10 hover:text-[#c2956e]"}
                  ${isToday ? "bg-[#c2956e] text-white" : isFuture ? "" : "text-[#3d3b33] dark:text-[#e0e0e0]"}
                `}
              >
                {d.getDate()}
                {hasEntry && !isToday && <div className="absolute bottom-1 w-1 h-1 bg-[#c2956e] rounded-full" />}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderEditorHeader = (isMobile: boolean = false) => (
    <div className="flex flex-col gap-2 relative w-full no-editor-focus cursor-default">
      <div className="flex flex-row items-center justify-between gap-3 w-full">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          {isMobile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleCloseMobileEditor();
              }}
              className="flex items-center justify-center p-2.5 bg-[#f7f5f0] dark:bg-[#1a1a1a] text-[#888] rounded-xl border border-[#e0ddd5] dark:border-[#333] md:hover:text-[#3d3b33] md:dark:hover:text-[#f0f0f0] transition-all shadow-sm shrink-0 cursor-pointer"
            >
              <ArrowLeft size={18} />
            </button>
          )}
          <div className="flex-1 min-w-0">
            {(!isTrashOpen && notesTab === "journal") || selectedItem?.isJournal ? (
              <div
                className="space-y-0.5 cursor-pointer hover:opacity-80 transition-opacity"
                onClick={() => {
                  document.getElementById("notes-scroll-container")?.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#c2956e]">Daily Entry</p>
                <h1 className="text-2xl lg:text-4xl text-[#3d3b33] dark:text-white font-serif leading-tight truncate lg:whitespace-normal">
                  {formatDateLabel(selectedItem?.entry_date || "")}
                </h1>
              </div>
            ) : (
              <input
                data-note-title-input="true"
                value={editTitle}
                onChange={(e) => {
                  const nextTitle = e.target.value;
                  setEditTitle(nextTitle);
                  commitNoteTitle(nextTitle, selectedId);
                }}
                onBlur={(e) => {
                  const targetId = selectedId;
                  if (!targetId) return;
                  const trimmed = e.currentTarget.value.trim() || "Untitled";
                  if (selectedIdRef.current === targetId) {
                    setEditTitle(trimmed);
                  }
                  commitNoteTitle(e.currentTarget.value, targetId);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (selectedId) {
                      const trimmed = e.currentTarget.value.trim() || "Untitled";
                      setEditTitle(trimmed);
                      commitNoteTitle(e.currentTarget.value, selectedId);
                    }
                    e.currentTarget.blur();
                    window.dispatchEvent(new CustomEvent("focus-editor"));
                  }
                }}
                disabled={isTrashOpen}
                placeholder="Title..."
                spellCheck={false}
                onTouchStart={(e) => {
                  if (e.touches.length === 1) {
                    titleTouchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                  }
                }}
                onTouchEnd={(e) => {
                  const start = titleTouchStartRef.current;
                  titleTouchStartRef.current = null;
                  if (!start || isTrashOpen || e.changedTouches.length !== 1) return;
                  const t = e.changedTouches[0];
                  if (Math.abs(t.clientX - start.x) < 10 && Math.abs(t.clientY - start.y) < 10) {
                    if (document.activeElement !== e.currentTarget) {
                      e.currentTarget.focus();
                    }
                  }
                }}
                className="select-text text-2xl lg:text-4xl text-[#3d3b33] dark:text-white font-serif leading-tight bg-transparent outline-none w-full placeholder:text-[#e0ddd5] dark:placeholder:text-[#2a2a2a] transition-all truncate lg:whitespace-normal"
              />
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isTrashOpen && notesTab === "notes" && !selectedItem?.isJournal && (
            <button
              type="button"
              data-tooltip-id="global-tooltip"
              data-tooltip-content="Move Note"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                (document.activeElement as HTMLElement)?.blur();
                setMoveTargetFolderId(selectedItem?.folder_id || null);
                setIsMoveModalOpen(true);
              }}
              className="w-9 h-9 lg:w-10 lg:h-10 text-[#b0ad9a] md:hover:text-[#c2956e] md:hover:bg-[#c2956e]/10 md:dark:hover:bg-[#b0855f]/20 rounded-full transition-all flex items-center justify-center bg-transparent outline-none mr-1 cursor-pointer"
            >
              <FolderInput size={18} />
            </button>
          )}

          {!isTrashOpen ? (
            <button
              type="button"
              data-tooltip-id="global-tooltip"
              data-tooltip-content="Move to Trash"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                (document.activeElement as HTMLElement)?.blur();
                moveToTrash(selectedItem?.entry_date || selectedItem?.id);
              }}
              className="w-9 h-9 lg:w-10 lg:h-10 text-[#b0ad9a] md:hover:text-red-500 md:hover:bg-red-50 md:dark:hover:bg-red-900/20 rounded-full transition-all flex items-center justify-center bg-transparent outline-none cursor-pointer"
            >
              <Trash2 size={18} />
            </button>
          ) : (
            <>
              <button
                type="button"
                data-tooltip-id="global-tooltip"
                data-tooltip-content="Restore"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  (document.activeElement as HTMLElement)?.blur();
                  restoreNote(selectedItem);
                }}
                className="w-9 h-9 lg:w-10 lg:h-10 text-[#7ca982] md:hover:bg-[#7ca982]/10 rounded-full transition-all flex items-center justify-center bg-transparent outline-none cursor-pointer"
              >
                <RotateCcw size={18} />
              </button>
              <button
                type="button"
                data-tooltip-id="global-tooltip"
                data-tooltip-content="Delete Permanently"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  (document.activeElement as HTMLElement)?.blur();
                  permanentlyDelete(selectedItem);
                }}
                className="w-9 h-9 lg:w-10 lg:h-10 text-red-500 md:hover:bg-red-50 md:dark:hover:bg-red-900/20 rounded-full transition-all flex items-center justify-center bg-transparent outline-none cursor-pointer"
              >
                <Trash2 size={18} />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );

  const emptyTitle = notesTab === "notes" ? "Create a new note" : "Select a journal entry";
  const emptyDesc =
    notesTab === "notes"
      ? "Tap the + icon to capture your thoughts."
      : "Tap the calendar icon to add an entry for a specific date.";

  const activeItemType: "notes" | "journal" =
    (!isTrashOpen && notesTab === "journal") || selectedItem?.isJournal ? "journal" : "notes";
  const editorKey = `${isTrashOpen ? "trash" : notesTab}-${selectedId}`;

  return (
    <div className="relative flex h-full w-full bg-[#f7f5f0] dark:bg-[#121212] overflow-hidden">
      {/* SIDEBAR LIBRARY VIEW */}
      <aside
        className={`
        flex-shrink-0 flex flex-col bg-[#f7f5f0] dark:bg-[#121212] z-30 overflow-hidden
        max-lg:transition-[transform,opacity] max-lg:duration-[320ms] max-lg:ease-[cubic-bezier(0.32,0.72,0,1)] max-lg:will-change-transform
        lg:transition-[width,opacity] lg:duration-300 lg:ease-in-out
        ${isEditorFullscreen ? "w-0 border-none opacity-0" : "w-full lg:w-[350px] lg:border-r lg:border-[#e0ddd5] lg:dark:border-[#2a2a2a]"}
        ${isListVisible ? "translate-x-0 opacity-100" : "max-lg:-translate-x-12 max-lg:opacity-70 max-lg:pointer-events-none lg:translate-x-0"}
      `}
      >
        <div className="w-full lg:w-[350px] flex flex-col h-full shrink-0">
          <div className="p-4 md:p-8 lg:px-10 lg:pt-10 lg:pb-4 pb-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div
                className="flex items-center gap-2.5 text-[#3d3b33] dark:text-[#f0f0f0] cursor-pointer hover:opacity-80 transition-opacity min-w-0"
                onClick={() => {
                  if (!isTrashOpen) {
                    resetTabToMain(notesTab as Tab);
                  } else {
                    document.getElementById("notes-library-scroll-container")?.scrollTo({ top: 0, behavior: "smooth" });
                  }
                }}
              >
                {isTrashOpen && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      clearTransitionTimers();
                      setIsClosingMobile(false);
                      setIsTrashOpen(false);
                      setTrashSelectedId(null);
                      setTrashListVisible(true);
                      setNoteToFocus(null);
                      const targetId = notesTab === "notes" ? notesSelectedId : journalSelectedId;
                      setAutoSelectPending(!targetId);
                      setShowCalendar(false);
                    }}
                    className="flex items-center justify-center p-2.5 md:p-3 bg-white dark:bg-[#1a1a1a] text-[#888] rounded-xl border border-[#e0ddd5] dark:border-[#333] md:hover:text-[#3d3b33] md:dark:hover:text-[#f0f0f0] transition-all shadow-sm mr-1 shrink-0 cursor-pointer"
                  >
                    <ArrowLeft size={18} />
                  </button>
                )}
                {!isTrashOpen && <Library size={20} className="text-[#c2956e] shrink-0" />}
                {isTrashOpen && <Trash2 size={24} className="text-[#c2956e] shrink-0" />}

                <h1 className="text-2xl md:text-4xl font-serif font-medium tracking-tight truncate max-w-[200px] md:max-w-[300px]">
                  {isTrashOpen ? "Trash" : "Library"}
                </h1>
              </div>

              <div className="flex items-center gap-1.5 md:gap-2 shrink-0 relative">
                {!isTrashOpen && notesTab === "notes" && (
                  <>
                    <button
                      onClick={() => {
                        clearTransitionTimers();
                        setIsClosingMobile(false);
                        setIsTrashOpen(true);
                        setTrashSelectedId(null);
                        setTrashListVisible(true);
                        setNoteToFocus(null);
                        setShowCalendar(false);
                      }}
                      data-tooltip-id="global-tooltip"
                      data-tooltip-content="Open Trash"
                      className="w-10 h-10 flex shrink-0 items-center justify-center rounded-full transition-all text-[#888] md:hover:text-red-400 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] shadow-sm cursor-pointer"
                    >
                      <Trash2 size={16} />
                    </button>
                    <button
                      onClick={createNote}
                      data-tooltip-id="global-tooltip"
                      data-tooltip-content="New Note"
                      className="hidden lg:flex w-10 h-10 items-center justify-center bg-[#c2956e] text-white dark:bg-[#b0855f] rounded-full md:hover:scale-105 transition-all shadow-lg shrink-0 cursor-pointer"
                    >
                      <Plus size={18} />
                    </button>
                  </>
                )}

                {!isTrashOpen && notesTab === "journal" && (
                  <>
                    <button
                      onClick={() => {
                        clearTransitionTimers();
                        setIsClosingMobile(false);
                        setIsTrashOpen(true);
                        setTrashSelectedId(null);
                        setTrashListVisible(true);
                        setNoteToFocus(null);
                        setShowCalendar(false);
                      }}
                      data-tooltip-id="global-tooltip"
                      data-tooltip-content="Open Trash"
                      className="w-10 h-10 flex shrink-0 items-center justify-center rounded-full transition-all text-[#888] md:hover:text-red-400 bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] shadow-sm cursor-pointer"
                    >
                      <Trash2 size={16} />
                    </button>
                    <button
                      onClick={() => setShowCalendar(!showCalendar)}
                      data-tooltip-id="global-tooltip"
                      data-tooltip-content="Calendar"
                      className="desktop-cal-toggle hidden lg:flex w-10 h-10 items-center justify-center bg-[#c2956e] text-white dark:bg-[#b0855f] rounded-full md:hover:scale-105 transition-all shadow-lg cursor-pointer"
                    >
                      {showCalendar ? <X size={16} /> : <CalendarDays size={16} />}
                    </button>
                    {showCalendar && <div className="hidden lg:block relative">{renderCalendar(false)}</div>}
                  </>
                )}

                {isTrashOpen && (
                  <button
                    onClick={emptyTrash}
                    data-tooltip-id="global-tooltip"
                    data-tooltip-content={`Empty ${notesTab} Trash`}
                    className="w-10 h-10 flex items-center justify-center rounded-full transition-all bg-red-50 dark:bg-red-900/10 text-red-500 hover:bg-red-500 hover:text-white shadow-sm shrink-0 border border-transparent md:border-red-100 dark:border-red-900/30 cursor-pointer"
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-3">
              <div className="relative">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-[#b0ad9a]" size={16} />
                <input
                  type="text"
                  placeholder={`Search ${isTrashOpen ? "trash" : "library"}...`}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  spellCheck={false}
                  className="w-full bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-xl pl-11 pr-4 py-3 text-sm outline-none focus:border-[#c2956e] dark:focus:border-[#b0855f] transition-all shadow-sm"
                />
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex bg-[#ebe8e2]/50 dark:bg-[#1a1a1a] p-1.5 rounded-[1.25rem] border border-[#e0ddd5] dark:border-[#333] shadow-inner">
                  {TABS.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      onClick={() => handleTabChange(id)}
                      className={`flex-1 flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all cursor-pointer ${
                        notesTab === id
                          ? "bg-white dark:bg-[#2a2a2a] text-[#c2956e] dark:text-[#d1a784] shadow-sm"
                          : "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white"
                      }`}
                    >
                      <Icon size={14} /> <span>{label}</span>
                    </button>
                  ))}
                </div>

                {notesTab === "notes" && !isTrashOpen && selectedFolderId && (
                  <div className="flex items-center gap-2 mt-1 overflow-x-auto no-scrollbar pb-1">
                    <button
                      onClick={() => setSelectedFolderId(currentFolder?.parent_id || null)}
                      className="flex items-center justify-center p-2 bg-white dark:bg-[#1a1a1a] text-[#888] rounded-xl border border-[#e0ddd5] dark:border-[#333] hover:text-[#3d3b33] dark:hover:text-[#f0f0f0] transition-all shadow-sm shrink-0 cursor-pointer"
                    >
                      <ArrowLeft size={16} />
                    </button>
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#888] whitespace-nowrap bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] px-3 py-2.5 rounded-xl shadow-sm flex-1 min-w-0">
                      <button
                        onClick={() => setSelectedFolderId(null)}
                        className="hover:text-[#c2956e] transition-colors shrink-0 cursor-pointer"
                      >
                        Library
                      </button>
                      {getFolderPath(selectedFolderId).map((f) => (
                        <React.Fragment key={f.id}>
                          <ChevronRight size={14} className="text-[#b0ad9a] shrink-0" />
                          <button
                            onClick={() => setSelectedFolderId(f.id)}
                            className={`hover:text-[#c2956e] transition-colors truncate max-w-[100px] md:max-w-[150px] shrink-0 cursor-pointer ${
                              selectedFolderId === f.id ? "text-[#3d3b33] dark:text-white" : ""
                            }`}
                          >
                            {f.name}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div
            id="notes-library-scroll-container"
            onScroll={(e) => {
              libScrollTopRef.current = e.currentTarget.scrollTop;
            }}
            className="flex-1 overflow-y-auto no-scrollbar px-4 pb-4 md:px-8 lg:px-10 lg:pl-8 scroll-smooth"
          >
            {loading && notes.length === 0 && journals.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-3 opacity-40">
                <Sparkles className="animate-pulse text-[#c2956e]" />
                <span className="text-[10px] font-bold uppercase tracking-widest">Opening Library...</span>
              </div>
            ) : (
              <>
                {notesTab === "notes" && !isTrashOpen && !searchQuery && (
                  <>
                    <div className="flex items-center justify-between mb-2 px-1 mt-1">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-[#b0ad9a] dark:text-[#7a7a7a]">
                        {currentFolder ? "Subfolders" : "Folders"}
                      </span>
                      <button
                        onClick={createFolder}
                        className="hidden md:flex text-[#b0ad9a] hover:text-[#c2956e] transition-colors p-1 cursor-pointer"
                        data-tooltip-id="global-tooltip"
                        data-tooltip-content="New Folder"
                      >
                        <Plus size={14} strokeWidth={2.5} />
                      </button>
                    </div>

                    {currentFolders.length > 0 &&
                      currentFolders.map((folder) => (
                        <div
                          key={folder.id}
                          onClick={() => setSelectedFolderId(folder.id)}
                          className="group flex items-center justify-between p-3.5 mb-2 rounded-2xl bg-white dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] md:hover:border-[#c2956e]/40 shadow-sm transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-[#c2956e]/10 text-[#c2956e] dark:bg-[#b0855f]/20 dark:text-[#d1a784] flex items-center justify-center shrink-0">
                              <Folder size={18} />
                            </div>
                            <span className="font-semibold text-[14px] text-[#3d3b33] dark:text-[#f0f0f0] truncate">
                              {folder.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                renameFolder(folder);
                              }}
                              className="p-1.5 text-[#b0ad9a] md:hover:text-[#c2956e] transition-colors cursor-pointer"
                              data-tooltip-id="global-tooltip"
                              data-tooltip-content="Rename Folder"
                            >
                              <Edit3 size={15} />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteFolder(folder.id);
                              }}
                              className="p-1.5 text-[#b0ad9a] md:hover:text-red-500 transition-colors cursor-pointer"
                              data-tooltip-id="global-tooltip"
                              data-tooltip-content="Delete Folder"
                            >
                              <Trash2 size={15} />
                            </button>
                            <ChevronRight size={16} className="text-[#b0ad9a] ml-0.5 opacity-50 group-hover:opacity-100" />
                          </div>
                        </div>
                      ))}

                    <div className="flex items-center justify-between mb-2 px-1 mt-4">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-[#b0ad9a] dark:text-[#7a7a7a]">
                        Notes
                      </span>
                    </div>
                  </>
                )}

                {filteredItems.length > 0 ? (
                  <div className="space-y-3">
                    {filteredItems.map((item) => {
                      const isJournal = isTrashOpen ? item.isJournal : notesTab === "journal";
                      const id = item.entry_date || item.id;
                      const isSelected = selectedId === id && !isClosingMobile;
                      const title = isJournal ? formatDateLabel(item.entry_date) : item.title || "Untitled";
                      const mapKey = isTrashOpen ? `trash:${id}` : id;
                      const plain = plainTextMap.get(mapKey) || "";
                      const daysLeft = isTrashOpen
                        ? Math.ceil(30 - (Date.now() - new Date(item.deleted_at).getTime()) / (1000 * 60 * 60 * 24))
                        : 0;

                      return (
                        <button
                          key={id}
                          onClick={() => handleSelectItem(id)}
                          className={`w-full text-left p-4 rounded-2xl transition-colors duration-200 lg:transition-all border relative group overflow-hidden cursor-pointer ${
                            isSelected
                              ? "bg-white dark:bg-[#1e1e1e] border-[#e0ddd5] dark:border-[#222] lg:border-[#c2956e]/40 lg:dark:border-[#b0855f]/50 shadow-sm lg:shadow-md lg:translate-x-1"
                              : "bg-[#fdfbf7] dark:bg-[#161616] border-[#f0ede8] dark:border-[#222] md:hover:border-[#c2956e]/20 md:dark:hover:border-[#b0855f]/20 md:hover:shadow-sm"
                          }`}
                        >
                          {isSelected && <div className="hidden lg:block absolute left-0 top-0 bottom-0 w-1 bg-[#c2956e]" />}
                          <div className="flex justify-between items-baseline mb-1 gap-3">
                            <span
                              className={`font-semibold text-[14px] truncate ${
                                isSelected ? "text-[#c2956e] dark:text-[#d1a784]" : "text-[#3d3b33] dark:text-[#f0f0f0]"
                              }`}
                            >
                              {title}
                            </span>
                            <span className="text-[9px] font-bold text-[#b0ad9a] dark:text-[#555] uppercase tracking-widest shrink-0">
                              {formatDateLabel(item.updated_at || item.entry_date)}
                            </span>
                          </div>
                          <div className="text-[11px] leading-relaxed line-clamp-2 text-[#888] dark:text-[#888]">
                            {isTrashOpen && (
                              <span className="text-red-500 font-bold block mb-1 text-[9px] uppercase tracking-tighter">
                                Deletes in {daysLeft} days
                              </span>
                            )}
                            <Snippet plain={plain} query={searchQuery} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-20 text-center text-[#b0ad9a] dark:text-[#555] italic text-xs">
                    {searchQuery
                      ? "No records match your search."
                      : notesTab === "notes" && !isTrashOpen
                      ? "No notes here."
                      : "No records found."}
                  </div>
                )}

                <div className="h-28 lg:h-0 w-full shrink-0 pointer-events-none" />
              </>
            )}
          </div>
        </div>
      </aside>

      {/* MAIN CONTENT VIEW */}
      <main
        ref={mainRef}
        onTransitionEnd={(e) => {
          if (e.target !== e.currentTarget || e.propertyName !== "transform") return;
          if (!isListVisible) {
            if (hydrateTimerRef.current) {
              clearTimeout(hydrateTimerRef.current);
              hydrateTimerRef.current = null;
            }
            setIsEditorHydrated(true);
          } else if (isClosingMobile) {
            if (closeTimerRef.current) {
              clearTimeout(closeTimerRef.current);
              closeTimerRef.current = null;
            }
            setSelectedId(null);
            setIsClosingMobile(false);
            setIsEditorHydrated(false);
            setNoteToFocus(null);
          }
        }}
        className={`
        cursor-text select-text
        flex-1 flex flex-col bg-white dark:bg-[#121212] z-40
        max-lg:transition-transform max-lg:duration-[320ms] max-lg:ease-[cubic-bezier(0.32,0.72,0,1)] max-lg:will-change-transform
        max-md:fixed max-md:inset-0 md:max-lg:absolute md:max-lg:inset-0
        lg:static lg:translate-x-0
        ${isListVisible && !isEditorFullscreen ? "max-lg:translate-x-full max-lg:pointer-events-none" : "max-lg:translate-x-0"}
      `}
      >
        {selectedItem ? (
          <div ref={setMobileToolbarContainer} className="flex-1 flex flex-col w-full overflow-hidden relative">
            {/* MOBILE FIXED HEADER */}
            <div
              id="notes-mobile-header"
              className={`lg:hidden absolute top-0 left-0 right-0 z-50 px-4 sm:px-6 pt-[calc(0.75rem+max(1rem,env(safe-area-inset-top)))] pb-3 ${
                isScrolled && !isClosingMobile
                  ? "bg-white/[0.96] dark:bg-[#121212]/[0.96] backdrop-blur-md border-b border-[#e0ddd5] dark:border-[#2a2a2a] shadow-sm"
                  : "bg-white dark:bg-[#121212] border-b border-transparent"
              }`}
            >
              {renderEditorHeader(true)}
            </div>

            <div
              id="notes-scroll-container"
              className="flex-1 overflow-y-auto overflow-x-hidden no-scrollbar w-full relative flex flex-col cursor-text select-text"
              onScroll={(e) => setIsScrolled(e.currentTarget.scrollTop > 10)}
              onTouchStart={(e) => {
                if (isTrashOpen || e.touches.length !== 1) {
                  scrollContainerTouchRef.current = null;
                  return;
                }
                const target = e.target as HTMLElement;
                if (
                  target.closest(".chronoa-editor-root") ||
                  target.closest("button, a, input, textarea, .no-editor-focus")
                ) {
                  scrollContainerTouchRef.current = null;
                  return;
                }
                scrollContainerTouchRef.current = {
                  x: e.touches[0].clientX,
                  y: e.touches[0].clientY,
                  time: Date.now(),
                };
              }}
              onTouchEnd={(e) => {
                const start = scrollContainerTouchRef.current;
                scrollContainerTouchRef.current = null;
                if (!start || isTrashOpen || e.changedTouches.length !== 1) return;

                const target = e.target as HTMLElement;
                if (
                  target.closest(".chronoa-editor-root") ||
                  target.closest("button, a, input, textarea, .no-editor-focus")
                ) {
                  return;
                }

                const t = e.changedTouches[0];
                if (
                  Math.abs(t.clientX - start.x) < 10 &&
                  Math.abs(t.clientY - start.y) < 10 &&
                  Date.now() - start.time < 450
                ) {
                  e.preventDefault();
                  window.dispatchEvent(new CustomEvent("chronoa-focus-editor-tap"));
                }
              }}
              onClick={(e) => {
                const selection = window.getSelection();
                if (selection && selection.toString().length > 0) {
                  return;
                }

                const target = e.target as HTMLElement;

                if (
                  target.isContentEditable ||
                  target.closest('[contenteditable="true"]') ||
                  target.closest(".ProseMirror") ||
                  target.closest(".tiptap")
                ) {
                  return;
                }

                if (
                  !target.closest("button") &&
                  !target.closest("a") &&
                  !target.closest("input") &&
                  !target.closest(".no-editor-focus")
                ) {
                  const isTouch =
                    typeof window !== "undefined" && ("ontouchstart" in window || navigator.maxTouchPoints > 0);

                  if (!isTouch) {
                    window.dispatchEvent(new CustomEvent("focus-editor"));
                  }
                }
              }}
            >
              {/* Spacer to clear the absolute mobile header */}
              <div className="lg:hidden w-full h-[calc(4.5rem+max(1rem,env(safe-area-inset-top)))] shrink-0 pointer-events-none" />

              <div className="max-w-[1000px] mx-auto px-5 sm:px-6 lg:px-12 pt-2 lg:pt-10 pb-[calc(1.5rem+72px+env(safe-area-inset-bottom))] lg:pb-10 w-full flex-1 flex flex-col">
                {/* DESKTOP SCROLLING HEADER */}
                <div className="hidden lg:block mb-8 shrink-0">{renderEditorHeader(false)}</div>

                <div className="relative flex-1 flex flex-col">
                  <DistractionFreeEditor
                    key={editorKey}
                    editorStateKey={!isTrashOpen ? editorKey : undefined}
                    syncItemId={selectedItem.entry_date || selectedItem.id}
                    initialContent={selectedItem.content || "<p></p>"}
                    isEditable={!isTrashOpen}
                    onSave={(html, targetType) =>
                      saveContent(html, selectedItem.entry_date || selectedItem.id, targetType || activeItemType)
                    }
                    noteType={activeItemType}
                    entryDate={selectedItem.entry_date}
                    shouldFocusOnMount={noteToFocus === (selectedItem.entry_date || selectedItem.id)}
                    deferMount={!isDesktopViewport && !isEditorHydrated}
                    isClosingMobile={isClosingMobile}
                    mobileToolbarContainer={mobileToolbarContainer}
                    onRequestImmediateHydrate={() => {
                      if (hydrateTimerRef.current) {
                        clearTimeout(hydrateTimerRef.current);
                        hydrateTimerRef.current = null;
                      }
                      setIsEditorHydrated(true);
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-12 text-center select-none bg-white dark:bg-[#121212]">
            <div className="w-16 h-16 bg-[#f7f5f0] dark:bg-[#1a1a1a] rounded-2xl flex items-center justify-center border border-[#e0ddd5] dark:border-[#333] mb-6">
              {notesTab === "notes" ? (
                <FileText size={24} strokeWidth={1.5} className="text-[#c2956e] opacity-40" />
              ) : (
                <BookOpen size={24} strokeWidth={1.5} className="text-[#c2956e] opacity-40" />
              )}
            </div>
            <h2 className="text-lg font-medium text-[#3d3b33] dark:text-[#f0f0f0]">{emptyTitle}</h2>
            <p className="text-xs text-[#b0ad9a] dark:text-[#555] mt-1">{emptyDesc}</p>
          </div>
        )}
      </main>

      {/* Move Note Modal */}
      {isMoveModalOpen && (
        <div
          className="fixed inset-0 z-[600] flex items-center justify-center px-4 bg-black/40 dark:bg-black/60 backdrop-blur-sm animate-fade-in"
          onClick={() => setIsMoveModalOpen(false)}
        >
          <div
            className="bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#333] rounded-[2.5rem] w-full max-w-md shadow-2xl flex flex-col overflow-hidden max-h-[85vh] animate-fade-up"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-6 py-6 border-b border-[#e0ddd5] dark:border-[#2a2a2a] flex justify-between items-center bg-white dark:bg-[#1e1e1e] shrink-0">
              <h3 className="text-2xl font-serif text-[#3d3b33] dark:text-[#f0f0f0] font-medium tracking-tight">Move Note</h3>
              <button
                type="button"
                onClick={() => setIsMoveModalOpen(false)}
                className="p-2 text-[#888] hover:text-[#3d3b33] dark:hover:text-white bg-[#f0ede8] dark:bg-[#252525] hover:bg-[#e0ddd5] dark:hover:bg-[#333] rounded-full transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </header>

            <div className="p-6 md:p-8 overflow-y-auto no-scrollbar flex-1 space-y-5 bg-[#f7f5f0] dark:bg-[#121212]">
              <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-[#888]">
                <button
                  type="button"
                  onClick={() => setMoveTargetFolderId(null)}
                  className={`hover:text-[#c2956e] transition-colors cursor-pointer ${
                    moveTargetFolderId === null ? "text-[#3d3b33] dark:text-white" : ""
                  }`}
                >
                  Library
                </button>
                {getFolderPath(moveTargetFolderId).map((f) => (
                  <React.Fragment key={f.id}>
                    <ChevronRight size={14} className="text-[#b0ad9a]" />
                    <button
                      type="button"
                      onClick={() => setMoveTargetFolderId(f.id)}
                      className={`hover:text-[#c2956e] transition-colors truncate max-w-[120px] cursor-pointer ${
                        moveTargetFolderId === f.id ? "text-[#3d3b33] dark:text-white" : ""
                      }`}
                    >
                      {f.name}
                    </button>
                  </React.Fragment>
                ))}
              </div>

              <div className="border border-[#e0ddd5] dark:border-[#333] rounded-2xl bg-white dark:bg-[#1a1a1a] overflow-hidden shadow-sm">
                {moveModalSubfolders.length > 0 ? (
                  moveModalSubfolders.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setMoveTargetFolderId(f.id)}
                      className="w-full text-left flex items-center gap-3 p-3.5 border-b border-[#e0ddd5] dark:border-[#333] last:border-b-0 hover:bg-[#fdfbf7] dark:hover:bg-[#2a2a2a] cursor-pointer transition-colors group"
                    >
                      <div className="w-8 h-8 rounded-xl bg-[#c2956e]/10 text-[#c2956e] flex items-center justify-center shrink-0">
                        <Folder size={16} />
                      </div>
                      <span className="text-[14px] font-medium text-[#3d3b33] dark:text-white truncate">{f.name}</span>
                      <ChevronRight size={16} className="ml-auto text-[#b0ad9a] opacity-50 group-hover:opacity-100 transition-opacity" />
                    </button>
                  ))
                ) : (
                  <div className="p-6 text-center text-xs text-[#b0ad9a] italic">No subfolders here.</div>
                )}
              </div>
            </div>

            <footer className="px-6 py-5 border-t border-[#e0ddd5] dark:border-[#2a2a2a] bg-white dark:bg-[#1e1e1e] flex justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsMoveModalOpen(false)}
                className="px-5 py-2.5 rounded-xl text-[11px] font-bold uppercase tracking-widest text-[#888] hover:text-[#3d3b33] dark:hover:text-white transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  moveToFolder(selectedId!, moveTargetFolderId);
                  setIsMoveModalOpen(false);
                }}
                className="px-6 py-2.5 rounded-xl text-[11px] font-bold uppercase tracking-widest text-white bg-[#c2956e] hover:bg-[#b0855f] transition-all shadow-md hover:shadow-lg hover:-translate-y-0.5 cursor-pointer"
              >
                Move Here
              </button>
            </footer>
          </div>
        </div>
      )}

      {!isTrashOpen && (
        <div
          className={`lg:hidden fixed bottom-[calc(110px+env(safe-area-inset-bottom))] md:bottom-8 right-6 z-[35] flex flex-col items-end gap-3 transition-[opacity,transform] duration-200 ease-out ${
            isListVisible ? "opacity-100 scale-100" : "opacity-0 scale-90 pointer-events-none"
          }`}
        >
          {showCalendar && notesTab === "journal" && isListVisible && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowCalendar(false)} />
              <div className="relative z-50 mb-1 animate-fade-up origin-bottom-right">{renderCalendar(true)}</div>
            </>
          )}
          {notesTab === "notes" && (
            <button
              onClick={createFolder}
              className="relative z-50 w-12 h-12 bg-white dark:bg-[#252525] border border-[#e0ddd5] dark:border-[#333] text-[#888] rounded-full shadow-lg flex items-center justify-center active:scale-95 transition-all cursor-pointer"
            >
              <FolderPlus size={20} />
            </button>
          )}
          <button
            onClick={() => {
              if (notesTab === "notes") createNote();
              else setShowCalendar(!showCalendar);
            }}
            className="mobile-cal-toggle relative z-50 w-14 h-14 bg-[#c2956e] text-white rounded-full shadow-xl flex items-center justify-center md:hover:scale-105 active:scale-95 transition-all cursor-pointer"
          >
            {notesTab === "notes" ? (
              <Plus size={24} strokeWidth={2.5} />
            ) : showCalendar ? (
              <X size={22} />
            ) : (
              <CalendarDays size={22} />
            )}
          </button>
        </div>
      )}
    </div>
  );
}