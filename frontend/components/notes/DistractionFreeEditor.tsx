// frontend/components/notes/DistractionFreeEditor.tsx
"use client";

import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useUiStore } from "@/store/uiStore";
import { useEditor, EditorContent, NodeViewWrapper, NodeViewContent, ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Heading from "@tiptap/extension-heading";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import { DOMParser as PMDOMParser, DOMSerializer as PMDOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Extension } from "@tiptap/core";
import {
  flushOfflineNotesKeepalive,
  hasPendingOfflineNote,
  subscribeOfflineQueueStatus,
} from "@/lib/notesSync";
import {
  Clock,
  Bold,
  Italic,
  Underline as UnderlineIcon,
  List,
  ListOrdered,
  Heading1,
  Heading2,
  Maximize,
  Minimize,
  Link as LinkIcon,
  ChevronDown,
  ChevronRight,
  Check,
} from "lucide-react";

interface EditorProps {
  initialContent: string;
  isEditable?: boolean;
  onSave: (content: string, noteType?: "notes" | "journal") => void | Promise<boolean | void>;
  onLiveChange?: (content: string, noteType?: "notes" | "journal") => void;
  noteType?: "notes" | "journal";
  entryDate?: string;
  syncItemId?: string;
  isSandbox?: boolean;
  shouldFocusOnMount?: boolean;
  editorStateKey?: string;
  deferMount?: boolean;
  isClosingMobile?: boolean;
  mobileToolbarContainer?: HTMLElement | null;
  onRequestImmediateHydrate?: () => void;
}

type ActiveStates = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  heading1: boolean;
  heading2: boolean;
  bulletList: boolean;
  orderedList: boolean;
  link: boolean;
};

const PROMPTS = [
  "What are you grateful for today?",
  "What's on your mind right now?",
  "Describe a small win from today.",
  "What is one thing you learned recently?",
  "How are you feeling at this exact moment?",
  "What would make tomorrow a great day?",
  "Write about a moment that brought you peace.",
  "What are your main intentions for today?",
];

const BLOCK_CHILD_SELECTOR =
  "p, div, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, table, hr";

const isVisuallyEmptyElement = (el: Element): boolean => {
  const text = (el.textContent || "").replace(/\u00A0/g, " ").trim();
  if (text.length > 0) return false;
  return !el.querySelector("img, video, audio, svg, iframe, hr, table");
};

const hasExplicitZeroMarginBottom = (styleAttr: string | null): boolean => {
  if (!styleAttr) return false;
  let zeroBottom = false;
  styleAttr.split(";").forEach((decl) => {
    const idx = decl.indexOf(":");
    if (idx === -1) return;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim().toLowerCase().replace(/!important/g, "").trim();
    if (prop === "margin-bottom") {
      zeroBottom = /^0(?:px|pt|em|rem|%)?$/.test(val);
    } else if (prop === "margin") {
      const parts = val.split(/\s+/);
      const bottomVal = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[0] : parts[2];
      if (bottomVal) zeroBottom = /^0(?:px|pt|em|rem|%)?$/.test(bottomVal);
    }
  });
  return zeroBottom;
};

const hasPreWhiteSpace = (el: Element): boolean => {
  const styleAttr = el.getAttribute("style");
  if (!styleAttr) return false;
  return /white-space\s*:\s*(pre|pre-wrap|pre-line|break-spaces)/i.test(styleAttr);
};

// Split a <p> containing <br> tags into separate <p> / empty <p></p> nodes while keeping inline styles
const splitParagraphAtLineBreaks = (doc: Document, p: HTMLElement): HTMLElement[] => {
  const fromDiv = p.getAttribute("data-chronoa-from-div");
  const zeroMb = p.getAttribute("data-chronoa-zero-mb");

  const makeParagraph = () => {
    const el = doc.createElement("p");
    if (fromDiv) el.setAttribute("data-chronoa-from-div", fromDiv);
    if (zeroMb) el.setAttribute("data-chronoa-zero-mb", zeroMb);
    return el;
  };

  const results: HTMLElement[] = [];
  let currentP = makeParagraph();
  const inlineStack: Element[] = [];
  let cloneCounter = 0;

  const getAppendTarget = (): HTMLElement => {
    let target: HTMLElement = currentP;
    for (const wrapper of inlineStack) {
      const wrapperId = wrapper.getAttribute("data-chronoa-clone-id") || "";
      const last = target.lastElementChild;
      if (last && last.getAttribute("data-chronoa-clone-src") === wrapperId) {
        target = last as HTMLElement;
      } else {
        const clone = wrapper.cloneNode(false) as HTMLElement;
        clone.removeAttribute("data-chronoa-clone-id");
        clone.setAttribute("data-chronoa-clone-src", wrapperId);
        target.appendChild(clone);
        target = clone;
      }
    }
    return target;
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const elem = node as Element;
      if (elem.tagName === "BR") {
        results.push(currentP);
        currentP = makeParagraph();
        return;
      }
      const id = String(++cloneCounter);
      elem.setAttribute("data-chronoa-clone-id", id);
      inlineStack.push(elem);
      Array.from(elem.childNodes).forEach(walk);
      inlineStack.pop();
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue || "";
      if (val.length > 0) {
        getAppendTarget().appendChild(doc.createTextNode(val));
      }
    }
  };

  Array.from(p.childNodes).forEach(walk);
  results.push(currentP);

  results.forEach((para) => {
    para.querySelectorAll("[data-chronoa-clone-src]").forEach((el) => {
      el.removeAttribute("data-chronoa-clone-src");
    });
    if (isVisuallyEmptyElement(para)) {
      para.innerHTML = "";
    }
  });

  // Drop the single invisible HTML trailing <br> at the end of a paragraph
  if (results.length > 1 && isVisuallyEmptyElement(results[results.length - 1])) {
    results.pop();
  }

  return results;
};

// Sanitize HTML and preserve collapsed heading visibility so the static slide-in preview matches TipTap
const buildPreviewHtml = (rawHtml: string): string => {
  const safeInput = (rawHtml || "<p></p>")
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, 'href="#"');

  if (typeof window === "undefined" || !safeInput.includes('data-collapsed="true"')) {
    return safeInput;
  }

  try {
    const doc = new DOMParser().parseFromString(safeInput, "text/html");
    let currentCollapseLevel: number | null = null;

    Array.from(doc.body.children).forEach((el) => {
      const tag = el.tagName;
      if (tag === "H1" || tag === "H2") {
        const level = tag === "H1" ? 1 : 2;
        if (currentCollapseLevel !== null && level <= currentCollapseLevel) {
          currentCollapseLevel = null;
        }
        if (currentCollapseLevel === null && el.getAttribute("data-collapsed") === "true") {
          currentCollapseLevel = level;
          el.classList.add(
            "border-b-2",
            "border-dashed",
            "border-[#c2956e]/40",
            "dark:border-[#b0855f]/40",
            "pb-1",
            "mb-2",
            "inline-block",
            "w-full"
          );
        }
      } else if (currentCollapseLevel !== null) {
        el.classList.add("hidden-by-collapse");
      }
    });

    return doc.body.innerHTML;
  } catch {
    return safeInput;
  }
};

