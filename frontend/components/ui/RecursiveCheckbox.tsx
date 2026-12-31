// frontend/components/ui/RecursiveCheckbox.tsx
"use client";

import { useRef, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Task } from "@/types/app.types";
import {
  Plus,
  Trash2,
  Check,
  Timer,
  Hourglass,
  ChevronRight,
  ChevronLeft,
  MoreVertical,
  ArrowUp,
  ArrowDown,
  Infinity as InfinityIcon,
  RotateCcw,
  Clock,
  GripVertical,
  CornerDownRight,
  CalendarDays,
  ChevronsUpDown,
  ChevronsDownUp,
} from "lucide-react";
import { useUiStore } from "@/store/uiStore";
import { useTimerStore } from "@/store/timerStore";

import { useSortable, SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { motion, AnimatePresence } from "framer-motion";

interface Props {
  task: Task;
  isEditMode: boolean;
  viewMode: "focus" | "archive" | "trash";
  allTasks: Task[];
  isFlatList?: boolean;
  onUpdate: (id: string, updates: Partial<Task>) => void;
  onDelete: (id: string, isPermanent: boolean) => void;
  onRestore: (id: string, mode: "from_trash" | "from_archive") => void;
  onAdd: (parentId: string | null, relativeToTask?: Task) => void;
  onIndent: (task: Task) => void;
  onUnindent: (task: Task) => void;
  onMoveUp: (task: Task) => void;
  onMoveDown: (task: Task) => void;
  onToggleCollapseAll?: (task: Task, collapsed: boolean) => void;
  depth?: number;
  newTaskId: string | null;
  setNewTaskId: (id: string | null) => void;
  searchQuery?: string;
  isSandbox?: boolean;
}

type CaretDocument = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
};

const URL_REGEX = /(https?:\/\/[^\s]+)/gi;
const SINGLE_URL_REGEX = /^https?:\/\/[^\s]+$/i;
const RENAME_DEBOUNCE_MS = 450;

const escapeRegExp = (string: string) => {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

const compareTasksStable = (a: Task, b: Task): number => {
  if (a.position !== b.position) return a.position - b.position;
  const createdDiff = (a.created_at || "").localeCompare(b.created_at || "");
  if (createdDiff !== 0) return createdDiff;
  return a.id.localeCompare(b.id);
};

const getDescendantCount = (n: Task): number => {
  let count = 0;
  if (n.children) {
    count += n.children.length;
    n.children.forEach((c) => (count += getDescendantCount(c)));
  }
  return count;
};

const hasSearchMatchInDescendants = (n: Task, query: string): boolean => {
  if (!query || !n.children) return false;
  const q = query.toLowerCase();
  return n.children.some(
    (c) => c.title.toLowerCase().includes(q) || hasSearchMatchInDescendants(c, query)
  );
};

const getCaretOffset = (root: HTMLElement): number | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.endContainer)) return null;
  const preRange = range.cloneRange();
  preRange.selectNodeContents(root);
  preRange.setEnd(range.endContainer, range.endOffset);
  return preRange.toString().length;
};

const setCaretOffset = (root: HTMLElement, targetOffset: number) => {
  const sel = window.getSelection();
  if (!sel) return;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  let remaining = Math.max(0, targetOffset);
  let lastTextNode: Text | null = null;
  let currentNode = walker.nextNode() as Text | null;

  while (currentNode) {
    lastTextNode = currentNode;
    const len = currentNode.textContent?.length || 0;
    if (remaining <= len) {
      const range = document.createRange();
      range.setStart(currentNode, remaining);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= len;
    currentNode = walker.nextNode() as Text | null;
  }

  const range = document.createRange();
  if (lastTextNode) {
    range.setStart(lastTextNode, lastTextNode.textContent?.length || 0);
  } else {
    range.selectNodeContents(root);
  }
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
};

// Reads plain text cleanly even when Safari/Firefox insert <br> or block wrappers on line breaks
const readEditableText = (el: HTMLElement): string => {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.nodeValue || "").replace(/\u00A0/g, " ");
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const elem = node as HTMLElement;
      const tag = elem.tagName;
      if (tag === "BR") {
        out += "\n";
        return;
      }
      const isBlock =
        tag === "DIV" ||
        tag === "P" ||
        tag === "LI" ||
        tag === "TR" ||
        /^H[1-6]$/.test(tag);
      if (isBlock && out.length > 0 && !out.endsWith("\n")) {
        out += "\n";
      }
      elem.childNodes.forEach(walk);
    }
  };
  el.childNodes.forEach(walk);
  return out;
};

const extractClipboardPlainText = (dataTransfer: DataTransfer | null | undefined): string => {
  if (!dataTransfer) return "";

  let text = dataTransfer.getData("text/plain");
  if (!text) {
    const html = dataTransfer.getData("text/html");
    if (html) {
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        doc.querySelectorAll("style, script, title, meta").forEach((el) => el.remove());
        text = readEditableText(doc.body);
      } catch {
        text = "";
      }
    }
  }

  return text
    .replace(/\u00A0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+|\n+$/g, "");
};

