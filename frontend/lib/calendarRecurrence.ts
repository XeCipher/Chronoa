// frontend/lib/calendarRecurrence.ts
import {
  addDays,
  addMilliseconds,
  addMonths,
  addYears,
  differenceInCalendarDays,
  endOfDay,
  format,
  startOfDay,
} from "date-fns";
import { CalendarEvent } from "@/types/app.types";
import { getAllDayDateRange, getVisualEventEnd } from "@/lib/calendarTime";
import { supabase } from "@/lib/supabase";

export type BaseRepeatPattern = "none" | "daily" | "weekly" | "monthly" | "yearly" | `custom:${string}`;

export interface ParsedRepeatRule {
  pattern: BaseRepeatPattern;
  anchorDate: string | null; // YYYY-MM-DD (preserves day 31 / Feb 29 across months & leap years)
  until: string | null; // YYYY-MM-DD inclusive
  exdates: string[]; // sorted YYYY-MM-DD list of skipped occurrences
}

export interface SaveCalendarEventResult {
  ok: boolean;
  error?: string;
  didMutateDb: boolean;
}

const VIRTUAL_ID_SEPARATOR = "::";
const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function makeVirtualEventId(masterId: string, dateStr: string): string {
  return `${masterId}${VIRTUAL_ID_SEPARATOR}${dateStr}`;
}

export function isVirtualEventId(id?: string | null): boolean {
  return Boolean(id && id.includes(VIRTUAL_ID_SEPARATOR));
}

export function parseVirtualEventId(id?: string | null): { masterId: string; dateStr: string } | null {
  if (!id || !id.includes(VIRTUAL_ID_SEPARATOR)) return null;
  const idx = id.indexOf(VIRTUAL_ID_SEPARATOR);
  const masterId = id.slice(0, idx);
  const dateStr = id.slice(idx + VIRTUAL_ID_SEPARATOR.length);
  if (!masterId || !DATE_KEY_REGEX.test(dateStr)) return null;
  return { masterId, dateStr };
}

export function getRealEventId(id: string): string {
  return parseVirtualEventId(id)?.masterId ?? id;
}

export function parseLocalDateStr(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}

export function getLocalDateStr(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

export function getEventOccurrenceDateStr(event: {
  id?: string;
  start_time: string;
  end_time: string;
  is_all_day: boolean;
}): string {
  const parsedVirtual = parseVirtualEventId(event.id);
  if (parsedVirtual) return parsedVirtual.dateStr;

  if (event.is_all_day) {
    return getLocalDateStr(getAllDayDateRange(event.start_time, event.end_time).startDay);
  }
  return getLocalDateStr(new Date(event.start_time));
}

export function parseRepeatRule(rawPattern?: string | null): ParsedRepeatRule {
  if (!rawPattern || rawPattern === "none") {
    return { pattern: "none", anchorDate: null, until: null, exdates: [] };
  }

  const segments = rawPattern.split("|").map((s) => s.trim()).filter(Boolean);
  const baseRaw = segments[0] || "none";
  const pattern: BaseRepeatPattern =
    baseRaw === "daily" ||
    baseRaw === "weekly" ||
    baseRaw === "monthly" ||
    baseRaw === "yearly" ||
    baseRaw.startsWith("custom:")
      ? (baseRaw as BaseRepeatPattern)
      : "none";

  let anchorDate: string | null = null;
  let until: string | null = null;
  const exSet = new Set<string>();

  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.startsWith("anchor=")) {
      const val = seg.slice(7).trim();
      if (DATE_KEY_REGEX.test(val)) anchorDate = val;
    } else if (seg.startsWith("until=")) {
      const val = seg.slice(6).trim();
      if (DATE_KEY_REGEX.test(val)) until = val;
    } else if (seg.startsWith("ex=")) {
      const val = seg.slice(3).trim();
      val
        .split(",")
        .map((d) => d.trim())
        .filter((d) => DATE_KEY_REGEX.test(d))
        .forEach((d) => exSet.add(d));
    }
  }

  return {
    pattern,
    anchorDate,
    until,
    exdates: Array.from(exSet).sort(),
  };
}

export function getBaseRepeatPattern(rawPattern?: string | null): BaseRepeatPattern {
  return parseRepeatRule(rawPattern).pattern;
}