// Clean external styles/colors while preserving blank lines from external websites and editors
const sanitizePastedHTML = (html: string): string => {
  if (typeof window === "undefined" || !html) return html;

  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const isInternalProseMirror =
      html.includes("data-pm-slice") || doc.querySelector("[data-pm-slice]") !== null;

    doc.querySelectorAll("style, meta, link, script, title, br.Apple-interchange-newline").forEach((el) =>
      el.remove()
    );

    if (!isInternalProseMirror) {
      // Preserve literal newlines inside white-space: pre / pre-wrap / pre-line containers before stripping styles
      doc.body.querySelectorAll("*").forEach((el) => {
        if (el.closest("pre") || !hasPreWhiteSpace(el)) return;

        const textNodes: Text[] = [];
        const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let curr = walker.nextNode() as Text | null;
        while (curr) {
          const parentEl = curr.parentElement;
          if (!parentEl?.closest("pre") && /[\r\n]/.test(curr.nodeValue || "")) {
            textNodes.push(curr);
          }
          curr = walker.nextNode() as Text | null;
        }

        if (textNodes.length === 0) return;
        const hasVisibleText = (el.textContent || "").trim().length > 0;

        textNodes.forEach((textNode, idx) => {
          let val = (textNode.nodeValue || "").replace(/\r\n?/g, "\n");
          if (hasVisibleText) {
            if (idx === 0 && textNode === el.firstChild) {
              val = val.replace(/^\n/, "");
            }
            if (idx === textNodes.length - 1 && textNode === el.lastChild) {
              val = val.replace(/\n$/, "");
            }
          }
          if (!val.includes("\n")) {
            textNode.nodeValue = val;
            return;
          }

          const parts = val.split("\n");
          const frag = doc.createDocumentFragment();
          parts.forEach((part, partIdx) => {
            if (partIdx > 0) {
              frag.appendChild(doc.createElement("br"));
            }
            if (part.length > 0) {
              frag.appendChild(doc.createTextNode(part));
            }
          });
          textNode.parentNode?.replaceChild(frag, textNode);
        });
      });
    }

    doc.body.querySelectorAll("*").forEach((el) => {
      if (!isInternalProseMirror && el.tagName === "P" && hasExplicitZeroMarginBottom(el.getAttribute("style"))) {
        el.setAttribute("data-chronoa-zero-mb", "1");
      }

      el.removeAttribute("class");
      el.removeAttribute("bgcolor");

      const style = el.getAttribute("style");
      if (style) {
        const kept: string[] = [];
        style.split(";").forEach((decl) => {
          const idx = decl.indexOf(":");
          if (idx === -1) return;
          const prop = decl.slice(0, idx).trim().toLowerCase();
          if (
            prop === "font-weight" ||
            prop === "font-style" ||
            prop === "text-decoration" ||
            prop === "text-decoration-line"
          ) {
            kept.push(decl.trim());
          }
        });
        if (kept.length > 0) {
          el.setAttribute("style", kept.join("; "));
        } else {
          el.removeAttribute("style");
        }
      }
    });

    doc.body.querySelectorAll("font, mark").forEach((el) => {
      const parent = el.parentNode;
      if (!parent) return;
      while (el.firstChild) {
        parent.insertBefore(el.firstChild, el);
      }
      parent.removeChild(el);
    });

    if (!isInternalProseMirror) {
      // Chronoa supports H1/H2; preserve H3-H6 visually as bold paragraphs with spacing
      doc.body.querySelectorAll("h3, h4, h5, h6").forEach((heading) => {
        const p = doc.createElement("p");
        const hasSingleStrong =
          heading.children.length === 1 &&
          (heading.firstElementChild?.tagName === "STRONG" || heading.firstElementChild?.tagName === "B") &&
          (heading.textContent || "").trim() === (heading.firstElementChild.textContent || "").trim();

        if (hasSingleStrong) {
          while (heading.firstChild) p.appendChild(heading.firstChild);
        } else {
          const strong = doc.createElement("strong");
          while (heading.firstChild) strong.appendChild(heading.firstChild);
          p.appendChild(strong);
        }
        heading.parentNode?.replaceChild(p, heading);
      });

      // Normalize leaf <div> elements (Apple Notes, Gmail, pre-wrap wrappers) into <p> tags
      Array.from(doc.body.querySelectorAll("div"))
        .reverse()
        .forEach((div) => {
          if (div.closest("pre")) return;
          if (div.querySelector(BLOCK_CHILD_SELECTOR)) return;

          if (isVisuallyEmptyElement(div)) {
            const brCount = div.querySelectorAll("br").length;
            const spacerCount = Math.max(1, brCount);
            const frag = doc.createDocumentFragment();
            for (let i = 0; i < spacerCount; i++) {
              const spacer = doc.createElement("p");
              spacer.setAttribute("data-chronoa-explicit-spacer", "1");
              frag.appendChild(spacer);
            }
            div.parentNode?.replaceChild(frag, div);
            return;
          }

          const p = doc.createElement("p");
          p.setAttribute("data-chronoa-from-div", "1");
          while (div.firstChild) p.appendChild(div.firstChild);
          div.parentNode?.replaceChild(p, div);
        });

      // Wrap pure inline fragments containing <br> (e.g. a top-level white-space: pre-wrap <span>)
      const hasTopLevelBlock = Array.from(doc.body.children).some((c) => c.matches(BLOCK_CHILD_SELECTOR));
      if (!hasTopLevelBlock && doc.body.querySelector("br")) {
        const p = doc.createElement("p");
        p.setAttribute("data-chronoa-from-div", "1");
        while (doc.body.firstChild) p.appendChild(doc.body.firstChild);
        doc.body.appendChild(p);
      }

      // Normalize empty <p> / <p><br></p> and split <p> tags that use <br> for line breaks
      Array.from(doc.body.querySelectorAll("p")).forEach((p) => {
        if (p.closest("pre, li, blockquote, td, th")) return;

        if (isVisuallyEmptyElement(p)) {
          const brCount = p.querySelectorAll("br").length;
          const spacerCount = Math.max(1, brCount);
          const frag = doc.createDocumentFragment();
          for (let i = 0; i < spacerCount; i++) {
            const spacer = doc.createElement("p");
            spacer.setAttribute("data-chronoa-explicit-spacer", "1");
            frag.appendChild(spacer);
          }
          p.parentNode?.replaceChild(frag, p);
          return;
        }

        if (p.querySelector("br")) {
          const splitParagraphs = splitParagraphAtLineBreaks(doc, p);
          const frag = doc.createDocumentFragment();
          splitParagraphs.forEach((sp) => {
            if (isVisuallyEmptyElement(sp)) {
              sp.setAttribute("data-chronoa-explicit-spacer", "1");
            }
            frag.appendChild(sp);
          });
          p.parentNode?.replaceChild(frag, p);
        }
      });

      // If external website HTML uses standard <p> margins instead of explicit blank paragraphs, preserve gaps
      const hasExplicitSpacers = doc.body.querySelector("[data-chronoa-explicit-spacer]") !== null;
      if (!hasExplicitSpacers) {
        const containers: Element[] = [doc.body, ...Array.from(doc.body.querySelectorAll("div, section, article, main"))];
        containers.forEach((container) => {
          if (container.closest("li, ul, ol, blockquote, pre, td, th")) return;
          const children = Array.from(container.children);
          for (let i = 0; i < children.length - 1; i++) {
            const curr = children[i];
            const next = children[i + 1];
            if (
              curr.tagName === "P" &&
              next.tagName === "P" &&
              !isVisuallyEmptyElement(curr) &&
              !isVisuallyEmptyElement(next) &&
              !curr.hasAttribute("data-chronoa-from-div") &&
              !next.hasAttribute("data-chronoa-from-div") &&
              !curr.hasAttribute("data-chronoa-zero-mb")
            ) {
              const spacer = doc.createElement("p");
              container.insertBefore(spacer, next);
            }
          }
        });
      }

      doc.body
        .querySelectorAll("[data-chronoa-explicit-spacer], [data-chronoa-from-div], [data-chronoa-zero-mb], [data-chronoa-clone-id]")
        .forEach((el) => {
          el.removeAttribute("data-chronoa-explicit-spacer");
          el.removeAttribute("data-chronoa-from-div");
          el.removeAttribute("data-chronoa-zero-mb");
          el.removeAttribute("data-chronoa-clone-id");
        });
    }

    return doc.body.innerHTML;
  } catch {
    return html;
  }
};

// ProseMirror plugin to seamlessly auto-merge adjacent lists of the same type.
const MergeListsPlugin = Extension.create({
  name: "mergeLists",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("mergeLists"),
        appendTransaction(transactions, oldState, newState) {
          const tr = newState.tr;
          let modified = false;
          newState.doc.descendants((node, pos) => {
            if (node.type.name === "orderedList" || node.type.name === "bulletList") {
              const nextNode = newState.doc.nodeAt(pos + node.nodeSize);
              if (nextNode && nextNode.type.name === node.type.name) {
                tr.join(pos + node.nodeSize);
                modified = true;
              }
            }
          });
          return modified ? tr : null;
        },
      }),
    ];
  },
});

// The Collapsible Heading Extension
const CollapsibleHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      collapsed: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-collapsed") === "true",
        renderHTML: (attributes) => {
          if (!attributes.collapsed) return {};
          return { "data-collapsed": "true" };
        },
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(HeadingNodeView);
  },
});