export default function RecursiveCheckbox({
  task,
  isEditMode,
  viewMode,
  allTasks,
  isFlatList,
  onUpdate,
  onDelete,
  onRestore,
  onAdd,
  onIndent,
  onUnindent,
  onMoveUp,
  onMoveDown,
  onToggleCollapseAll,
  depth = 0,
  newTaskId,
  setNewTaskId,
  searchQuery = "",
  isSandbox = false,
}: Props) {
  const router = useRouter();
  const textRef = useRef<HTMLSpanElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Caret & draft preservation refs across tab switches, page navigation, and React 19 unmount cleanups
  const isActiveEditorRef = useRef(false);
  const lastCaretOffsetRef = useRef<number | null>(null);
  const blurredByWindowSwitchRef = useRef(false);
  const lastBlurTimeRef = useRef<number>(0);
  const blurCollapseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasEditedRef = useRef(false);
  const isDirtyTitleRef = useRef(false);
  const skipFlushOnUnmountRef = useRef(false);
  const latestDraftTitleRef = useRef(task.title);
  const latestTaskTitleRef = useRef(task.title);
  const latestTaskIdRef = useRef(task.id);
  const latestOnUpdateRef = useRef(onUpdate);
  const isInternalTextDragRef = useRef(false);

  // Track collapse hover instruction views so it stops appearing after the first 3 times
  const collapseHoverStartRef = useRef<number | null>(null);
  const collapseHintConsumedRef = useRef(false);

  const {
    taskArchiveDelay,
    activeTaskIdWithMenu,
    setActiveTaskIdWithMenu,
    hotkeysEnabled,
    disabledHotkeys,
    moveCompletedToBottom,
    collapseHintCount,
    incrementCollapseHintCount,
    dismissCollapseHint,
  } = useUiStore();
  const { addInstance, setTitle: setTimerTitle, setActiveTab, setForceShowWidgets } =
    useTimerStore();

  const [localTitle, setLocalTitle] = useState(task.title);
  const [renderKey, setRenderKey] = useState(0);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [menuRect, setMenuRect] = useState<DOMRect | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  const [localCollapsed, setLocalCollapsed] = useState<boolean>(() => {
    return getDescendantCount(task) > 5;
  });

  latestTaskTitleRef.current = task.title;
  latestTaskIdRef.current = task.id;
  latestOnUpdateRef.current = onUpdate;

  const commitDraftTitle = (rawText: string, preserveEmpty = false) => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }

    const trimmed = rawText.trim();
    if (preserveEmpty && !trimmed) {
      return;
    }

    const finalTitle = trimmed || "New Item";
    isDirtyTitleRef.current = false;
    latestDraftTitleRef.current = finalTitle;

    if (finalTitle !== latestTaskTitleRef.current) {
      latestOnUpdateRef.current(latestTaskIdRef.current, { title: finalTitle });
    }
  };

  const saveCurrentText = (options?: { preserveEmpty?: boolean }) => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }

    const rawText = textRef.current
      ? readEditableText(textRef.current)
      : latestDraftTitleRef.current;

    if (!isDirtyTitleRef.current && rawText.trim() === latestTaskTitleRef.current) {
      return;
    }

    commitDraftTitle(rawText, options?.preserveEmpty);
  };

  const saveCurrentTextRef = useRef(saveCurrentText);
  saveCurrentTextRef.current = saveCurrentText;

  useEffect(() => {
    setMounted(true);
    setIsTouchDevice(
      window.matchMedia("(hover: none)").matches ||
        "ontouchstart" in window ||
        navigator.maxTouchPoints > 0
    );

    if (viewMode !== "focus") {
      const stored = localStorage.getItem("chronoa_archive_collapsed");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed[task.id] !== undefined) {
          setLocalCollapsed(parsed[task.id]);
        }
      }
    }
  }, [task.id, viewMode]);

  useEffect(() => {
    if (viewMode === "focus") return;
    const handleArchiveSync = (e: any) => {
      const map = e.detail;
      if (map && map[task.id] !== undefined) {
        setLocalCollapsed(map[task.id]);
      }
    };
    window.addEventListener("chronoa-archive-collapse-sync", handleArchiveSync);
    return () => window.removeEventListener("chronoa-archive-collapse-sync", handleArchiveSync);
  }, [task.id, viewMode]);

  useEffect(() => {
    if (
      document.activeElement !== textRef.current &&
      !isActiveEditorRef.current &&
      !blurredByWindowSwitchRef.current &&
      !isDirtyTitleRef.current
    ) {
      setLocalTitle(task.title);
      latestDraftTitleRef.current = task.title;
    }
  }, [task.title]);

  // Preserve caret offset across window switches and flush unsaved edits on hide/unmount
  useEffect(() => {
    const syncCaret = () => {
      if (!isActiveEditorRef.current || !textRef.current) return;
      if (!document.hasFocus() || document.activeElement !== textRef.current) return;
      const offset = getCaretOffset(textRef.current);
      if (offset !== null) lastCaretOffsetRef.current = offset;
    };

    const handleWindowBlur = () => {
      if (isDirtyTitleRef.current) {
        saveCurrentTextRef.current({ preserveEmpty: true });
      }
      if (!isActiveEditorRef.current) return;
      if (
        document.activeElement === textRef.current ||
        Date.now() - lastBlurTimeRef.current < 120
      ) {
        blurredByWindowSwitchRef.current = true;
        if (blurCollapseTimeoutRef.current) {
          clearTimeout(blurCollapseTimeoutRef.current);
          blurCollapseTimeoutRef.current = null;
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        handleWindowBlur();
      } else if (document.visibilityState === "visible") {
        handleWindowFocus();
      }
    };

    const handlePageHide = () => {
      if (isDirtyTitleRef.current) {
        saveCurrentTextRef.current({ preserveEmpty: true });
      }
    };

    const handleWindowFocus = () => {
      if (!isActiveEditorRef.current || !blurredByWindowSwitchRef.current || !textRef.current)
        return;
      if (lastCaretOffsetRef.current === null) return;

      const targetOffset = lastCaretOffsetRef.current;
      requestAnimationFrame(() => {
        if (!textRef.current || !blurredByWindowSwitchRef.current) return;
        if (document.activeElement === document.body) {
          textRef.current.focus({ preventScroll: true });
        }
        if (document.activeElement === textRef.current) {
          setCaretOffset(textRef.current, targetOffset);
          blurredByWindowSwitchRef.current = false;
        }
      });
    };

    const handlePointerDownCapture = (e: PointerEvent) => {
      if (!isActiveEditorRef.current || !textRef.current) return;
      if (!textRef.current.contains(e.target as Node)) {
        blurredByWindowSwitchRef.current = false;
        isActiveEditorRef.current = false;
      }
    };

    document.addEventListener("selectionchange", syncCaret);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pointerdown", handlePointerDownCapture, true);

    return () => {
      document.removeEventListener("selectionchange", syncCaret);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pointerdown", handlePointerDownCapture, true);
      if (blurCollapseTimeoutRef.current) clearTimeout(blurCollapseTimeoutRef.current);
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      // Flush using latestDraftTitleRef since React 19 clears DOM refs before cleanup runs
      if (!skipFlushOnUnmountRef.current && isDirtyTitleRef.current) {
        const trimmed = latestDraftTitleRef.current.trim();
        if (trimmed && trimmed !== latestTaskTitleRef.current) {
          latestOnUpdateRef.current(latestTaskIdRef.current, { title: trimmed });
        }
        isDirtyTitleRef.current = false;
      }
    };
  }, []);

  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: task.id,
      data: {
        parentId: task.parent_id ?? null,
      },
      disabled: viewMode !== "focus" || isSandbox || !isEditMode,
    });

  // Hide the in-flow item cleanly when DragOverlay takes over so expanded subtrees never ghost behind displaced siblings
  const sortableStyle = isSandbox
    ? {}
    : {
        transform: isDragging ? undefined : CSS.Translate.toString(transform),
        transition,
        opacity: isDragging ? 0 : undefined,
      };

  const isRoutine = task.task_type === "routine";
  const isNormal = task.task_type === "normal";

  const disableMenu = isSandbox
    ? task.is_completed
    : viewMode === "focus" && task.is_completed && (isNormal || (isRoutine && !isEditMode));
  const isLastRoot =
    !task.parent_id &&
    allTasks.filter((t) => t.task_type === task.task_type && !t.parent_id).length <= 1;
  const hideDelete = isSandbox && isLastRoot;

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;

    const checkOverflow = () => {
      if (!isExpanded) {
        setIsOverflowing(el.scrollHeight > el.clientHeight);
      } else {
        const computedLineHeight = window.getComputedStyle(el).lineHeight;
        const lineHeight =
          computedLineHeight === "normal" ? 22 : parseFloat(computedLineHeight) || 22;
        const maxHeight = lineHeight * 10;
        setIsOverflowing(el.scrollHeight > maxHeight + 5);
      }
    };

    checkOverflow();

    const observer = new ResizeObserver(checkOverflow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isExpanded, task.title, localTitle, renderKey]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if ((event.target as Element).closest?.(".context-menu-portal")) return;

      if (activeTaskIdWithMenu !== task.id) return;
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        const target = event.target as Element;
        if (target.closest(".menu-toggle-btn") || target.closest(".context-menu-portal")) return;
        setActiveTaskIdWithMenu(null);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [activeTaskIdWithMenu, task.id, setActiveTaskIdWithMenu]);

  useEffect(() => {
    if (activeTaskIdWithMenu !== task.id) return;

    let isJustOpened = true;
    const timer = setTimeout(() => {
      isJustOpened = false;
    }, 150);

    const handleUserScroll = (e: Event) => {
      if (isJustOpened) return;
      if ((e.target as HTMLElement).closest?.(".context-menu-portal")) return;
      setActiveTaskIdWithMenu(null);
    };

    window.addEventListener("wheel", handleUserScroll, { capture: true, passive: true });
    window.addEventListener("touchmove", handleUserScroll, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("wheel", handleUserScroll, { capture: true } as any);
      window.removeEventListener("touchmove", handleUserScroll, { capture: true } as any);
    };
  }, [activeTaskIdWithMenu, task.id, setActiveTaskIdWithMenu]);

  // Run synchronously inside flushSync's tap gesture so iOS/Android open the keyboard immediately
  useLayoutEffect(() => {
    if (newTaskId !== task.id) return;

    const el = textRef.current;
    if (el) {
      isActiveEditorRef.current = true;
      setIsExpanded(true);
      el.focus();
      if (typeof window.getSelection !== "undefined" && typeof document.createRange !== "undefined") {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }

    const rafId = requestAnimationFrame(() => {
      setNewTaskId(null);
    });
    return () => cancelAnimationFrame(rafId);
  }, [newTaskId, task.id, setNewTaskId]);

  const handleInput = () => {
    hasEditedRef.current = true;
    isDirtyTitleRef.current = true;

    const currentText = textRef.current
      ? readEditableText(textRef.current)
      : latestDraftTitleRef.current;
    latestDraftTitleRef.current = currentText;

    if (textRef.current && document.hasFocus() && document.activeElement === textRef.current) {
      const offset = getCaretOffset(textRef.current);
      if (offset !== null) lastCaretOffsetRef.current = offset;
    }

    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => {
      saveTimeoutRef.current = null;
      const trimmed = latestDraftTitleRef.current.trim();
      if (!trimmed) return;
      isDirtyTitleRef.current = false;
      if (trimmed !== latestTaskTitleRef.current) {
        latestOnUpdateRef.current(latestTaskIdRef.current, { title: trimmed });
      }
    }, RENAME_DEBOUNCE_MS);
  };

  // Strip any stray HTML elements (like styled spans, fonts, or stale links) left inside the editable span
  const sanitizeEditableChildren = (el: HTMLElement) => {
    const candidates = Array.from(el.querySelectorAll("*")).filter((child) => {
      if (child.tagName === "BR") return false;
      if (child.tagName === "A") {
        const href = child.getAttribute("href") || "";
        const txt = child.textContent || "";
        return !(txt === href && SINGLE_URL_REGEX.test(txt));
      }
      return true;
    });

    if (candidates.length === 0) return;

    const caretOffset = getCaretOffset(el);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const child = candidates[i];
      const parent = child.parentNode;
      if (!parent) continue;
      while (child.firstChild) {
        parent.insertBefore(child.firstChild, child);
      }
      parent.removeChild(child);
    }

    el.normalize();
    if (caretOffset !== null) {
      setCaretOffset(el, caretOffset);
    }
  };

  const insertPlainTextIntoEditable = (el: HTMLElement, plainText: string) => {
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const containerEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as Element)
          : range.commonAncestorContainer.parentElement;
      const commonAnchor = containerEl?.closest("a");

      // Expand selection over an existing <a> tag if all of its text is being replaced
      if (commonAnchor && el.contains(commonAnchor) && commonAnchor !== el) {
        if (range.toString().length >= (commonAnchor.textContent?.length || 0)) {
          const nextRange = document.createRange();
          nextRange.selectNode(commonAnchor);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      }
    }

    // Use execCommand on single-line text to preserve native undo, and a direct Text node for multi-line text so browsers don't inject <div> wrappers
    let inserted = false;
    if (!plainText.includes("\n")) {
      try {
        inserted = document.execCommand("insertText", false, plainText);
      } catch {
        inserted = false;
      }
    }

    if (!inserted) {
      const fallbackSel = window.getSelection();
      const textNode = document.createTextNode(plainText);
      if (
        fallbackSel &&
        fallbackSel.rangeCount > 0 &&
        el.contains(fallbackSel.getRangeAt(0).commonAncestorContainer)
      ) {
        const range = fallbackSel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        fallbackSel.removeAllRanges();
        fallbackSel.addRange(range);
      } else {
        el.appendChild(textNode);
        setCaretOffset(el, el.textContent?.length || 0);
      }
    }

    sanitizeEditableChildren(el);
    handleInput();
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLSpanElement>) => {
    if (!allowTextEdit) return;
    e.preventDefault();

    const plainText = extractClipboardPlainText(e.clipboardData);
    if (!plainText || !textRef.current) return;

    hasEditedRef.current = true;
    insertPlainTextIntoEditable(textRef.current, plainText);
  };

  const handleDrop = (e: React.DragEvent<HTMLSpanElement>) => {
    if (!allowTextEdit) {
      e.preventDefault();
      return;
    }

    if (isInternalTextDragRef.current) {
      isInternalTextDragRef.current = false;
      hasEditedRef.current = true;
      requestAnimationFrame(() => {
        if (textRef.current) {
          sanitizeEditableChildren(textRef.current);
          handleInput();
        }
      });
      return;
    }

    e.preventDefault();
    const plainText = extractClipboardPlainText(e.dataTransfer);
    if (!plainText || !textRef.current) return;

    const doc = document as CaretDocument;
    const sel = window.getSelection();
    if (sel) {
      let dropRange: Range | null = null;
      if (typeof doc.caretRangeFromPoint === "function") {
        dropRange = doc.caretRangeFromPoint(e.clientX, e.clientY);
      } else if (typeof doc.caretPositionFromPoint === "function") {
        const pos = doc.caretPositionFromPoint(e.clientX, e.clientY);
        if (pos) {
          dropRange = document.createRange();
          dropRange.setStart(pos.offsetNode, pos.offset);
          dropRange.collapse(true);
        }
      }

      if (dropRange && textRef.current.contains(dropRange.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(dropRange);
      }
    }

    hasEditedRef.current = true;
    insertPlainTextIntoEditable(textRef.current, plainText);
  };

  const handleSendToFocus = (tab: "timer" | "stopwatch") => {
    if (isDirtyTitleRef.current) saveCurrentText();
    const title = textRef.current
      ? readEditableText(textRef.current).trim() || task.title
      : latestDraftTitleRef.current.trim() || task.title;

    if (isSandbox) {
      window.dispatchEvent(new CustomEvent("sandbox-send-focus", { detail: { tab, title } }));
      setActiveTaskIdWithMenu(null);
      return;
    }

    const id = addInstance(tab, title);
    setTimerTitle(tab, id, title);
    setActiveTab(tab);
    setActiveTaskIdWithMenu(null);

    if (window.innerWidth >= 768) {
      useUiStore.getState().setGlobalTimeWidgetExpanded(true);
      setTimeout(() => {
        useUiStore.getState().setGlobalTimeWidgetExpanded(false);
      }, 4000);
    } else {
      setForceShowWidgets(true);
      router.push("/home");
    }
  };

  const getPath = (t: Task) => {
    const path: string[] = [];
    let cur = t;
    while (cur.parent_id) {
      const p = allTasks.find((x) => x.id === cur.parent_id);
      if (p) {
        path.unshift(p.title);
        cur = p;
      } else break;
    }
    return path.join(" > ");
  };

  const isVanishingNow =
    !isSandbox && viewMode === "focus" && taskArchiveDelay <= 0 && task.is_completed && !isEditMode;
  const isMenuOpen = activeTaskIdWithMenu === task.id;

  const showManagementActions = viewMode === "focus" && (isNormal || (isRoutine && isEditMode));
  const showFocusOptions = viewMode === "focus" && (!isRoutine || !isEditMode);

  const hasChildren = Boolean(task.children && task.children.length > 0);
  const hasNestedParents = Boolean(task.children?.some((c) => c.children && c.children.length > 0));
  const showKeepAliveToggle = showManagementActions && hasChildren;
  const showCollapseHint = !isSandbox && hasNestedParents && collapseHintCount < 3;

  const isNodeCollapsed = (n: Task): boolean => {
    if (viewMode === "focus") {
      return n.is_collapsed ?? false;
    }
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("chronoa_archive_collapsed");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed[n.id] !== undefined) return parsed[n.id];
      }
    }
    return getDescendantCount(n) > 5;
  };

  const hasCollapsedDescendant = (node: Task): boolean => {
    if (!node.children) return false;
    return node.children.some((c) => {
      const childHasKids = Boolean(c.children && c.children.length > 0);
      if (!childHasKids) return false;
      return isNodeCollapsed(c) || hasCollapsedDescendant(c);
    });
  };

  const hasSearchMatch = hasSearchMatchInDescendants(task, searchQuery);

  let isCollapsed = false;
  if (hasSearchMatch) {
    isCollapsed = false;
  } else if (viewMode === "focus") {
    isCollapsed = task.is_collapsed ?? false;
  } else {
    isCollapsed = localCollapsed;
  }

  const delayMs = taskArchiveDelay <= 0 ? 1000 : taskArchiveDelay * 60 * 1000;
  const visibleSiblings = allTasks
    .filter(
      (t) =>
        t.parent_id === task.parent_id &&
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
      return compareTasksStable(a, b);
    });

  const visibleIndex = visibleSiblings.findIndex((t) => t.id === task.id);
  const canIndent = visibleIndex > 0;
  const canUnindent = !!task.parent_id;
  const canMoveUp = visibleIndex > 0;
  const canMoveDown = visibleIndex > -1 && visibleIndex < visibleSiblings.length - 1;

  const titleSize = depth === 0 ? "text-[15px]" : depth === 1 ? "text-[13.5px]" : "text-[12.5px]";
  const titleWeight = depth === 0 ? "font-[500]" : "font-[400]";
  const checkboxSize = depth === 0 ? "w-[18px] h-[18px]" : "w-[15px] h-[15px]";
  const checkboxRadius = depth === 0 ? "rounded-[5px]" : "rounded-[4px]";

  const toggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (isDirtyTitleRef.current || document.activeElement === textRef.current) {
      saveCurrentText();
    }
    if (isMenuOpen) {
      setActiveTaskIdWithMenu(null);
    } else {
      setMenuRect(e.currentTarget.getBoundingClientRect());
      setActiveTaskIdWithMenu(task.id);
    }
  };

  const availableColors = [
    { id: "none", bg: "bg-[#e0ddd5] dark:bg-[#555]" },
    { id: "rose", bg: "bg-rose-400 dark:bg-rose-500" },
    { id: "amber", bg: "bg-amber-400 dark:bg-amber-500" },
    { id: "emerald", bg: "bg-emerald-400 dark:bg-emerald-500" },
    { id: "blue", bg: "bg-blue-400 dark:bg-blue-500" },
    { id: "purple", bg: "bg-purple-400 dark:bg-purple-500" },
  ];

  const colorStyles: Record<string, string> = {
    none: isMenuOpen
      ? "bg-[#ebe8e2]/60 dark:bg-[#222]"
      : "md:hover:bg-[#ebe8e2]/60 md:dark:hover:bg-[#222]",
    rose: isMenuOpen
      ? "bg-rose-100 dark:bg-rose-900/40 ring-1 ring-rose-200 dark:ring-rose-800"
      : "bg-rose-50 dark:bg-rose-900/20 ring-1 ring-rose-200 dark:ring-rose-900 md:hover:bg-rose-100 md:dark:hover:bg-rose-900/40",
    amber: isMenuOpen
      ? "bg-amber-100 dark:bg-amber-900/40 ring-1 ring-amber-200 dark:ring-amber-800"
      : "bg-amber-50 dark:bg-amber-900/20 ring-1 ring-amber-200 dark:ring-amber-900 md:hover:bg-amber-100 md:dark:hover:bg-amber-900/40",
    emerald: isMenuOpen
      ? "bg-emerald-100 dark:bg-emerald-900/40 ring-1 ring-emerald-200 dark:ring-emerald-800"
      : "bg-emerald-50 dark:bg-emerald-900/20 ring-1 ring-emerald-200 dark:ring-emerald-900 md:hover:bg-emerald-100 md:dark:hover:bg-emerald-900/40",
    blue: isMenuOpen
      ? "bg-blue-100 dark:bg-blue-900/40 ring-1 ring-blue-200 dark:ring-blue-800"
      : "bg-blue-50 dark:bg-blue-900/20 ring-1 ring-blue-200 dark:ring-blue-900 md:hover:bg-blue-100 md:dark:hover:bg-blue-900/40",
    purple: isMenuOpen
      ? "bg-purple-100 dark:bg-purple-900/40 ring-1 ring-purple-200 dark:ring-purple-800"
      : "bg-purple-50 dark:bg-purple-900/20 ring-1 ring-purple-200 dark:ring-purple-900 md:hover:bg-purple-100 md:dark:hover:bg-purple-900/40",
  };

  const baseColor = task.color && task.color !== "none" ? task.color : "none";
  const activeColorStyle = colorStyles[baseColor];

  const allowTextEdit = viewMode === "focus" && (isEditMode || isNormal);
  const daysLeft = task.deleted_at
    ? Math.max(0, Math.ceil(5 - (Date.now() - new Date(task.deleted_at).getTime()) / (1000 * 60 * 60 * 24)))
    : 0;

  const isStruckThrough = task.is_completed && viewMode !== "archive";

  const getDescendantColors = (node: Task): string[] => {
    const colors = new Set<string>();
    const traverse = (n: Task) => {
      if (n.color && n.color !== "none") colors.add(n.color);
      if (n.children) n.children.forEach(traverse);
    };
    if (node.children) node.children.forEach(traverse);
    return Array.from(colors);
  };
  const descendantColors = isCollapsed ? getDescendantColors(task) : [];

  const renderTitle = () => {
    if (!localTitle) return null;

    const parts = localTitle.split(URL_REGEX);

    return parts.map((part, i) => {
      if (SINGLE_URL_REGEX.test(part)) {
        return (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              window.open(part, "_blank", "noopener,noreferrer");
              e.preventDefault();
              e.stopPropagation();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className="text-[#c2956e] dark:text-[#d1a784] hover:text-[#b0855f] dark:hover:text-[#e0b589] underline decoration-[#c2956e]/40 dark:decoration-[#d1a784]/40 hover:decoration-[#b0855f] dark:hover:decoration-[#e0b589] underline-offset-[3px] transition-colors cursor-pointer"
          >
            {part}
          </a>
        );
      }

      if (!isExpanded && searchQuery) {
        const subParts = part.split(new RegExp(`(${escapeRegExp(searchQuery)})`, "gi"));
        return subParts.map((sub, j) =>
          sub.toLowerCase() === searchQuery.toLowerCase() ? (
            <span
              key={`${i}-${j}`}
              className="bg-[#c2956e]/40 dark:bg-[#b0855f]/50 text-[#3d3b33] dark:text-white rounded-[4px] px-[2px] font-semibold"
            >
              {sub}
            </span>
          ) : (
            sub
          )
        );
      }

      return part;
    });
  };

  const renderChildren = () =>
    task.children!.map((child) => (
      <RecursiveCheckbox
        key={child.id}
        task={child}
        isEditMode={isEditMode}
        viewMode={viewMode}
        allTasks={allTasks}
        isFlatList={isFlatList}
        onUpdate={onUpdate}
        onDelete={onDelete}
        onRestore={onRestore}
        onAdd={onAdd}
        onIndent={onIndent}
        onUnindent={onUnindent}
        onMoveUp={onMoveUp}
        onMoveDown={onMoveDown}
        onToggleCollapseAll={onToggleCollapseAll}
        depth={depth + 1}
        newTaskId={newTaskId}
        setNewTaskId={setNewTaskId}
        searchQuery={searchQuery}
        isSandbox={isSandbox}
      />
    ));

  const MenuItem = ({ icon: Icon, label, onClick, destructive = false }: any) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
        setActiveTaskIdWithMenu(null);
      }}
      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-xs font-medium transition-colors md:hover:bg-[#f0ede8] md:dark:hover:bg-[#2a2a2a] ${
        destructive
          ? "text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
          : "text-[#3d3b33] dark:text-[#e0e0e0]"
      }`}
    >
      <Icon size={14} className={destructive ? "text-red-500" : "text-[#888] dark:text-[#a0a0a0]"} />
      <span>{label}</span>
    </button>
  );

  const MenuDivider = () => (
    <div className="h-px bg-[#e0ddd5] dark:bg-[#333] my-1 mx-2 shrink-0" />
  );

  const renderContextMenu = () => {
    if (!mounted || !isMenuOpen || !menuRect) return null;

    let top: number | string = menuRect.bottom + 8;
    let bottom: number | string = "auto";

    if (menuRect.bottom > window.innerHeight / 2) {
      top = "auto";
      bottom = window.innerHeight - menuRect.top + 8;
    }

    let left = menuRect.right - 180;
    if (left < 16) left = 16;

    const showBulkCollapseControls = Boolean(
      !isFlatList && hasNestedParents && onToggleCollapseAll
    );
    const canExpandAll = isCollapsed || hasCollapsedDescendant(task);
    const canCollapseAll = !isCollapsed;

    return createPortal(
      <div
        className="context-menu-portal fixed z-[9999] bg-white/95 dark:bg-[#1c1c1c]/95 backdrop-blur-xl border border-[#e0ddd5] dark:border-[#333] shadow-2xl rounded-2xl p-1.5 flex flex-col w-[180px] animate-fade-up overflow-y-auto no-scrollbar max-h-[70vh]"
        style={{ top, bottom, left }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {viewMode === "focus" && (
          <>
            {showFocusOptions && (
              <>
                <MenuItem
                  icon={CalendarDays}
                  label="Add to Calendar"
                  onClick={() => {
                    const currentTitle = latestDraftTitleRef.current.trim() || task.title;
                    if (isSandbox) {
                      window.dispatchEvent(
                        new CustomEvent("sandbox-add-calendar", { detail: { title: currentTitle } })
                      );
                    } else {
                      window.dispatchEvent(
                        new CustomEvent("chronoa-add-to-calendar", {
                          detail: { title: currentTitle },
                        })
                      );
                    }
                  }}
                />
                <MenuItem
                  icon={Hourglass}
                  label="Send to Stopwatch"
                  onClick={() => handleSendToFocus("stopwatch")}
                />
                <MenuItem
                  icon={Timer}
                  label="Send to Timer"
                  onClick={() => handleSendToFocus("timer")}
                />
              </>
            )}

            {showBulkCollapseControls && (canExpandAll || canCollapseAll) && (
              <>
                {showFocusOptions && <MenuDivider />}
                {canExpandAll && (
                  <MenuItem
                    icon={ChevronsUpDown}
                    label="Expand All"
                    onClick={() => onToggleCollapseAll?.(task, false)}
                  />
                )}
                {canCollapseAll && (
                  <MenuItem
                    icon={ChevronsDownUp}
                    label="Collapse All"
                    onClick={() => onToggleCollapseAll?.(task, true)}
                  />
                )}
              </>
            )}

            {showManagementActions && (
              <>
                {(showFocusOptions || (showBulkCollapseControls && (canExpandAll || canCollapseAll))) && (
                  <MenuDivider />
                )}
                <MenuItem
                  icon={CornerDownRight}
                  label="Add Subtask"
                  onClick={() => onAdd(task.id)}
                />

                <MenuDivider />
                <div className="flex items-center justify-between px-1.5 py-1">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canMoveUp) {
                        onMoveUp(task);
                        setActiveTaskIdWithMenu(null);
                      }
                    }}
                    disabled={!canMoveUp}
                    className={`p-1.5 rounded-lg transition-colors ${
                      canMoveUp
                        ? "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white md:hover:bg-[#f0ede8] md:dark:hover:bg-[#2a2a2a]"
                        : "text-[#d4d0c8] dark:text-[#555] opacity-50 cursor-not-allowed"
                    }`}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canMoveDown) {
                        onMoveDown(task);
                        setActiveTaskIdWithMenu(null);
                      }
                    }}
                    disabled={!canMoveDown}
                    className={`p-1.5 rounded-lg transition-colors ${
                      canMoveDown
                        ? "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white md:hover:bg-[#f0ede8] md:dark:hover:bg-[#2a2a2a]"
                        : "text-[#d4d0c8] dark:text-[#555] opacity-50 cursor-not-allowed"
                    }`}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <div className="w-px h-4 bg-[#e0ddd5] dark:bg-[#444] mx-1 shrink-0" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canUnindent) {
                        onUnindent(task);
                        setActiveTaskIdWithMenu(null);
                      }
                    }}
                    disabled={!canUnindent}
                    className={`p-1.5 rounded-lg transition-colors ${
                      canUnindent
                        ? "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white md:hover:bg-[#f0ede8] md:dark:hover:bg-[#2a2a2a]"
                        : "text-[#d4d0c8] dark:text-[#555] opacity-50 cursor-not-allowed"
                    }`}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canIndent) {
                        onIndent(task);
                        setActiveTaskIdWithMenu(null);
                      }
                    }}
                    disabled={!canIndent}
                    className={`p-1.5 rounded-lg transition-colors ${
                      canIndent
                        ? "text-[#888] md:hover:text-[#3d3b33] md:dark:hover:text-white md:hover:bg-[#f0ede8] md:dark:hover:bg-[#2a2a2a]"
                        : "text-[#d4d0c8] dark:text-[#555] opacity-50 cursor-not-allowed"
                    }`}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>

                {showKeepAliveToggle && (
                  <>
                    <MenuDivider />
                    <MenuItem
                      icon={InfinityIcon}
                      label={task.keep_alive ? "Disable Keep Alive" : "Keep Parent Alive"}
                      onClick={() => onUpdate(task.id, { keep_alive: !task.keep_alive })}
                    />
                  </>
                )}

                <MenuDivider />
                <div className="px-2 py-2 flex items-center justify-between">
                  {availableColors.map((c) => (
                    <button
                      key={c.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdate(task.id, { color: c.id === "none" ? null : c.id });
                        setActiveTaskIdWithMenu(null);
                      }}
                      className={`w-5 h-5 rounded-full ${c.bg} transition-all shrink-0 ${
                        task.color === c.id || (!task.color && c.id === "none")
                          ? "ring-[1.5px] ring-offset-2 ring-[#c2956e] dark:ring-offset-[#1c1c1c] scale-110"
                          : "opacity-60 hover:opacity-100 hover:scale-110"
                      }`}
                    />
                  ))}
                </div>

                {!hideDelete && (
                  <>
                    <MenuDivider />
                    <MenuItem
                      icon={Trash2}
                      label="Delete"
                      destructive
                      onClick={() => {
                        skipFlushOnUnmountRef.current = true;
                        isDirtyTitleRef.current = false;
                        if (saveTimeoutRef.current) {
                          clearTimeout(saveTimeoutRef.current);
                          saveTimeoutRef.current = null;
                        }
                        onDelete(task.id, false);
                      }}
                    />
                  </>
                )}
              </>
            )}
          </>
        )}

        {viewMode === "archive" && (
          <>
            {showBulkCollapseControls && (canExpandAll || canCollapseAll) && (
              <>
                {canExpandAll && (
                  <MenuItem
                    icon={ChevronsUpDown}
                    label="Expand All"
                    onClick={() => onToggleCollapseAll?.(task, false)}
                  />
                )}
                {canCollapseAll && (
                  <MenuItem
                    icon={ChevronsDownUp}
                    label="Collapse All"
                    onClick={() => onToggleCollapseAll?.(task, true)}
                  />
                )}
                <MenuDivider />
              </>
            )}
            <MenuItem
              icon={RotateCcw}
              label="Restore to Focus"
              onClick={() => onRestore(task.id, "from_archive")}
            />
            <MenuDivider />
            <MenuItem
              icon={Trash2}
              label="Move to Trash"
              destructive
              onClick={() => {
                skipFlushOnUnmountRef.current = true;
                onDelete(task.id, false);
              }}
            />
          </>
        )}

        {viewMode === "trash" && (
          <>
            <MenuItem
              icon={RotateCcw}
              label="Restore from Trash"
              onClick={() => onRestore(task.id, "from_trash")}
            />
            <MenuDivider />
            <MenuItem
              icon={Trash2}
              label="Delete Permanently"
              destructive
              onClick={() => {
                skipFlushOnUnmountRef.current = true;
                onDelete(task.id, true);
              }}
            />
          </>
        )}
      </div>,
      document.body
    );
  };

  return (
    <div
      ref={setNodeRef}
      style={sortableStyle}
      className={`flex flex-col w-full ${isVanishingNow ? "task-vanishing-soothing" : ""}`}
    >
      <div
        ref={containerRef}
        className={`group relative flex items-center gap-3 py-[7px] px-3 rounded-xl transition-all duration-150 ${activeColorStyle} ${
          isMenuOpen ? "z-10" : ""
        }`}
      >
        {viewMode === "focus" && !isSandbox && isEditMode && (
          <div
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className={`cursor-grab active:cursor-grabbing text-[#c4c0b8] dark:text-[#555] lg:hover:text-[#c2956e] lg:dark:hover:text-[#b0855f] p-2 md:p-1 -ml-3 md:-ml-2 -mr-1 md:mr-1 transition-opacity touch-none select-none ${
              isDragging
                ? "opacity-100"
                : isTouchDevice
                ? "opacity-50"
                : "opacity-30 lg:opacity-0 lg:group-hover:opacity-100"
            }`}
          >
            <GripVertical size={14} />
          </div>
        )}

        <button
          onClick={(e) => {
            e.stopPropagation();
            if (viewMode !== "focus") return;
            // Flush pending rename first on iOS where tapping a button may not blur before onClick
            if (isDirtyTitleRef.current || document.activeElement === textRef.current) {
              saveCurrentText();
            }
            onUpdate(task.id, { is_completed: !task.is_completed });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          disabled={viewMode !== "focus"}
          className={`${checkboxSize} ${checkboxRadius} shrink-0 border flex items-center justify-center transition-all duration-200 ${
            viewMode !== "focus" ? "cursor-default opacity-80" : "cursor-pointer"
          } ${
            task.is_completed
              ? "bg-[#7ca982] dark:bg-[#6a9a70] border-[#7ca982] shadow-[0_0_0_3px_rgba(124,169,130,0.12)]"
              : "border-[#d4d0c8] dark:border-[#555] bg-white dark:bg-[#1a1a1a] md:hover:border-[#7ca982] md:hover:shadow-[0_0_0_3px_rgba(124,169,130,0.10)]"
          }`}
        >
          {task.is_completed && (
            <Check size={depth === 0 ? 10 : 9} strokeWidth={3} className="text-white" />
          )}
        </button>

        {!isFlatList && hasChildren && (
          <button
            onMouseEnter={() => {
              if (showCollapseHint) {
                collapseHoverStartRef.current = Date.now();
                collapseHintConsumedRef.current = false;
              }
            }}
            onMouseLeave={() => {
              if (
                showCollapseHint &&
                !collapseHintConsumedRef.current &&
                collapseHoverStartRef.current !== null &&
                Date.now() - collapseHoverStartRef.current >= 200
              ) {
                collapseHintConsumedRef.current = true;
                incrementCollapseHintCount();
              }
              collapseHoverStartRef.current = null;
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.altKey && hasNestedParents && onToggleCollapseAll) {
                if (showCollapseHint) {
                  collapseHintConsumedRef.current = true;
                  dismissCollapseHint();
                }
                onToggleCollapseAll(task, !isCollapsed);
                return;
              }
              if (showCollapseHint && !collapseHintConsumedRef.current) {
                collapseHintConsumedRef.current = true;
                incrementCollapseHintCount();
              }
              const newVal = !isCollapsed;
              if (viewMode === "focus") {
                onUpdate(task.id, { is_collapsed: newVal });
              } else {
                setLocalCollapsed(newVal);
                const stored = localStorage.getItem("chronoa_archive_collapsed");
                const parsed = stored ? JSON.parse(stored) : {};
                parsed[task.id] = newVal;
                localStorage.setItem("chronoa_archive_collapsed", JSON.stringify(parsed));
              }
            }}
            onPointerDown={(e) => e.stopPropagation()}
            data-tooltip-id={showCollapseHint ? "global-tooltip" : undefined}
            data-tooltip-content={
              showCollapseHint
                ? isCollapsed
                  ? "Click to expand • Alt+Click to expand all"
                  : "Click to collapse • Alt+Click to collapse all"
                : undefined
            }
            className="shrink-0 -ml-1 text-[#b0ad9a] md:hover:text-[#c2956e] md:dark:hover:text-[#d1a784] transition-colors p-1"
          >
            <ChevronRight
              size={14}
              className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isCollapsed
                  ? "rotate-0 opacity-100"
                  : "rotate-90 opacity-100 lg:opacity-40 lg:group-hover:opacity-100"
              }`}
            />
          </button>
        )}

        <div className="flex-1 flex flex-col min-w-0 py-0.5">
          {isFlatList && (
            <div className="text-[9px] font-bold text-[#b0ad9a] uppercase truncate tracking-tighter opacity-70 mb-0.5">
              {getPath(task)}
            </div>
          )}

          <div className="flex items-center gap-1.5 w-full">
            <span
              key={renderKey}
              ref={textRef}
              data-task-id={task.id}
              contentEditable={allowTextEdit}
              suppressContentEditableWarning
              spellCheck={false}
              onMouseDown={(e) => {
                e.stopPropagation();
                blurredByWindowSwitchRef.current = false;
              }}
              onTouchStart={() => {
                blurredByWindowSwitchRef.current = false;
              }}
              onMouseUp={() => {
                if (
                  textRef.current &&
                  document.hasFocus() &&
                  document.activeElement === textRef.current
                ) {
                  const offset = getCaretOffset(textRef.current);
                  if (offset !== null) lastCaretOffsetRef.current = offset;
                }
              }}
              onKeyUp={() => {
                if (
                  textRef.current &&
                  document.hasFocus() &&
                  document.activeElement === textRef.current
                ) {
                  const offset = getCaretOffset(textRef.current);
                  if (offset !== null) lastCaretOffsetRef.current = offset;
                }
              }}
              onFocus={() => {
                if (blurCollapseTimeoutRef.current) {
                  clearTimeout(blurCollapseTimeoutRef.current);
                  blurCollapseTimeoutRef.current = null;
                }
                isActiveEditorRef.current = true;
                setIsExpanded(true);

                if (blurredByWindowSwitchRef.current && lastCaretOffsetRef.current !== null) {
                  const targetOffset = lastCaretOffsetRef.current;
                  blurredByWindowSwitchRef.current = false;
                  requestAnimationFrame(() => {
                    if (textRef.current && document.activeElement === textRef.current) {
                      setCaretOffset(textRef.current, targetOffset);
                    }
                  });
                }
              }}
              onInput={handleInput}
              onPaste={handlePaste}
              onDragStart={(e) => {
                if (e.target === textRef.current || textRef.current?.contains(e.target as Node)) {
                  isInternalTextDragRef.current = true;
                }
              }}
              onDragEnd={() => {
                isInternalTextDragRef.current = false;
              }}
              onDrop={handleDrop}
              onBlur={() => {
                const windowDeactivated =
                  !document.hasFocus() || document.visibilityState === "hidden";

                saveCurrentText({ preserveEmpty: windowDeactivated });
                lastBlurTimeRef.current = Date.now();

                if (windowDeactivated) {
                  blurredByWindowSwitchRef.current = true;
                  return;
                }

                // Briefly defer collapse so browsers firing blur 1ms before window.blur don't reset the live DOM
                if (blurCollapseTimeoutRef.current) clearTimeout(blurCollapseTimeoutRef.current);
                blurCollapseTimeoutRef.current = setTimeout(() => {
                  if (
                    blurredByWindowSwitchRef.current ||
                    !document.hasFocus() ||
                    document.visibilityState === "hidden"
                  ) {
                    blurredByWindowSwitchRef.current = true;
                    return;
                  }
                  isActiveEditorRef.current = false;
                  lastCaretOffsetRef.current = null;
                  setIsExpanded(false);
                  if (textRef.current) {
                    const latestTitle = readEditableText(textRef.current).trim() || "New Item";
                    setLocalTitle(latestTitle);
                    latestDraftTitleRef.current = latestTitle;
                  }
                  if (hasEditedRef.current) {
                    hasEditedRef.current = false;
                    setRenderKey((k) => k + 1);
                  }
                }, 40);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;

                if (
                  hotkeysEnabled &&
                  e.shiftKey &&
                  e.key === "ArrowUp" &&
                  !disabledHotkeys?.includes("focus_up")
                ) {
                  e.preventDefault();
                  saveCurrentText();
                  const inputs = Array.from(
                    document.querySelectorAll(".task-input-field")
                  ) as HTMLElement[];
                  const idx = inputs.findIndex((el) => el.getAttribute("data-task-id") === task.id);
                  if (idx > 0) inputs[idx - 1].focus();
                  return;
                }
                if (
                  hotkeysEnabled &&
                  e.shiftKey &&
                  e.key === "ArrowDown" &&
                  !disabledHotkeys?.includes("focus_down")
                ) {
                  e.preventDefault();
                  saveCurrentText();
                  const focusNext = () => {
                    const inputs = Array.from(
                      document.querySelectorAll(".task-input-field")
                    ) as HTMLElement[];
                    const idx = inputs.findIndex(
                      (el) => el.getAttribute("data-task-id") === task.id
                    );
                    if (idx !== -1 && idx < inputs.length - 1) inputs[idx + 1].focus();
                  };

                  if (!isFlatList && isCollapsed && hasChildren) {
                    const newVal = false;
                    if (viewMode === "focus") {
                      onUpdate(task.id, { is_collapsed: newVal });
                    } else {
                      setLocalCollapsed(newVal);
                      const stored = localStorage.getItem("chronoa_archive_collapsed");
                      const parsed = stored ? JSON.parse(stored) : {};
                      parsed[task.id] = newVal;
                      localStorage.setItem("chronoa_archive_collapsed", JSON.stringify(parsed));
                    }
                    setTimeout(focusNext, 50);
                  } else {
                    focusNext();
                  }
                  return;
                }

                if (
                  hotkeysEnabled &&
                  e.altKey &&
                  e.key === "ArrowUp" &&
                  !disabledHotkeys?.includes("up")
                ) {
                  e.preventDefault();
                  saveCurrentText();
                  if (canMoveUp) onMoveUp(task);
                  return;
                }
                if (
                  hotkeysEnabled &&
                  e.altKey &&
                  e.key === "ArrowDown" &&
                  !disabledHotkeys?.includes("down")
                ) {
                  e.preventDefault();
                  saveCurrentText();
                  if (canMoveDown) onMoveDown(task);
                  return;
                }

                if (e.key === "Enter") {
                  if (e.ctrlKey || e.metaKey) {
                    if (hotkeysEnabled && !disabledHotkeys?.includes("new_sibling")) {
                      e.preventDefault();
                      saveCurrentText();
                      onAdd(task.parent_id, task);
                    }
                  } else if (e.shiftKey) {
                    e.preventDefault();
                    hasEditedRef.current = true;
                    let inserted = false;
                    try {
                      inserted = document.execCommand("insertText", false, "\n");
                    } catch {
                      inserted = false;
                    }
                    if (!inserted && textRef.current) {
                      const sel = window.getSelection();
                      if (sel && sel.rangeCount > 0) {
                        const range = sel.getRangeAt(0);
                        range.deleteContents();
                        const nl = document.createTextNode("\n");
                        range.insertNode(nl);
                        range.setStartAfter(nl);
                        range.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(range);
                      }
                    }
                    handleInput();
                  } else {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }

                if (e.key === "Escape") {
                  if (saveTimeoutRef.current) {
                    clearTimeout(saveTimeoutRef.current);
                    saveTimeoutRef.current = null;
                  }
                  isDirtyTitleRef.current = false;
                  latestDraftTitleRef.current = latestTaskTitleRef.current;
                  e.currentTarget.textContent = latestTaskTitleRef.current;
                  e.currentTarget.blur();
                }
                if (e.key === "Tab") {
                  const isDisabledHotkey =
                    !hotkeysEnabled ||
                    (e.shiftKey
                      ? disabledHotkeys?.includes("unindent")
                      : disabledHotkeys?.includes("indent"));
                  if (!isDisabledHotkey) {
                    e.preventDefault();
                    saveCurrentText();
                    if (e.shiftKey) {
                      if (canUnindent) onUnindent(task);
                    } else {
                      if (canIndent) onIndent(task);
                    }
                  }
                }
              }}
              style={
                !isExpanded
                  ? {
                      display: "-webkit-box",
                      WebkitLineClamp: 10,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }
                  : { display: "block" }
              }
              className={`task-input-field break-words whitespace-pre-wrap flex-1 min-w-[50px] transition-all duration-200 outline-none ${titleSize} ${titleWeight} ${
                allowTextEdit
                  ? "cursor-text border-b border-transparent focus:border-[#c2956e]/30 pb-[1px]"
                  : "cursor-default"
              } ${
                isStruckThrough
                  ? "text-[#c4c0b8] dark:text-[#555] line-through"
                  : "text-[#3d3b33] dark:text-[#e0e0e0]"
              }`}
            >
              {renderTitle()}
            </span>

            {isCollapsed && descendantColors.length > 0 && (
              <div className="flex items-center gap-1 shrink-0 px-1 opacity-80">
                {descendantColors.map((c) => {
                  const colorObj = availableColors.find((ac) => ac.id === c);
                  return colorObj ? (
                    <div
                      key={c}
                      className={`w-1.5 h-1.5 rounded-full ${colorObj.bg.split(" ")[0]}`}
                    />
                  ) : null;
                })}
              </div>
            )}
          </div>

          {isOverflowing && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsExpanded(!isExpanded);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="text-[10px] text-[#c2956e] dark:text-[#b0855f] font-bold uppercase tracking-wider mt-0.5 opacity-80 md:hover:opacity-100 transition-opacity flex items-center gap-1 w-max outline-none"
            >
              {isExpanded ? "Show Less" : "Read More"}
            </button>
          )}

          {(viewMode === "archive" || (viewMode === "trash" && task.is_completed)) &&
            task.completed_at && (
              <div className="flex items-center gap-1.5 mt-1 text-[9px] font-bold text-[#c2956e] uppercase tracking-widest">
                <Clock size={10} /> Completed {new Date(task.completed_at).toLocaleDateString()} at{" "}
                {new Date(task.completed_at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
            )}

          {viewMode === "trash" && (
            <div
              className={`text-[9px] font-bold uppercase mt-1 tracking-widest flex items-center gap-1 ${
                daysLeft <= 1 ? "text-red-500" : "text-[#b0ad9a]"
              }`}
            >
              {daysLeft > 0 ? `Deletes in ${daysLeft} days` : "Deletes soon"}
            </div>
          )}
        </div>

        <div
          className={`flex items-center shrink-0 ml-auto gap-1 transition-opacity duration-200 ${
            isMenuOpen ? "opacity-100" : "opacity-100 lg:opacity-40 lg:group-hover:opacity-100"
          }`}
        >
          {viewMode === "focus" && showManagementActions && !disableMenu && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (isDirtyTitleRef.current || document.activeElement === textRef.current) {
                  saveCurrentText();
                }
                onAdd(task.parent_id, task);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-[#c4c0b8] md:hover:text-[#c2956e] md:hover:bg-[#c2956e]/10 transition-all"
            >
              <Plus size={18} />
            </button>
          )}

          {!disableMenu && (
            <button
              onClick={toggleMenu}
              onPointerDown={(e) => e.stopPropagation()}
              className={`menu-toggle-btn w-8 h-8 flex items-center justify-center rounded-lg text-[#c4c0b8] md:hover:text-[#3d3b33] md:dark:hover:text-white md:hover:bg-[#ebe8e2] md:dark:hover:bg-[#333] transition-all ${
                isMenuOpen ? "bg-[#ebe8e2] dark:bg-[#333] text-[#3d3b33] dark:text-white" : ""
              }`}
            >
              <MoreVertical size={16} />
            </button>
          )}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {!isFlatList && !isCollapsed && hasChildren && (
          <motion.div
            key={`children-${task.id}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
            exit={{ height: 0, opacity: 0, overflow: "hidden" }}
            style={{ overflow: "hidden" }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="ml-[34px] mt-[1px] mb-[2px] pl-4 border-l border-[#ebe8e2] dark:border-[#2a2a2a] space-y-[1px]">
              {viewMode === "focus" && !isSandbox ? (
                <SortableContext
                  id={`sortable-${task.id}`}
                  items={task.children!.map((c) => c.id)}
                  strategy={verticalListSortingStrategy}
                >
                  {renderChildren()}
                </SortableContext>
              ) : (
                renderChildren()
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {renderContextMenu()}
    </div>
  );
}