export function formatRepeatRule(rule: ParsedRepeatRule): string {
  if (!rule.pattern || rule.pattern === "none") return "none";

  const parts: string[] = [rule.pattern];
  if (rule.anchorDate && DATE_KEY_REGEX.test(rule.anchorDate)) {
    parts.push(`anchor=${rule.anchorDate}`);
  }
  if (rule.until && DATE_KEY_REGEX.test(rule.until)) {
    parts.push(`until=${rule.until}`);
  }
  const cleanEx = Array.from(new Set(rule.exdates.filter((d) => DATE_KEY_REGEX.test(d)))).sort();
  if (cleanEx.length > 0) {
    parts.push(`ex=${cleanEx.join(",")}`);
  }

  return parts.join("|");
}

function getActiveCustomDays(pattern: BaseRepeatPattern): number[] {
  if (!pattern.startsWith("custom:")) return [];
  return Array.from(
    new Set(
      pattern
        .slice(7)
        .split(",")
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    )
  ).sort();
}

function getMonthOccurrenceDate(anchorY: number, anchorM: number, anchorD: number, step: number): Date {
  const totalMonths = anchorY * 12 + anchorM + step;
  const y = Math.floor(totalMonths / 12);
  const m = totalMonths % 12;
  const daysInTargetMonth = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(anchorD, daysInTargetMonth), 0, 0, 0, 0);
}

function getYearOccurrenceDate(anchorY: number, anchorM: number, anchorD: number, step: number): Date {
  const y = anchorY + step;
  const daysInTargetMonth = new Date(y, anchorM + 1, 0).getDate();
  return new Date(y, anchorM, Math.min(anchorD, daysInTargetMonth), 0, 0, 0, 0);
}

function buildOccurrenceInstance(
  template: CalendarEvent,
  occDay: Date,
  id: string,
  allDaySpanDays: number,
  timedDurationMs: number,
  startH: number,
  startMin: number,
  startSec: number
): CalendarEvent {
  if (template.is_all_day) {
    const start = startOfDay(occDay);
    const end = endOfDay(addDays(start, Math.max(0, allDaySpanDays - 1)));
    return {
      ...template,
      id,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
    };
  }

  const start = new Date(
    occDay.getFullYear(),
    occDay.getMonth(),
    occDay.getDate(),
    startH,
    startMin,
    startSec,
    0
  );
  const end = addMilliseconds(start, timedDurationMs);

  return {
    ...template,
    id,
    start_time: start.toISOString(),
    end_time: end.toISOString(),
  };
}

function collectOccurrenceDaysInWindow(
  pattern: BaseRepeatPattern,
  anchorDay: Date,
  firstAllowedDay: Date,
  windowStartDay: Date,
  windowEndDay: Date
): Date[] {
  if (pattern === "none") return [];

  const effectiveStart = firstAllowedDay > windowStartDay ? startOfDay(firstAllowedDay) : startOfDay(windowStartDay);
  const effectiveEnd = startOfDay(windowEndDay);
  if (effectiveStart > effectiveEnd) return [];

  const results: Date[] = [];

  if (pattern === "daily") {
    const dayCount = differenceInCalendarDays(effectiveEnd, effectiveStart);
    for (let i = 0; i <= dayCount; i++) {
      results.push(addDays(effectiveStart, i));
    }
    return results;
  }

  if (pattern === "weekly") {
    const offset = differenceInCalendarDays(effectiveStart, anchorDay);
    const startWeek = offset <= 0 ? 0 : Math.ceil(offset / 7);
    let cursor = addDays(anchorDay, startWeek * 7);
    while (cursor <= effectiveEnd) {
      if (cursor >= effectiveStart) results.push(cursor);
      cursor = addDays(cursor, 7);
    }
    return results;
  }

  if (pattern === "monthly") {
    const ay = anchorDay.getFullYear();
    const am = anchorDay.getMonth();
    const ad = anchorDay.getDate();

    let step = Math.max(
      0,
      (effectiveStart.getFullYear() - ay) * 12 + (effectiveStart.getMonth() - am) - 1
    );
    while (step < 12000) {
      const candidate = getMonthOccurrenceDate(ay, am, ad, step);
      if (candidate > effectiveEnd) break;
      if (candidate >= effectiveStart) results.push(candidate);
      step++;
    }
    return results;
  }

  if (pattern === "yearly") {
    const ay = anchorDay.getFullYear();
    const am = anchorDay.getMonth();
    const ad = anchorDay.getDate();

    let step = Math.max(0, effectiveStart.getFullYear() - ay - 1);
    while (step < 1000) {
      const candidate = getYearOccurrenceDate(ay, am, ad, step);
      if (candidate > effectiveEnd) break;
      if (candidate >= effectiveStart) results.push(candidate);
      step++;
    }
    return results;
  }

  if (pattern.startsWith("custom:")) {
    const activeDays = new Set(getActiveCustomDays(pattern));
    if (activeDays.size === 0) return [];
    const dayCount = differenceInCalendarDays(effectiveEnd, effectiveStart);
    for (let i = 0; i <= dayCount; i++) {
      const d = addDays(effectiveStart, i);
      if (activeDays.has(d.getDay())) results.push(d);
    }
    return results;
  }

  return results;
}