// The Interactive Heading Node View
const HeadingNodeView = (props: any) => {
  const { node, updateAttributes, editor } = props;
  const { level, collapsed } = node.attrs;
  const isEditable = editor.isEditable;
  const Tag = `h${level}` as any;

  return (
    <NodeViewWrapper className="relative group">
      {isEditable && (
        <div
          contentEditable={false}
          role="button"
          tabIndex={-1}
          aria-label={collapsed ? "Expand section" : "Collapse section"}
          className="absolute -left-5 lg:-left-8 top-1/2 -translate-y-1/2 cursor-pointer opacity-50 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 transition-opacity text-[#b0ad9a] hover:text-[#c2956e] p-1 z-10"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            updateAttributes({ collapsed: !collapsed });
          }}
        >
          {collapsed ? <ChevronRight size={18} /> : <ChevronDown size={18} />}
        </div>
      )}
      <NodeViewContent
        as={Tag}
        className={
          collapsed
            ? "border-b-2 border-dashed border-[#c2956e]/40 dark:border-[#b0855f]/40 pb-1 mb-2 inline-block w-full"
            : ""
        }
      />
    </NodeViewWrapper>
  );
};

// Plugin to hide trailing elements up to the next highest or identical heading
const CollapsePluginKey = new PluginKey("collapsePlugin");
const CollapsePlugin = Extension.create({
  name: "collapsePlugin",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: CollapsePluginKey,
        state: {
          init() {
            return DecorationSet.empty;
          },
          apply(tr, oldSet, oldState, newState) {
            const decos: Decoration[] = [];
            let currentCollapseLevel: number | null = null;

            newState.doc.forEach((node, offset) => {
              if (node.type.name === "heading") {
                const level = node.attrs.level;
                if (currentCollapseLevel !== null && level <= currentCollapseLevel) {
                  currentCollapseLevel = null;
                }

                if (currentCollapseLevel === null && node.attrs.collapsed) {
                  currentCollapseLevel = level;
                }
              } else {
                if (currentCollapseLevel !== null) {
                  decos.push(
                    Decoration.node(offset, offset + node.nodeSize, {
                      class: "hidden-by-collapse",
                    })
                  );
                }
              }
            });

            return DecorationSet.create(newState.doc, decos);
          },
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});

const Divider = () => <div className="w-px h-4 bg-[#e0ddd5] dark:bg-[#333] mx-0.5 shrink-0 self-center" />;

const EditorZoomControl = ({
  zoom,
  onChange,
  preventFocus = false,
}: {
  zoom: number;
  onChange: (next: number) => void;
  preventFocus?: boolean;
}) => {
  const bind = (fn: () => void) =>
    preventFocus
      ? {
          onPointerDown: (e: React.PointerEvent) => {
            e.preventDefault();
            e.stopPropagation();
            fn();
          },
        }
      : { onClick: fn };

  return (
    <div className="flex items-center gap-1 bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#2a2a2a] px-2 py-1 rounded-xl shrink-0">
      <button
        {...bind(() => onChange(Math.max(50, zoom - 10)))}
        className="text-[#888] hover:text-[#c2956e] dark:hover:text-[#d1a784] text-sm font-bold leading-none transition-colors w-4 text-center select-none cursor-pointer"
      >
        −
      </button>
      <span className="text-[9px] font-bold text-[#3d3b33] dark:text-[#f0f0f0] w-7 text-center tabular-nums">
        {zoom}%
      </span>
      <button
        {...bind(() => onChange(Math.min(200, zoom + 10)))}
        className="text-[#888] hover:text-[#c2956e] dark:hover:text-[#d1a784] text-sm font-bold leading-none transition-colors w-4 text-center select-none cursor-pointer"
      >
        +
      </button>
    </div>
  );
};

// Anchored inside <main> during mobile slide-in/out so the formatting bar moves in lockstep with the sheet
const MobileToolbarShell = ({ onTap }: { onTap?: () => void }) => (
  <div
    onClick={() => onTap?.()}
    className="chronoa-mobile-toolbar md:hidden absolute bottom-0 left-0 right-0 z-[90] bg-[#fdfbf7]/[0.98] dark:bg-[#1a1a1a]/[0.98] border-t border-[#e0ddd5] dark:border-[#2a2a2a] shadow-[0_-4px_24px_rgba(0,0,0,0.06)] dark:shadow-[0_-4px_24px_rgba(0,0,0,0.45)] flex items-center gap-1.5 px-3 pt-1.5"
    style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))" }}
  >
    <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0 text-[#888] dark:text-[#999]">
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <Bold size={16} />
      </span>
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <Italic size={16} />
      </span>
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <UnderlineIcon size={16} />
      </span>
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <LinkIcon size={16} />
      </span>
      <Divider />
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <Heading1 size={16} />
      </span>
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <Heading2 size={16} />
      </span>
      <Divider />
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <List size={16} />
      </span>
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <ListOrdered size={16} />
      </span>
      <Divider />
      <span className="flex items-center justify-center w-9 h-9 rounded-xl shrink-0">
        <Clock size={16} />
      </span>
    </div>
  </div>
);

function EditorPreview({
  initialContent,
  isEditable = true,
  noteType = "notes",
  isSandbox = false,
  placeholder,
  mobileToolbarContainer,
  onRequestImmediateHydrate,
}: {
  initialContent: string;
  isEditable?: boolean;
  noteType?: "notes" | "journal";
  isSandbox?: boolean;
  placeholder: string;
  mobileToolbarContainer?: HTMLElement | null;
  onRequestImmediateHydrate?: () => void;
}) {
  const { journalZoom, setJournalZoom } = useUiStore();
  const previewHtml = useMemo(() => buildPreviewHtml(initialContent), [initialContent]);
  const isEmptyPreview = useMemo(() => {
    const plain = (initialContent || "").replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, "").trim();
    return plain === "";
  }, [initialContent]);

  const showPlaceholder = Boolean(placeholder) && noteType === "journal" && isEmptyPreview;

  return (
    <div className={`chronoa-editor-root relative w-full flex flex-col gap-2 h-full ${isSandbox ? "md:gap-10" : "md:gap-4"}`}>
      {!isSandbox && (
        <div className="md:hidden flex w-full justify-between items-center gap-1.5 z-10 mt-2 mb-0">
          <span className="text-[9px] font-bold uppercase tracking-widest whitespace-nowrap transition-colors pl-1 text-[#c4c0b8] dark:text-[#555]">
            Saved
          </span>
          <div className="flex items-center gap-1.5">
            <EditorZoomControl zoom={journalZoom} onChange={setJournalZoom} preventFocus={isEditable} />
          </div>
        </div>
      )}

      {!isSandbox && isEditable && mobileToolbarContainer &&
        createPortal(<MobileToolbarShell onTap={onRequestImmediateHydrate} />, mobileToolbarContainer)}

      <div
        className="relative w-full flex-1 flex flex-col cursor-text select-text"
        style={{ fontSize: `${(journalZoom / 100) * 1.05}rem`, fontFamily: "inherit" }}
        onClick={() => onRequestImmediateHydrate?.()}
      >
        {showPlaceholder && (
          <div className="absolute top-0 left-0 pointer-events-none text-[#c4c0b8] dark:text-[#666] opacity-70 italic w-full leading-[1.45]">
            {placeholder}
          </div>
        )}
        <div
          className="chronoa-editor chronoa-editor-preview select-text w-full flex-1 h-full min-h-[70vh] text-[#3d3b33] dark:text-[#e0e0e0] pb-[48vh] md:pb-[30vh] cursor-text"
          dangerouslySetInnerHTML={{ __html: previewHtml }}
        />
      </div>
    </div>
  );
}

function DistractionFreeEditorInner({
  initialContent,
  isEditable = true,
  onSave,
  onLiveChange,
  noteType = "notes",
  entryDate,
  syncItemId,
  isSandbox = false,
  shouldFocusOnMount = false,
  editorStateKey,
  isClosingMobile = false,
  mobileToolbarContainer,
  placeholder,
}: EditorProps & { placeholder: string }) {
  const {
    journalZoom,
    setJournalZoom,
    isEditorFullscreen,
    toggleEditorFullscreen,
    mobileNoteOpen,
  } = useUiStore();

  const [mounted, setMounted] = useState(false);
  const [saveStatus, setSaveStatus] = useState("Saved");
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const liveThrottleTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastLiveSentAtRef = useRef(0);
  const firstDirtyAtRef = useRef(0);
  const isUnmountedRef = useRef(false);
  const isDirtyRef = useRef(false);
  const lastAppliedPropContentRef = useRef<string>(initialContent || "<p></p>");

  const [isMobileKeyboardOpen, setIsMobileKeyboardOpen] = useState(false);
  const [isTitleFocused, setIsTitleFocused] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );

  const mobileBarRef = useRef<HTMLDivElement>(null);
  const baselineHeightRef = useRef<number>(typeof window !== "undefined" ? window.innerHeight : 800);
  const isMobileKeyboardOpenRef = useRef(false);
  const wasKeyboardOpenOnCloseRef = useRef(false);
  const prevClosingMobileRef = useRef(false);

  const onSaveRef = useRef(onSave);
  const onLiveChangeRef = useRef(onLiveChange);
  const noteTypeRef = useRef(noteType);
  const syncItemIdRef = useRef(syncItemId);
  const editorStateKeyRef = useRef(editorStateKey);
  const isSandboxRef = useRef(isSandbox);
  const isEditableRef = useRef(isEditable);
  const commitSaveRef = useRef<(ed: ReturnType<typeof useEditor>) => void>(() => {});

  useEffect(() => {
    setMounted(true);
    baselineHeightRef.current = window.innerHeight;
    const handleResize = () => setIsMobileViewport(window.innerWidth < 768);
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    onLiveChangeRef.current = onLiveChange;
  }, [onLiveChange]);

  useEffect(() => {
    noteTypeRef.current = noteType;
  }, [noteType]);

  useEffect(() => {
    syncItemIdRef.current = syncItemId;
  }, [syncItemId]);

  useEffect(() => {
    editorStateKeyRef.current = editorStateKey;
  }, [editorStateKey]);

  useEffect(() => {
    isSandboxRef.current = isSandbox;
  }, [isSandbox]);

  useEffect(() => {
    isEditableRef.current = isEditable;
  }, [isEditable]);

  const updateSaveStatusFromQueue = useCallback((hadFailures: boolean) => {
    if (isUnmountedRef.current || isSandboxRef.current) return;
    if (isDirtyRef.current || saveTimeoutRef.current) return;

    const id = syncItemIdRef.current;
    if (!id || !hasPendingOfflineNote(noteTypeRef.current, id)) {
      setSaveStatus("Saved");
      return;
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setSaveStatus("Offline");
      return;
    }

    setSaveStatus(hadFailures ? "Saved locally" : "Saving...");
  }, []);

  const commitEditorSave = useCallback(
    (ed: ReturnType<typeof useEditor>) => {
      if (!ed || ed.isDestroyed || !isEditableRef.current) return;
      saveTimeoutRef.current = null;
      firstDirtyAtRef.current = 0;

      const html = ed.getHTML();
      isDirtyRef.current = false;
      lastAppliedPropContentRef.current = html;

      const result = onSaveRef.current(html, noteTypeRef.current);
      if (result && typeof (result as Promise<unknown>).then === "function") {
        (result as Promise<boolean | void>).then(
          (synced) => {
            if (isUnmountedRef.current || isDirtyRef.current || saveTimeoutRef.current) return;
            if (synced === true) {
              setSaveStatus("Saved");
              return;
            }
            updateSaveStatusFromQueue(synced === false);
          },
          () => {
            if (isUnmountedRef.current || isDirtyRef.current || saveTimeoutRef.current) return;
            setSaveStatus(
              typeof navigator !== "undefined" && !navigator.onLine
                ? "Offline"
                : "Saved locally"
            );
          }
        );
      } else if (!isUnmountedRef.current) {
        setSaveStatus("Saved");
      }
    },
    [updateSaveStatusFromQueue]
  );

  useEffect(() => {
    commitSaveRef.current = commitEditorSave;
  }, [commitEditorSave]);

  useEffect(() => {
    if (isSandbox || !isEditable || !syncItemId) return;
    updateSaveStatusFromQueue(false);
    return subscribeOfflineQueueStatus((status) => {
      updateSaveStatusFromQueue(status.hadFailures);
    });
  }, [isSandbox, isEditable, syncItemId, updateSaveStatusFromQueue]);

  if (isClosingMobile && !prevClosingMobileRef.current) {
    wasKeyboardOpenOnCloseRef.current = isMobileKeyboardOpenRef.current;
  }
  if (!isClosingMobile && prevClosingMobileRef.current) {
    wasKeyboardOpenOnCloseRef.current = false;
  }
  prevClosingMobileRef.current = isClosingMobile;

  const [activeStates, setActiveStates] = useState<ActiveStates>({
    bold: false,
    italic: false,
    underline: false,
    heading1: false,
    heading2: false,
    bulletList: false,
    orderedList: false,
    link: false,
  });

  // Track pointer interaction and restoration state to prevent unwanted scroll jumps
  const isPointerDownRef = useRef(false);
  const lastTypeTimeRef = useRef(0);
  const isRestoringStateRef = useRef(false);
  const hasRestoredStateRef = useRef(false);

  // Track clean touch taps so iOS focuses on the first tap without firing on scroll
  const touchStartRef = useRef<{ x: number; y: number; time: number; wasFocused: boolean } | null>(null);
  const lastHandledTouchEndRef = useRef(0);
  const lastTouchToolbarTriggerRef = useRef(0);

  // Track cursor selection, scroll offset, and focus state across route changes
  const latestSelectionRef = useRef<{ from: number; to: number }>({ from: 0, to: 0 });
  const lastScrollTopRef = useRef<number>(0);
  const isFocusedRef = useRef<boolean>(false);
  const lastBlurredAtRef = useRef<number>(0);
  const blurredToInputRef = useRef<boolean>(false);

  useEffect(() => {
    const handlePointerDown = () => {
      isPointerDownRef.current = true;
    };
    const handlePointerUp = () => {
      isPointerDownRef.current = false;
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("touchend", handlePointerUp);
    window.addEventListener("touchcancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("touchend", handlePointerUp);
      window.removeEventListener("touchcancel", handlePointerUp);
    };
  }, []);

  useEffect(() => {
    const scroller = document.getElementById("notes-scroll-container");
    if (!scroller) return;

    lastScrollTopRef.current = scroller.scrollTop;
    const handleScroll = () => {
      lastScrollTopRef.current = scroller.scrollTop;
    };

    scroller.addEventListener("scroll", handleScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", handleScroll);
  }, []);

  // ── Core Scroll Engine: Flawless Margin Management ─────────────────────────
  const ensureCursorVisible = useCallback((ed: ReturnType<typeof useEditor>) => {
    if (!ed || !ed.isFocused || isRestoringStateRef.current) return;

    // Do not interfere while the user holds a finger/mouse down
    if (isPointerDownRef.current) return;

    // Do not interfere if text is actively drag-selected
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;

    // On desktop, only enforce the bottom buffer while actively typing
    if (window.innerWidth >= 1024) {
      if (Date.now() - lastTypeTimeRef.current > 1000) return;
    }

    requestAnimationFrame(() => {
      try {
        const vv = window.visualViewport;
        if (!vv) return;

        const { view, state } = ed as any;
        if (!view?.docView) return;

        const pos = state.selection.to;
        const coords = view.coordsAtPos(pos);

        const isPhone = window.innerWidth < 768;
        const isTabletOrSmaller = window.innerWidth < 1024;

        let topBuffer = 100;
        if (isTabletOrSmaller && !isSandboxRef.current) {
          const mobileHeader = document.getElementById("notes-mobile-header");
          const headerBottom = mobileHeader ? mobileHeader.getBoundingClientRect().bottom : 88;
          topBuffer = headerBottom + (isPhone ? 12 : 68);
        }

        const bottomBuffer = isPhone && !isSandboxRef.current
          ? (isMobileKeyboardOpenRef.current ? 74 : 88)
          : 120;

        const safeTop = vv.offsetTop + topBuffer;
        const safeBottom = Math.max(safeTop + 36, vv.offsetTop + vv.height - bottomBuffer);

        let scrollDelta = 0;
        if (coords.bottom > safeBottom) {
          scrollDelta = coords.bottom - safeBottom;
        } else if (coords.top < safeTop) {
          scrollDelta = coords.top - safeTop;
        }

        if (scrollDelta !== 0) {
          const scrollContainer = document.getElementById("notes-scroll-container");
          if (scrollContainer) {
            scrollContainer.scrollTop += scrollDelta;
          } else {
            window.scrollBy({ top: scrollDelta });
          }
        }
      } catch (_) {}
    });
  }, []);

  const ensureCursorVisibleRef = useRef(ensureCursorVisible);
  useEffect(() => {
    ensureCursorVisibleRef.current = ensureCursorVisible;
  }, [ensureCursorVisible]);

  // ── Editor Configuration ───────────────────────────────────────────────────
  const editor = useEditor({
    editable: isEditable,
    extensions: [
      StarterKit.configure({ heading: false }),
      CollapsibleHeading.configure({ levels: [1, 2] }),
      CollapsePlugin,
      Underline,
      MergeListsPlugin,
      Link.configure({
        openOnClick: true,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          target: "_blank",
          rel: "noopener noreferrer",
        },
      }),
    ],
    content: initialContent,
    editorProps: {
      clipboardTextSerializer: (slice) => {
        return slice.content.textBetween(0, slice.content.size, "\n", (node) =>
          node.type.name === "hardBreak" ? "\n" : ""
        );
      },
      // Preserve single and consecutive blank lines when pasting plain text
      clipboardTextParser: (text, $context, _plain, view) => {
        const normalized = text.replace(/\r\n?/g, "\n");
        const { schema } = view.state;

        if ($context.parent.type.spec.code) {
          return new Slice(
            normalized ? Fragment.from(schema.text(normalized)) : Fragment.empty,
            0,
            0
          );
        }

        const hasContent = normalized.replace(/\n/g, "").length > 0;
        const trimmed = hasContent ? normalized.replace(/^\n+|\n+$/g, "") : normalized;
        const lines = trimmed.split("\n");

        const marks = $context.marks();
        const serializer = PMDOMSerializer.fromSchema(schema);
        const dom = document.createElement("div");

        lines.forEach((line) => {
          const p = document.createElement("p");
          if (line.length > 0) {
            p.appendChild(serializer.serializeNode(schema.text(line, marks)));
          }
          dom.appendChild(p);
        });

        const parser = view.someProp("clipboardParser") || PMDOMParser.fromSchema(schema);
        return parser.parseSlice(dom, { preserveWhitespace: true, context: $context });
      },
      transformPastedHTML: sanitizePastedHTML,
      attributes: {
        class:
          "chronoa-editor select-text focus:outline-none w-full flex-1 h-full min-h-[70vh] text-[#3d3b33] dark:text-[#e0e0e0] pb-[48vh] md:pb-[30vh] cursor-text",
        spellcheck: "false",
        autocorrect: "off",
        autocomplete: "off",
        "data-form-type": "other",
      },
    },
    onTransaction: ({ editor: ed }) => {
      setActiveStates({
        bold: ed.isActive("bold"),
        italic: ed.isActive("italic"),
        underline: ed.isActive("underline"),
        heading1: ed.isActive("heading", { level: 1 }),
        heading2: ed.isActive("heading", { level: 2 }),
        bulletList: ed.isActive("bulletList"),
        orderedList: ed.isActive("orderedList"),
        link: ed.isActive("link"),
      });
    },
    onFocus: ({ editor: ed }) => {
      isFocusedRef.current = true;
      blurredToInputRef.current = false;
      latestSelectionRef.current = {
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };

      // Allow iOS/Android keyboard animation and tap caret placement to settle before adjusting scroll
      setTimeout(() => ensureCursorVisibleRef.current(ed), 140);
      setTimeout(() => ensureCursorVisibleRef.current(ed), 360);
    },
    onBlur: ({ editor: ed, event }) => {
      isFocusedRef.current = false;
      lastBlurredAtRef.current = Date.now();
      const rel = (event as FocusEvent | undefined)?.relatedTarget as HTMLElement | null;
      blurredToInputRef.current = Boolean(rel && (rel.tagName === "INPUT" || rel.tagName === "TEXTAREA"));

      latestSelectionRef.current = {
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };

      if (liveThrottleTimeoutRef.current) {
        clearTimeout(liveThrottleTimeoutRef.current);
        liveThrottleTimeoutRef.current = null;
      }

      // Flush pending debounced edits immediately when leaving the editor or switching windows
      if (saveTimeoutRef.current && isEditableRef.current && !ed.isDestroyed) {
        clearTimeout(saveTimeoutRef.current);
        commitSaveRef.current(ed);
      }

      if (!isSandboxRef.current && editorStateKeyRef.current) {
        useUiStore.getState().setEditorCursorState(editorStateKeyRef.current, {
          from: ed.state.selection.from,
          to: ed.state.selection.to,
          scrollTop: lastScrollTopRef.current,
          restoreFocus: false,
        });
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      latestSelectionRef.current = {
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };
      ensureCursorVisibleRef.current(ed);
    },
    onUpdate: ({ editor: ed }) => {
      if (!isEditableRef.current) return;
      const nowMs = Date.now();
      lastTypeTimeRef.current = nowMs;
      isDirtyRef.current = true;
      if (firstDirtyAtRef.current === 0) {
        firstDirtyAtRef.current = nowMs;
      }
      latestSelectionRef.current = {
        from: ed.state.selection.from,
        to: ed.state.selection.to,
      };

      // Broadcast live changes at ~150ms cadence so other devices mirror typing as you write
      if (onLiveChangeRef.current && !isSandboxRef.current) {
        const elapsedSinceLive = nowMs - lastLiveSentAtRef.current;
        if (elapsedSinceLive >= 150) {
          if (liveThrottleTimeoutRef.current) {
            clearTimeout(liveThrottleTimeoutRef.current);
            liveThrottleTimeoutRef.current = null;
          }
          lastLiveSentAtRef.current = nowMs;
          onLiveChangeRef.current(ed.getHTML(), noteTypeRef.current);
        } else if (!liveThrottleTimeoutRef.current) {
          liveThrottleTimeoutRef.current = setTimeout(() => {
            liveThrottleTimeoutRef.current = null;
            if (!ed.isDestroyed && isEditableRef.current) {
              lastLiveSentAtRef.current = Date.now();
              onLiveChangeRef.current?.(ed.getHTML(), noteTypeRef.current);
            }
          }, 150 - elapsedSinceLive);
        }
      }

      setSaveStatus("Saving...");
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);

      if (nowMs - firstDirtyAtRef.current >= 900) {
        commitSaveRef.current(ed);
      } else {
        saveTimeoutRef.current = setTimeout(() => commitSaveRef.current(ed), 350);
      }

      ensureCursorVisibleRef.current(ed);
    },
    immediatelyRender: false,
  });

  const flushPendingSave = useCallback(() => {
    if (liveThrottleTimeoutRef.current) {
      clearTimeout(liveThrottleTimeoutRef.current);
      liveThrottleTimeoutRef.current = null;
    }
    if (saveTimeoutRef.current && editor && !editor.isDestroyed && isEditableRef.current) {
      clearTimeout(saveTimeoutRef.current);
      commitSaveRef.current(editor);
    }
  }, [editor]);

  // Keep editable state synchronized without emitting spurious updates
  useEffect(() => {
    if (editor && editor.isEditable !== isEditable) {
      editor.setEditable(isEditable, false);
    }
  }, [editor, isEditable]);

  // Restore cursor position, focus, and scroll position when returning from another tab
  useEffect(() => {
    if (!editor || hasRestoredStateRef.current) return;
    hasRestoredStateRef.current = true;

    if (isSandbox || shouldFocusOnMount || !editorStateKey) return;

    const saved = useUiStore.getState().editorCursorStates[editorStateKey];
    if (!saved) return;

    isRestoringStateRef.current = true;
    const docSize = editor.state.doc.content.size;
    const safeFrom = Math.min(Math.max(0, saved.from), docSize);
    const safeTo = Math.min(Math.max(0, saved.to), docSize);

    latestSelectionRef.current = { from: safeFrom, to: safeTo };
    const isDesktop = window.innerWidth >= 1024;
    if (isDesktop) {
      lastScrollTopRef.current = saved.scrollTop;
    }

    requestAnimationFrame(() => {
      if (editor.isDestroyed) {
        isRestoringStateRef.current = false;
        return;
      }

      try {
        editor.commands.setTextSelection({ from: safeFrom, to: safeTo });
        if (saved.restoreFocus && isDesktop) {
          editor.view.dom.focus({ preventScroll: true });
        }
      } catch (_) {}

      if (isDesktop) {
        const scroller = document.getElementById("notes-scroll-container");
        if (scroller) scroller.scrollTop = saved.scrollTop;

        setTimeout(() => {
          const scroller2 = document.getElementById("notes-scroll-container");
          if (scroller2) scroller2.scrollTop = saved.scrollTop;
          isRestoringStateRef.current = false;
        }, 120);
      } else {
        setTimeout(() => {
          isRestoringStateRef.current = false;
        }, 120);
      }
    });
  }, [editor, editorStateKey, isSandbox, shouldFocusOnMount]);

  // Apply remote updates even if the editor is focused, as long as there are no unsaved local edits
  useEffect(() => {
    if (!editor || initialContent === undefined) return;
    const targetHtml = initialContent || "<p></p>";
    if (isDirtyRef.current || saveTimeoutRef.current) return;
    if (targetHtml === lastAppliedPropContentRef.current) return;

    const currentHTML = editor.getHTML();
    if (currentHTML === targetHtml) {
      lastAppliedPropContentRef.current = targetHtml;
      return;
    }

    const wasFocused = editor.isFocused;
    const { from, to } = editor.state.selection;
    editor.commands.setContent(targetHtml, { emitUpdate: false });
    lastAppliedPropContentRef.current = targetHtml;

    if (wasFocused) {
      const maxPos = editor.state.doc.content.size;
      try {
        editor.commands.setTextSelection({
          from: Math.min(from, maxPos),
          to: Math.min(to, maxPos),
        });
      } catch (_) {}
    }
  }, [initialContent, editor]);

  // Flush pending saves before browser backgrounding, tab switch, or page close
  useEffect(() => {
    if (!editor || !isEditable) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushPendingSave();
      }
    };

    const handlePageUnload = () => {
      flushPendingSave();
      if (!isSandboxRef.current) {
        flushOfflineNotesKeepalive();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageUnload);
    window.addEventListener("beforeunload", handlePageUnload);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageUnload);
      window.removeEventListener("beforeunload", handlePageUnload);
    };
  }, [editor, isEditable, flushPendingSave]);

  // Explicit programmatic focus helper (used by desktop container clicks and Enter on note title)
  useEffect(() => {
    const handleFocus = () => {
      if (!editor || !isEditable) return;

      const selection = window.getSelection();
      if (selection && selection.toString().length > 0) {
        return;
      }

      editor.commands.focus("end", { scrollIntoView: false });
      editor.view.dom.focus({ preventScroll: true });
    };
    window.addEventListener("focus-editor", handleFocus);
    return () => window.removeEventListener("focus-editor", handleFocus);
  }, [editor, isEditable]);

  // Synchronous clean-tap focus dispatched from outer scroll container on mobile/desktop
  useEffect(() => {
    const handleOuterTap = () => {
      if (!editor || !isEditable) return;
      lastHandledTouchEndRef.current = Date.now();
      editor.commands.focus("end", { scrollIntoView: false });
      editor.view.dom.focus({ preventScroll: true });
    };
    window.addEventListener("chronoa-focus-editor-tap", handleOuterTap);
    return () => window.removeEventListener("chronoa-focus-editor-tap", handleOuterTap);
  }, [editor, isEditable]);

  // ── VisualViewport Resize Listener & Mobile Formatting Bar Positioning ─────
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;

    const handleVVChange = () => {
      if (editor && editor.isFocused) {
        ensureCursorVisibleRef.current(editor);
      }
    };

    vv.addEventListener("resize", handleVVChange);
    return () => vv.removeEventListener("resize", handleVVChange);
  }, [editor]);

  useEffect(() => {
    const handleFocusTrack = () => {
      const active = document.activeElement as HTMLElement | null;
      setIsTitleFocused(Boolean(active?.getAttribute("data-note-title-input") === "true"));
    };
    window.addEventListener("focusin", handleFocusTrack);
    window.addEventListener("focusout", handleFocusTrack);
    return () => {
      window.removeEventListener("focusin", handleFocusTrack);
      window.removeEventListener("focusout", handleFocusTrack);
    };
  }, []);

  const showDockedMobileBar =
    mounted &&
    Boolean(editor) &&
    !isSandbox &&
    isEditable &&
    isMobileViewport &&
    mobileNoteOpen &&
    !isTitleFocused &&
    !isClosingMobile;

  // Position the portal toolbar before browser paint so it never flickers at top: 0
  useLayoutEffect(() => {
    if (!showDockedMobileBar || !mobileBarRef.current) return;
    const vv = window.visualViewport;
    const vvTop = vv ? vv.offsetTop : 0;
    const vvHeight = vv ? vv.height : window.innerHeight;
    mobileBarRef.current.style.transform = `translate3d(0, calc(${vvTop + vvHeight}px - 100%), 0)`;
  }, [showDockedMobileBar]);

  useEffect(() => {
    if (!showDockedMobileBar) {
      isMobileKeyboardOpenRef.current = false;
      setIsMobileKeyboardOpen(false);
      return;
    }

    let rafId = 0;
    const syncBarPosition = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const bar = mobileBarRef.current;
        const vv = window.visualViewport;
        const vvTop = vv ? vv.offsetTop : 0;
        const vvHeight = vv ? vv.height : window.innerHeight;
        const vvBottom = vvTop + vvHeight;

        const active = document.activeElement as HTMLElement | null;
        const isAnyInputFocused = Boolean(
          active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
        );
        if (!isAnyInputFocused) {
          baselineHeightRef.current = Math.max(baselineHeightRef.current, vvHeight, window.innerHeight);
        }

        const kbOpen =
          baselineHeightRef.current - vvHeight > 120 ||
          window.innerHeight - vvHeight > 120;

        isMobileKeyboardOpenRef.current = kbOpen;
        setIsMobileKeyboardOpen((prev) => (prev !== kbOpen ? kbOpen : prev));

        if (bar) {
          bar.style.transform = `translate3d(0, calc(${vvBottom}px - 100%), 0)`;
        }
      });
    };

    const handleFocusDelayedSync = () => {
      syncBarPosition();
      setTimeout(syncBarPosition, 120);
      setTimeout(syncBarPosition, 340);
    };

    syncBarPosition();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", syncBarPosition);
    vv?.addEventListener("scroll", syncBarPosition);
    window.addEventListener("resize", syncBarPosition);
    window.addEventListener("focusin", handleFocusDelayedSync);
    window.addEventListener("focusout", handleFocusDelayedSync);

    return () => {
      cancelAnimationFrame(rafId);
      vv?.removeEventListener("resize", syncBarPosition);
      vv?.removeEventListener("scroll", syncBarPosition);
      window.removeEventListener("resize", syncBarPosition);
      window.removeEventListener("focusin", handleFocusDelayedSync);
      window.removeEventListener("focusout", handleFocusDelayedSync);
    };
  }, [showDockedMobileBar]);

  // ── Cleanup: Flush Pending Saves & Store Cursor Position ───────────────────
  useEffect(() => {
    isUnmountedRef.current = false;

    return () => {
      isUnmountedRef.current = true;
      flushPendingSave();

      if (!isSandboxRef.current && editorStateKeyRef.current && editor) {
        const wasJustFocused =
          isFocusedRef.current ||
          (!blurredToInputRef.current && Date.now() - lastBlurredAtRef.current < 800);
        useUiStore.getState().setEditorCursorState(editorStateKeyRef.current, {
          from: latestSelectionRef.current.from,
          to: latestSelectionRef.current.to,
          scrollTop: lastScrollTopRef.current,
          restoreFocus: wasJustFocused,
        });
      }
    };
  }, [editor, flushPendingSave]);

  // ── Auto-Focus on Mount (Desktop only for newly created items) ─────────────
  useEffect(() => {
    if (shouldFocusOnMount && editor && window.innerWidth >= 1024) {
      setTimeout(() => {
        if (!editor.isFocused) editor.commands.focus("end");
      }, 150);
    }
  }, [shouldFocusOnMount, editor]);

  // ── Ctrl/Cmd + Zoom Interaction ────────────────────────────────────────────
  useEffect(() => {
    if (!isEditable || !editor) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const z = useUiStore.getState().journalZoom;
        useUiStore.getState().setJournalZoom(
          e.deltaY < 0 ? Math.min(200, z + 5) : Math.max(50, z - 5)
        );
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        const z = useUiStore.getState().journalZoom;
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          useUiStore.getState().setJournalZoom(Math.min(200, z + 10));
        } else if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          useUiStore.getState().setJournalZoom(Math.max(50, z - 10));
        }
      }
    };

    const editorEl = editor.view.dom;
    editorEl.addEventListener("wheel", handleWheel, { passive: false });
    editorEl.addEventListener("keydown", handleKeyDown);
    return () => {
      editorEl.removeEventListener("wheel", handleWheel);
      editorEl.removeEventListener("keydown", handleKeyDown);
    };
  }, [isEditable, editor]);

  // ── Timestamp & Link Handlers ──────────────────────────────────────────────
  const insertTimestamp = () => {
    if (!editor) return;
    const now = new Date();
    const timeString = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const dateString = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    let display = `${dateString}, ${timeString}`;
    if (noteType === "journal" && entryDate) {
      const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      if (entryDate === localToday) display = timeString;
    }
    const isAtStart = editor.state.selection.anchor <= 1;
    const content = isAtStart ? `<p><strong>${display}</strong></p><p></p>` : `<p></p><p><strong>${display}</strong></p><p></p>`;
    editor.chain().focus().insertContent(content).run();
    editor.view.dom.focus({ preventScroll: true });
  };

  const setLink = () => {
    if (!editor) return;
    if (editor.isActive("link")) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const { from, to } = editor.state.selection;
    if (from === to) return;
    const selectedText = editor.state.doc.textBetween(from, to, " ");
    if (!selectedText) return;
    let url = selectedText.trim();
    if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url) && !/^tel:/i.test(url)) url = `https://${url}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };

  // ── Touch Focus Handler for Single-Tap iOS Activation ──────────────────────
  const handleContainerTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isEditable || !editor || e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .no-editor-focus, .chronoa-mobile-toolbar")) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      wasFocused: editor.isFocused,
    };
  };

  const handleContainerTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || !isEditable || !editor || e.changedTouches.length !== 1) return;

    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .no-editor-focus, .chronoa-mobile-toolbar")) return;

    const touch = e.changedTouches[0];
    const dx = Math.abs(touch.clientX - start.x);
    const dy = Math.abs(touch.clientY - start.y);
    const dt = Date.now() - start.time;

    // Ignore scrolls and long presses
    if (dx > 10 || dy > 10 || dt > 450) return;

    const editorDom = editor.view.dom;
    const lastChild = editorDom.lastElementChild;
    const tappedBelowContent =
      !lastChild || touch.clientY > lastChild.getBoundingClientRect().bottom + 12;
    const tappedInsideEditorDom = editorDom.contains(target);

    if (tappedBelowContent || !tappedInsideEditorDom) {
      lastHandledTouchEndRef.current = Date.now();
      e.preventDefault();
      e.stopPropagation();
      editor.commands.focus("end", { scrollIntoView: false });
      editor.view.dom.focus({ preventScroll: true });
      return;
    }

    if (!start.wasFocused) {
      lastHandledTouchEndRef.current = Date.now();
      e.preventDefault();
      e.stopPropagation();
      const coords = editor.view.posAtCoords({ left: touch.clientX, top: touch.clientY });
      if (coords) {
        editor.commands.focus(coords.pos, { scrollIntoView: false });
      } else {
        editor.commands.focus("end", { scrollIntoView: false });
      }
      editor.view.dom.focus({ preventScroll: true });
    }
  };

  if (!editor) {
    return (
      <EditorPreview
        initialContent={initialContent}
        isEditable={isEditable}
        noteType={noteType}
        isSandbox={isSandbox}
        placeholder={placeholder}
        mobileToolbarContainer={mobileToolbarContainer}
      />
    );
  }

  // ── UI Components ──────────────────────────────────────────────────────────
  const ToolbarButton = ({ onClick, isActive, title, children }: any) => (
    <button
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      data-tooltip-id="global-tooltip"
      data-tooltip-content={title}
      className={`flex items-center justify-center w-8 h-8 rounded-xl transition-all duration-150 shrink-0 cursor-pointer ${
        isActive
          ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
          : "text-[#888] dark:text-[#999] hover:text-[#3d3b33] dark:hover:text-[#f0f0f0] hover:bg-[#f0ede8] dark:hover:bg-[#2a2a2a]"
      }`}
    >
      {children}
    </button>
  );

  // Mobile toolbar button preserves iOS selection & keyboard while allowing horizontal scroll
  const MobileBarButton = ({ onAction, isActive, label, children }: any) => {
    const btnTouchStartRef = useRef<{ x: number; y: number } | null>(null);

    return (
      <button
        type="button"
        aria-label={label}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            btnTouchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }
        }}
        onTouchEnd={(e) => {
          const start = btnTouchStartRef.current;
          btnTouchStartRef.current = null;
          if (!start || e.changedTouches.length !== 1) return;
          const t = e.changedTouches[0];
          if (Math.abs(t.clientX - start.x) < 10 && Math.abs(t.clientY - start.y) < 10) {
            e.preventDefault();
            e.stopPropagation();
            lastTouchToolbarTriggerRef.current = Date.now();
            onAction();
          }
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (Date.now() - lastTouchToolbarTriggerRef.current < 400) return;
          onAction();
        }}
        className={`flex items-center justify-center w-9 h-9 rounded-xl transition-all duration-150 shrink-0 cursor-pointer ${
          isActive
            ? "bg-[#c2956e] dark:bg-[#b0855f] text-white shadow-sm"
            : "text-[#888] dark:text-[#999] active:bg-[#f0ede8] dark:active:bg-[#2a2a2a]"
        }`}
      >
        {children}
      </button>
    );
  };

  const renderFormattingButtons = () => (
    <>
      <ToolbarButton title="Bold" onClick={() => editor.chain().focus().toggleBold().run()} isActive={activeStates.bold}>
        <Bold size={15} />
      </ToolbarButton>
      <ToolbarButton title="Italic" onClick={() => editor.chain().focus().toggleItalic().run()} isActive={activeStates.italic}>
        <Italic size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Underline"
        onClick={() => editor.chain().focus().toggleUnderline().run()}
        isActive={activeStates.underline}
      >
        <UnderlineIcon size={15} />
      </ToolbarButton>
      <ToolbarButton title="Link" onClick={setLink} isActive={activeStates.link}>
        <LinkIcon size={15} />
      </ToolbarButton>
      <Divider />
      <ToolbarButton
        title="Heading 1"
        onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        isActive={activeStates.heading1}
      >
        <Heading1 size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Heading 2"
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        isActive={activeStates.heading2}
      >
        <Heading2 size={15} />
      </ToolbarButton>
      <Divider />
      <ToolbarButton
        title="Bullet list"
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        isActive={activeStates.bulletList}
      >
        <List size={15} />
      </ToolbarButton>
      <ToolbarButton
        title="Ordered list"
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        isActive={activeStates.orderedList}
      >
        <ListOrdered size={15} />
      </ToolbarButton>
    </>
  );

  const showClosingShell =
    mounted &&
    !isSandbox &&
    isEditable &&
    isMobileViewport &&
    isClosingMobile &&
    !wasKeyboardOpenOnCloseRef.current &&
    !isTitleFocused &&
    Boolean(mobileToolbarContainer);

  const showPlaceholder =
    Boolean(placeholder) &&
    editor.isEmpty &&
    !editor.isActive("heading") &&
    !editor.isActive("bulletList") &&
    !editor.isActive("orderedList");

  return (
    <div
      className={`chronoa-editor-root relative w-full flex flex-col gap-2 h-full ${isSandbox ? "md:gap-10" : "md:gap-4"}`}
      onTouchStart={handleContainerTouchStart}
      onTouchEnd={handleContainerTouchEnd}
    >
      {/* Mobile Top Status & Zoom Bar */}
      {!isSandbox && (
        <div className="md:hidden flex w-full justify-between items-center gap-1.5 z-10 mt-2 mb-0">
          <span
            className={`text-[9px] font-bold uppercase tracking-widest whitespace-nowrap transition-colors pl-1 ${
              saveStatus !== "Saved" ? "text-[#c2956e] dark:text-[#d1a784]" : "text-[#c4c0b8] dark:text-[#555]"
            }`}
          >
            {saveStatus}
          </span>
          <div className="flex items-center gap-1.5">
            <EditorZoomControl zoom={journalZoom} onChange={setJournalZoom} preventFocus={isEditable} />
          </div>
        </div>
      )}

      {/* Keep formatting bar attached to <main> during slide-out if keyboard was closed */}
      {showClosingShell && mobileToolbarContainer && createPortal(<MobileToolbarShell />, mobileToolbarContainer)}

      {/* Keyboard-Aware Mobile Docked Formatting Bar */}
      {showDockedMobileBar &&
        createPortal(
          <div
            ref={mobileBarRef}
            className="chronoa-mobile-toolbar md:hidden fixed top-0 left-0 right-0 z-[90] bg-[#fdfbf7]/[0.98] dark:bg-[#1a1a1a]/[0.98] border-t border-[#e0ddd5] dark:border-[#2a2a2a] shadow-[0_-4px_24px_rgba(0,0,0,0.06)] dark:shadow-[0_-4px_24px_rgba(0,0,0,0.45)] flex items-center gap-1.5 px-3 pt-1.5"
            style={{
              paddingBottom: isMobileKeyboardOpen ? "6px" : "max(10px, env(safe-area-inset-bottom))",
              willChange: "transform",
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0">
              <MobileBarButton
                label="Bold"
                isActive={activeStates.bold}
                onAction={() => {
                  editor.chain().focus().toggleBold().run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <Bold size={16} />
              </MobileBarButton>
              <MobileBarButton
                label="Italic"
                isActive={activeStates.italic}
                onAction={() => {
                  editor.chain().focus().toggleItalic().run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <Italic size={16} />
              </MobileBarButton>
              <MobileBarButton
                label="Underline"
                isActive={activeStates.underline}
                onAction={() => {
                  editor.chain().focus().toggleUnderline().run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <UnderlineIcon size={16} />
              </MobileBarButton>
              <MobileBarButton
                label="Link"
                isActive={activeStates.link}
                onAction={() => {
                  setLink();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <LinkIcon size={16} />
              </MobileBarButton>
              <Divider />
              <MobileBarButton
                label="Heading 1"
                isActive={activeStates.heading1}
                onAction={() => {
                  editor.chain().focus().toggleHeading({ level: 1 }).run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <Heading1 size={16} />
              </MobileBarButton>
              <MobileBarButton
                label="Heading 2"
                isActive={activeStates.heading2}
                onAction={() => {
                  editor.chain().focus().toggleHeading({ level: 2 }).run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <Heading2 size={16} />
              </MobileBarButton>
              <Divider />
              <MobileBarButton
                label="Bullet list"
                isActive={activeStates.bulletList}
                onAction={() => {
                  editor.chain().focus().toggleBulletList().run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <List size={16} />
              </MobileBarButton>
              <MobileBarButton
                label="Ordered list"
                isActive={activeStates.orderedList}
                onAction={() => {
                  editor.chain().focus().toggleOrderedList().run();
                  editor.view.dom.focus({ preventScroll: true });
                }}
              >
                <ListOrdered size={16} />
              </MobileBarButton>
              <Divider />
              <MobileBarButton
                label="Insert timestamp"
                isActive={false}
                onAction={insertTimestamp}
              >
                <Clock size={16} />
              </MobileBarButton>
            </div>

            {isMobileKeyboardOpen && (
              <div className="flex items-center gap-1.5 shrink-0 pl-1 border-l border-[#e0ddd5] dark:border-[#333]">
                <button
                  type="button"
                  aria-label="Dismiss keyboard"
                  onMouseDown={(e) => e.preventDefault()}
                  onTouchEnd={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    editor.commands.blur();
                    (document.activeElement as HTMLElement)?.blur();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    editor.commands.blur();
                    (document.activeElement as HTMLElement)?.blur();
                  }}
                  className="flex items-center gap-1 px-2.5 h-8 rounded-xl bg-[#c2956e]/15 dark:bg-[#b0855f]/25 text-[#c2956e] dark:text-[#d1a784] text-[10px] font-bold uppercase tracking-widest shrink-0"
                >
                  <Check size={13} strokeWidth={2.5} />
                  <span>Done</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )}

      {/* Desktop Sticky Toolbar (also rendered on mobile inside landing page sandbox) */}
      {isEditable && (
        <div
          className={[
            isSandbox
              ? "flex p-2 border border-[#e0ddd5] dark:border-[#2a2a2a] rounded-2xl bg-white/95 dark:bg-[#121212]/95 backdrop-blur-xl shadow-[0_4px_20px_0_rgba(0,0,0,0.05)] dark:shadow-[0_4px_20px_0_rgba(0,0,0,0.4)]"
              : "hidden md:flex md:p-2 md:border md:border-[#e0ddd5] md:dark:border-[#2a2a2a] md:rounded-2xl md:bg-white/95 md:dark:bg-[#121212]/95 md:backdrop-blur-xl md:shadow-[0_4px_20px_0_rgba(0,0,0,0.05)] md:dark:shadow-[0_4px_20px_0_rgba(0,0,0,0.4)]",
            "sticky top-2 lg:top-4 z-[60] no-editor-focus cursor-default items-center gap-2",
          ].join(" ")}
        >
          <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0">
            {renderFormattingButtons()}
            <Divider />
            <ToolbarButton title="Insert timestamp" onClick={insertTimestamp}>
              <Clock size={15} />
            </ToolbarButton>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`text-[9px] font-bold uppercase tracking-widest whitespace-nowrap transition-colors ${
                saveStatus !== "Saved" ? "text-[#c2956e] dark:text-[#d1a784]" : "text-[#c4c0b8] dark:text-[#555]"
              }`}
            >
              {saveStatus}
            </span>
            <EditorZoomControl zoom={journalZoom} onChange={setJournalZoom} preventFocus />
            {!isSandbox && (
              <button
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  toggleEditorFullscreen();
                }}
                className="cursor-pointer flex items-center justify-center w-[30px] h-[30px] md:w-8 md:h-8 rounded-xl bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#2a2a2a] text-[#888] hover:text-[#c2956e] dark:hover:text-[#d1a784] shadow-sm transition-colors shrink-0"
                data-tooltip-id="global-tooltip"
                data-tooltip-content={isEditorFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              >
                {isEditorFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Desktop Read-only Toolbar */}
      {!isEditable && (
        <div
          className={`${
            isSandbox ? "flex" : "hidden md:flex"
          } justify-end items-center gap-2 sticky top-2 lg:top-4 z-[60] bg-white/90 dark:bg-[#121212]/90 backdrop-blur-md p-2 rounded-2xl shadow-sm border border-[#e0ddd5] dark:border-[#2a2a2a] no-editor-focus cursor-default`}
        >
          <EditorZoomControl zoom={journalZoom} onChange={setJournalZoom} />
          {!isSandbox && (
            <button
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleEditorFullscreen();
              }}
              className="cursor-pointer flex items-center justify-center w-[30px] h-[30px] md:w-8 md:h-8 rounded-xl bg-[#f7f5f0] dark:bg-[#1a1a1a] border border-[#e0ddd5] dark:border-[#2a2a2a] text-[#888] hover:text-[#c2956e] dark:hover:text-[#d1a784] shadow-sm transition-colors shrink-0"
              data-tooltip-id="global-tooltip"
              data-tooltip-content={isEditorFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isEditorFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
            </button>
          )}
        </div>
      )}

      <div
        className="relative w-full flex-1 flex flex-col cursor-text select-text"
        style={{ fontSize: `${(journalZoom / 100) * 1.05}rem`, fontFamily: "inherit" }}
        onClick={(e) => {
          if (!isEditable || !editor) return;
          if (Date.now() - lastHandledTouchEndRef.current < 500) return;

          const selection = window.getSelection();
          if (selection && selection.toString().length > 0) return;

          const target = e.target as HTMLElement;
          if (target.closest("p, h1, h2, h3, li, ul, ol, a, strong, em, button, input, .no-editor-focus")) {
            return;
          }

          if (!editor.isFocused) {
            editor.commands.focus("end", { scrollIntoView: false });
            editor.view.dom.focus({ preventScroll: true });
          }
        }}
      >
        {showPlaceholder && (
          <div className="absolute top-0 left-0 pointer-events-none text-[#c4c0b8] dark:text-[#666] opacity-70 italic w-full leading-[1.45]">
            {placeholder}
          </div>
        )}
        <EditorContent editor={editor} className="select-text mt-0 flex-1 flex flex-col h-full w-full" />
      </div>
    </div>
  );
}

export default function DistractionFreeEditor(props: EditorProps) {
  const {
    initialContent,
    isEditable = true,
    noteType = "notes",
    isSandbox = false,
    deferMount = false,
    mobileToolbarContainer,
    onRequestImmediateHydrate,
  } = props;

  const [placeholder, setPlaceholder] = useState("");

  useEffect(() => {
    if (noteType === "journal") {
      setPlaceholder(PROMPTS[Math.floor(Math.random() * PROMPTS.length)]);
    } else {
      setPlaceholder("");
    }
  }, [noteType]);

  if (deferMount) {
    return (
      <EditorPreview
        initialContent={initialContent}
        isEditable={isEditable}
        noteType={noteType}
        isSandbox={isSandbox}
        placeholder={placeholder}
        mobileToolbarContainer={mobileToolbarContainer}
        onRequestImmediateHydrate={onRequestImmediateHydrate}
      />
    );
  }

  return <DistractionFreeEditorInner {...props} placeholder={placeholder} />;
}