/**
 * Expands recurring rule rows (and legacy materialized series rows) into the requested
 * local calendar window [rangeStart, rangeEnd] without ever truncating at 1 year.
 */
export function expandRecurringEvents(
  rawEvents: CalendarEvent[],
  rangeStart: Date,
  rangeEnd: Date
): CalendarEvent[] {
  const windowStartDay = startOfDay(rangeStart);
  const windowEndDay = startOfDay(rangeEnd);
  const windowStartMs = windowStartDay.getTime();
  const windowEndMs = endOfDay(windowEndDay).getTime();

  const nonSeries: CalendarEvent[] = [];
  const seriesGroups = new Map<string, CalendarEvent[]>();

  for (const ev of rawEvents) {
    const rule = parseRepeatRule(ev.repeat_pattern);
    if (ev.is_readonly || rule.pattern === "none") {
      nonSeries.push(ev);
      continue;
    }

    const groupKey = ev.series_id || ev.id;
    const list = seriesGroups.get(groupKey);
    if (list) list.push(ev);
    else seriesGroups.set(groupKey, [ev]);
  }

  const expanded: CalendarEvent[] = [];

  for (const ev of nonSeries) {
    if (ev.is_all_day) {
      const { startDay, endDay } = getAllDayDateRange(ev.start_time, ev.end_time);
      if (startDay <= windowEndDay && endDay >= windowStartDay) {
        expanded.push(ev);
      }
    } else {
      const start = new Date(ev.start_time);
      const visualEnd = getVisualEventEnd(start, new Date(ev.end_time), false);
      if (start.getTime() <= windowEndMs && visualEnd.getTime() >= windowStartMs) {
        expanded.push(ev);
      }
    }
  }

  seriesGroups.forEach((rows) => {
    rows.sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
    const earliest = rows[0];
    const latest = rows[rows.length - 1];

    // Prefer rule metadata carried on the latest row (where splits/exdates/until updates land)
    const latestRule = parseRepeatRule(latest.repeat_pattern);
    const exSet = new Set<string>(latestRule.exdates);
    let untilStr = latestRule.until;
    let anchorStr = latestRule.anchorDate;

    for (const r of rows) {
      const parsed = parseRepeatRule(r.repeat_pattern);
      parsed.exdates.forEach((d) => exSet.add(d));
      if (!anchorStr && parsed.anchorDate) anchorStr = parsed.anchorDate;
      if (!untilStr && parsed.until) untilStr = parsed.until;
    }

    const isLegacyMultiRow = rows.length > 1;
    const earliestStartDay = earliest.is_all_day
      ? getAllDayDateRange(earliest.start_time, earliest.end_time).startDay
      : startOfDay(new Date(earliest.start_time));
    const latestStartDay = latest.is_all_day
      ? getAllDayDateRange(latest.start_time, latest.end_time).startDay
      : startOfDay(new Date(latest.start_time));

    const anchorDay = anchorStr ? parseLocalDateStr(anchorStr) : earliestStartDay;
    const untilDay = untilStr ? endOfDay(parseLocalDateStr(untilStr)) : null;

    // 1. Keep any real materialized rows inside the view window (respecting exdates & until)
    const realDateSet = new Set<string>();
    for (const row of rows) {
      const rowDateStr = getEventOccurrenceDateStr(row);
      const rowStartDay = parseLocalDateStr(rowDateStr);
      realDateSet.add(rowDateStr);

      if (exSet.has(rowDateStr)) continue;
      if (untilDay && rowStartDay > untilDay) continue;

      if (row.is_all_day) {
        const { startDay, endDay } = getAllDayDateRange(row.start_time, row.end_time);
        if (startDay <= windowEndDay && endDay >= windowStartDay) {
          expanded.push(row);
        }
      } else {
        const start = new Date(row.start_time);
        const visualEnd = getVisualEventEnd(start, new Date(row.end_time), false);
        if (start.getTime() <= windowEndMs && visualEnd.getTime() >= windowStartMs) {
          expanded.push(row);
        }
      }
    }

    // 2. Project virtual occurrences strictly past the latest materialized row (or every non-master date for 1-row rules)
    const rawOrigStart = new Date(latest.start_time);
    const rawOrigEnd = new Date(latest.end_time);
    const allDaySpanDays = latest.is_all_day
      ? Math.max(
          1,
          differenceInCalendarDays(
            getAllDayDateRange(latest.start_time, latest.end_time).endDay,
            getAllDayDateRange(latest.start_time, latest.end_time).startDay
          ) + 1
        )
      : 1;
    const timedDurationMs = latest.is_all_day
      ? 0
      : Math.max(60000, rawOrigEnd.getTime() - rawOrigStart.getTime());
    const visualSpanDays = latest.is_all_day
      ? allDaySpanDays - 1
      : Math.max(0, differenceInCalendarDays(startOfDay(getVisualEventEnd(rawOrigStart, rawOrigEnd, false)), startOfDay(rawOrigStart)));

    const firstAllowedDay = isLegacyMultiRow ? addDays(latestStartDay, 1) : latestStartDay;
    const projectionStartDay = addDays(windowStartDay, -visualSpanDays);
    const projectionEndDay = untilDay && untilDay < windowEndDay ? startOfDay(untilDay) : windowEndDay;

    const occDays = collectOccurrenceDaysInWindow(
      latestRule.pattern,
      anchorDay,
      firstAllowedDay,
      projectionStartDay,
      projectionEndDay
    );

    const startH = rawOrigStart.getHours();
    const startMin = rawOrigStart.getMinutes();
    const startSec = rawOrigStart.getSeconds();

    for (const occDay of occDays) {
      const occStr = getLocalDateStr(occDay);
      if (realDateSet.has(occStr) || exSet.has(occStr)) continue;

      const virtualEv = buildOccurrenceInstance(
        latest,
        occDay,
        makeVirtualEventId(latest.id, occStr),
        allDaySpanDays,
        timedDurationMs,
        startH,
        startMin,
        startSec
      );
      expanded.push(virtualEv);
    }
  });

  return expanded;
}

/**
 * Fetches active user id using cached session first so polls/focus handlers avoid
 * redundant auth network round trips on slow or flaky connections.
 */
export async function getActiveCalendarUserId(): Promise<string | null> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.user?.id) return session.user.id;
  } catch {}

  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetches both the visible window events and all recurring master/rule rows starting
 * on or before rangeEnd, plus filters out inactive external calendar sources.
 */
export async function fetchCalendarEventsForRange(
  userId: string,
  rangeStart: Date,
  rangeEnd: Date
): Promise<{ events: CalendarEvent[]; error?: string }> {
  // Pad bounds so all-day events created in other timezones normalize accurately
  const queryStart = new Date(rangeStart.getTime() - 14 * 60 * 60 * 1000);
  const queryEnd = new Date(rangeEnd.getTime() + 14 * 60 * 60 * 1000);

  const [sourcesRes, windowRes, recurringRes] = await Promise.all([
    supabase.from("calendar_sources").select("id, is_active").eq("user_id", userId),
    supabase
      .from("calendar_events")
      .select("*")
      .eq("user_id", userId)
      .gte("end_time", queryStart.toISOString())
      .lte("start_time", queryEnd.toISOString()),
    supabase
      .from("calendar_events")
      .select("*")
      .eq("user_id", userId)
      .not("repeat_pattern", "is", null)
      .neq("repeat_pattern", "none")
      .lte("start_time", queryEnd.toISOString()),
  ]);

  if (windowRes.error || recurringRes.error) {
    return {
      events: [],
      error: windowRes.error?.message || recurringRes.error?.message || "Failed to load calendar events",
    };
  }

  const inactiveSourceIds = new Set(
    ((sourcesRes.data || []) as { id: string; is_active?: boolean | null }[])
      .filter((s) => s.is_active === false)
      .map((s) => s.id)
  );

  const merged = new Map<string, CalendarEvent>();
  const collect = (list?: CalendarEvent[] | null) => {
    list?.forEach((ev) => {
      if (ev.source_id && inactiveSourceIds.has(ev.source_id)) return;
      merged.set(ev.id, ev);
    });
  };

  collect(windowRes.data as CalendarEvent[] | null);
  collect(recurringRes.data as CalendarEvent[] | null);

  return { events: Array.from(merged.values()) };
}

function getSeriesRowsFromDb(userId: string, seriesId: string) {
  return supabase
    .from("calendar_events")
    .select("*")
    .eq("user_id", userId)
    .eq("series_id", seriesId)
    .order("start_time", { ascending: true });
}

function stripInternalFields(obj: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  Object.keys(obj).forEach((k) => {
    if (!k.startsWith("_")) clean[k] = obj[k];
  });
  return clean;
}

/**
 * Unified save routine for creating, editing, moving, and splitting single or recurring events.
 * Uses single master rows with encoded anchor/until/exdates so recurrences repeat indefinitely
 * with zero DB bloat and zero schema migrations.
 */
export async function saveCalendarEvent(params: {
  userId: string;
  updates: Partial<CalendarEvent>;
  updateMode: "this" | "future";
  originalEvent?: CalendarEvent | null;
}): Promise<SaveCalendarEventResult> {
  const { userId, updates, updateMode, originalEvent } = params;

  if (originalEvent?.is_readonly) {
    return { ok: true, didMutateDb: false };
  }

  const nowIso = new Date().toISOString();
  const basePattern = getBaseRepeatPattern(updates.repeat_pattern);
  const startDate = updates.start_time ? new Date(updates.start_time) : new Date();
  const isAllDay = Boolean(updates.is_all_day);
  const newStartDateStr = isAllDay
    ? getLocalDateStr(getAllDayDateRange(startDate.toISOString(), updates.end_time || startDate.toISOString()).startDay)
    : getLocalDateStr(startDate);

  const eventData = stripInternalFields({
    user_id: userId,
    title: updates.title ?? originalEvent?.title ?? "",
    description: updates.description !== undefined ? updates.description : originalEvent?.description ?? null,
    location: updates.location !== undefined ? updates.location : originalEvent?.location ?? null,
    meeting_url: updates.meeting_url !== undefined ? updates.meeting_url : originalEvent?.meeting_url ?? null,
    is_all_day: isAllDay,
    start_time: updates.start_time ?? originalEvent?.start_time ?? nowIso,
    end_time: updates.end_time ?? originalEvent?.end_time ?? nowIso,
    color: updates.color ?? originalEvent?.color ?? "amber",
  });

  // 1. Creating a brand-new event (standalone or infinite recurring master row)
  if (!updates.id) {
    const newId = crypto.randomUUID();
    const isRecurring = basePattern !== "none";
    const seriesId = isRecurring ? crypto.randomUUID() : null;
    const repeatPattern = isRecurring
      ? formatRepeatRule({
          pattern: basePattern,
          anchorDate: newStartDateStr,
          until: null,
          exdates: [],
        })
      : "none";

    const { error } = await supabase.from("calendar_events").insert({
      ...eventData,
      id: newId,
      series_id: seriesId,
      repeat_pattern: repeatPattern,
    });

    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  // 2. Updating an existing event
  const origSeriesId = originalEvent?.series_id || updates.series_id || null;
  const origPattern = parseRepeatRule(originalEvent?.repeat_pattern).pattern;
  const isUpgradingToSeries = !origSeriesId && basePattern !== "none";

  // 2a. Upgrading a standalone event into a recurring series
  if (isUpgradingToSeries) {
    const realId = getRealEventId(updates.id);
    const seriesId = crypto.randomUUID();
    const repeatPattern = formatRepeatRule({
      pattern: basePattern,
      anchorDate: newStartDateStr,
      until: null,
      exdates: [],
    });

    const { error } = await supabase
      .from("calendar_events")
      .update({
        ...eventData,
        series_id: seriesId,
        repeat_pattern: repeatPattern,
      })
      .eq("id", realId)
      .eq("user_id", userId);

    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  // 2b. Standalone event update
  if (!origSeriesId || (origPattern === "none" && basePattern === "none")) {
    const realId = getRealEventId(updates.id);
    const { error } = await supabase
      .from("calendar_events")
      .update({
        ...eventData,
        series_id: null,
        repeat_pattern: "none",
      })
      .eq("id", realId)
      .eq("user_id", userId);

    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  // 2c. Series update — fetch full series rows from DB so anchor/until/exdates stay exact
  const { data: rawSeriesRows, error: fetchErr } = await getSeriesRowsFromDb(userId, origSeriesId);
  if (fetchErr) return { ok: false, error: fetchErr.message, didMutateDb: false };

  const seriesRows = (rawSeriesRows || []) as CalendarEvent[];
  if (seriesRows.length === 0) {
    // Fallback if series disappeared remotely: save as standalone or new series
    const isRecurring = basePattern !== "none";
    const { error } = await supabase.from("calendar_events").insert({
      ...eventData,
      id: crypto.randomUUID(),
      series_id: isRecurring ? crypto.randomUUID() : null,
      repeat_pattern: isRecurring
        ? formatRepeatRule({ pattern: basePattern, anchorDate: newStartDateStr, until: null, exdates: [] })
        : "none",
    });
    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  const earliest = seriesRows[0];
  const latest = seriesRows[seriesRows.length - 1];
  const earliestRule = parseRepeatRule(earliest.repeat_pattern);
  const latestRule = parseRepeatRule(latest.repeat_pattern);
  const earliestDateStr = earliestRule.anchorDate || getEventOccurrenceDateStr(earliest);
  const occDateStr = originalEvent
    ? getEventOccurrenceDateStr(originalEvent)
    : parseVirtualEventId(updates.id)?.dateStr || newStartDateStr;

  // "Only This Event" on a recurring series
  if (updateMode === "this") {
    const clickedRealId = isVirtualEventId(updates.id) ? null : updates.id;
    const isLegacyNonLatestRow =
      seriesRows.length > 1 && clickedRealId !== null && clickedRealId !== latest.id;

    if (isLegacyNonLatestRow && clickedRealId) {
      // Preserve true anchor on the continuation rule row before detaching an earlier legacy row
      if (!latestRule.anchorDate) {
        const preservedRule = formatRepeatRule({
          ...latestRule,
          anchorDate: earliestDateStr,
        });
        const { error: anchorErr } = await supabase
          .from("calendar_events")
          .update({ repeat_pattern: preservedRule })
          .eq("id", latest.id)
          .eq("user_id", userId);
        if (anchorErr) return { ok: false, error: anchorErr.message, didMutateDb: false };
      }

      const { error } = await supabase
        .from("calendar_events")
        .update({
          ...eventData,
          series_id: null,
          repeat_pattern: "none",
        })
        .eq("id", clickedRealId)
        .eq("user_id", userId);

      if (error) return { ok: false, error: error.message, didMutateDb: false };
      return { ok: true, didMutateDb: true };
    }

    // Standard path: exclude occDateStr on the rule row and insert 1 standalone override row
    const nextRule = formatRepeatRule({
      pattern: latestRule.pattern !== "none" ? latestRule.pattern : origPattern,
      anchorDate: latestRule.anchorDate || earliestDateStr,
      until: latestRule.until,
      exdates: [...latestRule.exdates, occDateStr],
    });

    const { error: ruleErr } = await supabase
      .from("calendar_events")
      .update({ repeat_pattern: nextRule })
      .eq("id", latest.id)
      .eq("user_id", userId);
    if (ruleErr) return { ok: false, error: ruleErr.message, didMutateDb: false };

    const { error: insErr } = await supabase.from("calendar_events").insert({
      ...eventData,
      id: crypto.randomUUID(),
      series_id: null,
      repeat_pattern: "none",
    });
    if (insErr) return { ok: false, error: insErr.message, didMutateDb: false };

    return { ok: true, didMutateDb: true };
  }

  // "All Future Events" on a recurring series
  const cutoffDateStr = getLocalDateStr(addDays(parseLocalDateStr(occDateStr), -1));
  const seriesFirstDateStr = getEventOccurrenceDateStr(earliest);

  // If editing from the very first occurrence (no prior dates remain), update in place cleanly
  if (occDateStr <= seriesFirstDateStr) {
    const extraIds = seriesRows.slice(1).map((r) => r.id);
    if (extraIds.length > 0) {
      const { error: delErr } = await supabase
        .from("calendar_events")
        .delete()
        .eq("user_id", userId)
        .in("id", extraIds);
      if (delErr) return { ok: false, error: delErr.message, didMutateDb: false };
    }

    const timeOrRuleChanged =
      !originalEvent ||
      new Date(eventData.start_time).getTime() !== new Date(originalEvent.start_time).getTime() ||
      new Date(eventData.end_time).getTime() !== new Date(originalEvent.end_time).getTime() ||
      eventData.is_all_day !== originalEvent.is_all_day ||
      basePattern !== origPattern;

    const nextRepeatPattern =
      basePattern === "none"
        ? "none"
        : formatRepeatRule({
            pattern: basePattern,
            anchorDate: timeOrRuleChanged ? newStartDateStr : latestRule.anchorDate || earliestDateStr,
            until: timeOrRuleChanged ? null : latestRule.until,
            exdates: timeOrRuleChanged ? [] : latestRule.exdates,
          });

    const { error: updErr } = await supabase
      .from("calendar_events")
      .update({
        ...eventData,
        series_id: basePattern === "none" ? null : origSeriesId,
        repeat_pattern: nextRepeatPattern,
      })
      .eq("id", earliest.id)
      .eq("user_id", userId);

    if (updErr) return { ok: false, error: updErr.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  // Split series at occDateStr: truncate old rows strictly before occDateStr, insert fresh rule from occDateStr onward
  const deleteIds: string[] = [];
  const rowsBeforeCutoff: CalendarEvent[] = [];

  for (const row of seriesRows) {
    const rowDateStr = getEventOccurrenceDateStr(row);
    if (rowDateStr >= occDateStr) {
      deleteIds.push(row.id);
    } else {
      rowsBeforeCutoff.push(row);
    }
  }

  if (rowsBeforeCutoff.length > 0) {
    const newTail = rowsBeforeCutoff[rowsBeforeCutoff.length - 1];
    const tailRule = parseRepeatRule(newTail.repeat_pattern);
    const truncatedRule = formatRepeatRule({
      pattern: tailRule.pattern !== "none" ? tailRule.pattern : origPattern,
      anchorDate: tailRule.anchorDate || earliestDateStr,
      until: cutoffDateStr,
      exdates: latestRule.exdates.filter((d) => d < occDateStr),
    });

    const { error: truncErr } = await supabase
      .from("calendar_events")
      .update({ repeat_pattern: truncatedRule })
      .eq("id", newTail.id)
      .eq("user_id", userId);
    if (truncErr) return { ok: false, error: truncErr.message, didMutateDb: false };
  }

  if (deleteIds.length > 0) {
    const { error: delErr } = await supabase
      .from("calendar_events")
      .delete()
      .eq("user_id", userId)
      .in("id", deleteIds);
    if (delErr) return { ok: false, error: delErr.message, didMutateDb: false };
  }

  const isStillRecurring = basePattern !== "none";
  const newRepeatPattern = isStillRecurring
    ? formatRepeatRule({
        pattern: basePattern,
        anchorDate: newStartDateStr,
        until: null,
        exdates: [],
      })
    : "none";

  const { error: insErr } = await supabase.from("calendar_events").insert({
    ...eventData,
    id: crypto.randomUUID(),
    series_id: isStillRecurring ? crypto.randomUUID() : null,
    repeat_pattern: newRepeatPattern,
  });

  if (insErr) return { ok: false, error: insErr.message, didMutateDb: false };
  return { ok: true, didMutateDb: true };
}

/**
 * Unified delete routine for standalone events, single occurrences (via exdates),
 * and "All Future Events" truncations (via until).
 */
export async function deleteCalendarEvent(params: {
  userId: string;
  event: CalendarEvent;
  deleteMode: "this" | "future";
}): Promise<SaveCalendarEventResult> {
  const { userId, event, deleteMode } = params;

  if (event.is_readonly) {
    return { ok: true, didMutateDb: false };
  }

  // Standalone event
  if (!event.series_id) {
    const realId = getRealEventId(event.id);
    const { error } = await supabase
      .from("calendar_events")
      .delete()
      .eq("id", realId)
      .eq("user_id", userId);
    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  const { data: rawSeriesRows, error: fetchErr } = await getSeriesRowsFromDb(userId, event.series_id);
  if (fetchErr) return { ok: false, error: fetchErr.message, didMutateDb: false };

  const seriesRows = (rawSeriesRows || []) as CalendarEvent[];
  if (seriesRows.length === 0) return { ok: true, didMutateDb: false };

  const earliest = seriesRows[0];
  const latest = seriesRows[seriesRows.length - 1];
  const earliestRule = parseRepeatRule(earliest.repeat_pattern);
  const latestRule = parseRepeatRule(latest.repeat_pattern);
  const earliestDateStr = earliestRule.anchorDate || getEventOccurrenceDateStr(earliest);
  const occDateStr = getEventOccurrenceDateStr(event);

  if (deleteMode === "this") {
    const clickedRealId = isVirtualEventId(event.id) ? null : event.id;
    const isLegacyNonLatestRow =
      seriesRows.length > 1 && clickedRealId !== null && clickedRealId !== latest.id;

    if (isLegacyNonLatestRow && clickedRealId) {
      if (!latestRule.anchorDate) {
        const preservedRule = formatRepeatRule({
          ...latestRule,
          anchorDate: earliestDateStr,
        });
        const { error: anchorErr } = await supabase
          .from("calendar_events")
          .update({ repeat_pattern: preservedRule })
          .eq("id", latest.id)
          .eq("user_id", userId);
        if (anchorErr) return { ok: false, error: anchorErr.message, didMutateDb: false };
      }

      const { error } = await supabase
        .from("calendar_events")
        .delete()
        .eq("id", clickedRealId)
        .eq("user_id", userId);
      if (error) return { ok: false, error: error.message, didMutateDb: false };
      return { ok: true, didMutateDb: true };
    }

    const nextRule = formatRepeatRule({
      ...latestRule,
      anchorDate: latestRule.anchorDate || earliestDateStr,
      exdates: [...latestRule.exdates, occDateStr],
    });

    const { error } = await supabase
      .from("calendar_events")
      .update({ repeat_pattern: nextRule })
      .eq("id", latest.id)
      .eq("user_id", userId);
    if (error) return { ok: false, error: error.message, didMutateDb: false };
    return { ok: true, didMutateDb: true };
  }

  // "All Future Events" delete
  const deleteIds: string[] = [];
  const rowsBeforeCutoff: CalendarEvent[] = [];

  for (const row of seriesRows) {
    const rowDateStr = getEventOccurrenceDateStr(row);
    if (rowDateStr >= occDateStr) {
      deleteIds.push(row.id);
    } else {
      rowsBeforeCutoff.push(row);
    }
  }

  if (rowsBeforeCutoff.length > 0) {
    const newTail = rowsBeforeCutoff[rowsBeforeCutoff.length - 1];
    const tailRule = parseRepeatRule(newTail.repeat_pattern);
    const cutoffDateStr = getLocalDateStr(addDays(parseLocalDateStr(occDateStr), -1));
    const truncatedRule = formatRepeatRule({
      pattern: tailRule.pattern !== "none" ? tailRule.pattern : latestRule.pattern,
      anchorDate: tailRule.anchorDate || earliestDateStr,
      until: cutoffDateStr,
      exdates: latestRule.exdates.filter((d) => d < occDateStr),
    });

    const { error: truncErr } = await supabase
      .from("calendar_events")
      .update({ repeat_pattern: truncatedRule })
      .eq("id", newTail.id)
      .eq("user_id", userId);
    if (truncErr) return { ok: false, error: truncErr.message, didMutateDb: false };
  }

  if (deleteIds.length > 0) {
    const { error: delErr } = await supabase
      .from("calendar_events")
      .delete()
      .eq("user_id", userId)
      .in("id", deleteIds);
    if (delErr) return { ok: false, error: delErr.message, didMutateDb: false };
  }

  return { ok: true, didMutateDb: true };
}