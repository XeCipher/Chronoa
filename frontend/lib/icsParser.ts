// frontend/lib/icsParser.ts
import { addDays } from "date-fns";
import { CalendarEvent } from "@/types/app.types";
import { supabase } from "@/lib/supabase";
import { getAllDayDateRange } from "@/lib/calendarTime";
import { parseRepeatRule } from "@/lib/calendarRecurrence";

const unescapeICSText = (value: string) =>
  value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");

const escapeICSText = (value: string) =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");

const ICS_DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const WINDOWS_TO_IANA: Record<string, string> = {
  "UTC": "UTC",
  "Coordinated Universal Time": "UTC",
  "India Standard Time": "Asia/Kolkata",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "China Standard Time": "Asia/Shanghai",
  "Taipei Standard Time": "Asia/Taipei",
  "Singapore Standard Time": "Asia/Singapore",
  "SE Asia Standard Time": "Asia/Bangkok",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "GMT Standard Time": "Europe/London",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kyiv",
  "GTB Standard Time": "Europe/Bucharest",
  "Eastern Standard Time": "America/New_York",
  "US Eastern Standard Time": "America/Indiana/Indianapolis",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "Newfoundland Standard Time": "America/St_Johns",
  "E. South America Standard Time": "America/Sao_Paulo",
  "Arabian Standard Time": "Asia/Dubai",
  "Israel Standard Time": "Asia/Jerusalem",
  "Russian Standard Time": "Europe/Moscow",
};

const isValidIANATimeZone = (tz: string): boolean => {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const resolveIANATimeZone = (rawTzid?: string | null): string | null => {
  if (!rawTzid) return null;
  const cleaned = rawTzid.replace(/^["']|["']$/g, "").trim();
  if (!cleaned) return null;

  if (WINDOWS_TO_IANA[cleaned]) return WINDOWS_TO_IANA[cleaned];
  if (isValidIANATimeZone(cleaned)) return cleaned;

  // Handle prefixed TZIDs like /citadel.org/20070227_1/Asia/Tokyo
  const parts = cleaned.split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const candidate = parts.slice(i).join("/");
    if (isValidIANATimeZone(candidate)) return candidate;
  }

  return null;
};

const extractTzid = (keyRaw: string): string | null => {
  const segments = keyRaw.split(";").slice(1);
  for (const seg of segments) {
    const eqIdx = seg.indexOf("=");
    if (eqIdx === -1) continue;
    const pName = seg.substring(0, eqIdx).trim().toUpperCase();
    if (pName === "TZID") {
      return resolveIANATimeZone(seg.substring(eqIdx + 1));
    }
  }
  return null;
};

const zonedWallTimeToDate = (
  y: number,
  m: number,
  d: number,
  h: number,
  min: number,
  s: number,
  timeZone: string
): Date => {
  const utcGuess = Date.UTC(y, m, d, h, min, s);
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const getZoneTimestamp = (ms: number) => {
    const parts = dtf.formatToParts(new Date(ms));
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = parseInt(p.value, 10);
    }
    return Date.UTC(
      map.year,
      map.month - 1,
      map.day,
      map.hour === 24 ? 0 : map.hour,
      map.minute,
      map.second
    );
  };

  // Run two passes so DST transition offsets resolve cleanly
  const offset1 = getZoneTimestamp(utcGuess) - utcGuess;
  let candidate = utcGuess - offset1;
  const offset2 = getZoneTimestamp(candidate) - candidate;
  candidate = utcGuess - offset2;
  return new Date(candidate);
};

const findPropertyColon = (line: string): number => {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inQuotes = !inQuotes;
    else if (line[i] === ":" && !inQuotes) return i;
  }
  return -1;
};

export function parseICS(icsText: string, color: string, userId: string, sourceId: string): Partial<CalendarEvent>[] {
  const events: Partial<CalendarEvent>[] = [];

  // Unfold lines wrapped across multiple lines (CRLF+Space or CRLF+Tab are standard in RFC 5545)
  const unfolded = icsText.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  let currentEvent: any = null;
  let inAlarm = false;

  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
  const twoYearsFuture = new Date();
  twoYearsFuture.setFullYear(twoYearsFuture.getFullYear() + 2);

  const parseDate = (keyRaw: string, val: string, isAllDay: boolean) => {
    const str = val.replace(/[^0-9TZ]/g, "");

    if (str.length >= 8) {
      const y = parseInt(str.substring(0, 4), 10);
      const m = parseInt(str.substring(4, 6), 10) - 1;
      const d = parseInt(str.substring(6, 8), 10);

      const tIdx = str.indexOf("T");

      // All-day events MUST be parsed in local time midnight to prevent timezone shifting
      if (isAllDay || tIdx === -1) {
        return new Date(y, m, d, 0, 0, 0);
      }

      if (tIdx !== -1 && str.length >= tIdx + 7) {
        const h = parseInt(str.substring(tIdx + 1, tIdx + 3), 10);
        const min = parseInt(str.substring(tIdx + 3, tIdx + 5), 10);
        const s = parseInt(str.substring(tIdx + 5, tIdx + 7), 10);

        if (str.endsWith("Z")) {
          return new Date(Date.UTC(y, m, d, h, min, s));
        }

        const tzid = extractTzid(keyRaw);
        if (tzid) {
          return zonedWallTimeToDate(y, m, d, h, min, s, tzid);
        }

        return new Date(y, m, d, h, min, s);
      }
    }
    return new Date();
  };

  for (const line of lines) {
    if (line.startsWith("BEGIN:VEVENT")) {
      currentEvent = { color, is_all_day: false, is_readonly: true, user_id: userId, source_id: sourceId };
      inAlarm = false;
    } else if (line.startsWith("END:VEVENT") && currentEvent) {
      if (currentEvent.start_time) {
        if (!currentEvent.end_time || currentEvent.end_time < currentEvent.start_time) {
          const end = new Date(currentEvent.start_time);
          if (currentEvent.is_all_day) {
            end.setDate(end.getDate() + 1);
            currentEvent.end_time = new Date(end.getTime() - 1);
          } else {
            end.setHours(end.getHours() + 1);
            currentEvent.end_time = end;
          }
        }

        if (currentEvent.start_time >= oneYearAgo && currentEvent.start_time <= twoYearsFuture) {
          events.push({
            ...currentEvent,
            title: currentEvent.title || "Busy",
            start_time: currentEvent.start_time.toISOString(),
            end_time: currentEvent.end_time.toISOString(),
          });
        }
      }
      currentEvent = null;
      inAlarm = false;
    } else if (currentEvent) {
      if (line.startsWith("BEGIN:VALARM")) {
        inAlarm = true;
        continue;
      }
      if (line.startsWith("END:VALARM")) {
        inAlarm = false;
        continue;
      }
      if (inAlarm) continue;

      const colonIndex = findPropertyColon(line);
      if (colonIndex === -1) continue;

      const keyRaw = line.substring(0, colonIndex);
      const val = line.substring(colonIndex + 1).trim();
      const key = keyRaw.split(";")[0];

      if (key === "SUMMARY") currentEvent.title = unescapeICSText(val);
      else if (key === "DESCRIPTION") currentEvent.description = unescapeICSText(val);
      else if (key === "LOCATION") currentEvent.location = unescapeICSText(val);
      else if (key === "DTSTART") {
        const isAllDay = keyRaw.includes("VALUE=DATE") || val.indexOf("T") === -1;
        if (isAllDay) currentEvent.is_all_day = true;
        currentEvent.start_time = parseDate(keyRaw, val, isAllDay);
      } else if (key === "DTEND") {
        const isAllDay = keyRaw.includes("VALUE=DATE") || val.indexOf("T") === -1;
        currentEvent.end_time = parseDate(keyRaw, val, isAllDay);
        // ICS all-day end dates are exclusive (next day midnight). Adjust back 1 ms so it stays on the right day.
        if (isAllDay && currentEvent.end_time) {
          currentEvent.end_time = new Date(currentEvent.end_time.getTime() - 1);
        }
      }
    }
  }
  return events;
}

export function exportICS(events: CalendarEvent[]): string {
  let ics = "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Chronoa//EN\n";

  const formatDate = (date: Date, isAllDay: boolean) => {
    if (isAllDay) {
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      return `${y}${m}${d}`;
    }
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    const h = String(date.getUTCHours()).padStart(2, "0");
    const min = String(date.getUTCMinutes()).padStart(2, "0");
    const s = String(date.getUTCSeconds()).padStart(2, "0");
    return `${y}${m}${d}T${h}${min}${s}Z`;
  };

  for (const e of events) {
    ics += "BEGIN:VEVENT\n";
    ics += `UID:${e.id}\n`;
    ics += `DTSTAMP:${formatDate(new Date(), false)}\n`;

    if (e.is_all_day) {
      const { startDay, endDay } = getAllDayDateRange(e.start_time, e.end_time);
      const exclusiveEnd = addDays(endDay, 1);
      ics += `DTSTART;VALUE=DATE:${formatDate(startDay, true)}\n`;
      ics += `DTEND;VALUE=DATE:${formatDate(exclusiveEnd, true)}\n`;
    } else {
      const start = new Date(e.start_time);
      const end = new Date(e.end_time);
      ics += `DTSTART:${formatDate(start, false)}\n`;
      ics += `DTEND:${formatDate(end, false)}\n`;
    }

    const rule = parseRepeatRule(e.repeat_pattern);
    if (rule.pattern !== "none") {
      const rruleParts: string[] = [];
      if (rule.pattern === "daily") rruleParts.push("FREQ=DAILY");
      else if (rule.pattern === "weekly") rruleParts.push("FREQ=WEEKLY");
      else if (rule.pattern === "monthly") rruleParts.push("FREQ=MONTHLY");
      else if (rule.pattern === "yearly") rruleParts.push("FREQ=YEARLY");
      else if (rule.pattern.startsWith("custom:")) {
        const dayNums = rule.pattern
          .slice(7)
          .split(",")
          .map((n) => parseInt(n, 10))
          .filter((n) => n >= 0 && n <= 6)
          .map((n) => ICS_DAY_CODES[n]);
        if (dayNums.length > 0) {
          rruleParts.push("FREQ=WEEKLY", `BYDAY=${dayNums.join(",")}`);
        }
      }

      if (rule.until) {
        const cleanUntil = rule.until.replace(/-/g, "");
        rruleParts.push(e.is_all_day ? `UNTIL=${cleanUntil}` : `UNTIL=${cleanUntil}T235959Z`);
      }

      if (rruleParts.length > 0) {
        ics += `RRULE:${rruleParts.join(";")}\n`;
      }

      if (rule.exdates.length > 0) {
        const exFormatted = rule.exdates.map((d) => {
          const clean = d.replace(/-/g, "");
          return e.is_all_day ? clean : `${clean}T000000Z`;
        });
        ics += e.is_all_day
          ? `EXDATE;VALUE=DATE:${exFormatted.join(",")}\n`
          : `EXDATE:${exFormatted.join(",")}\n`;
      }
    }

    if (e.title) ics += `SUMMARY:${escapeICSText(e.title)}\n`;
    if (e.description) ics += `DESCRIPTION:${escapeICSText(e.description)}\n`;
    if (e.location) ics += `LOCATION:${escapeICSText(e.location)}\n`;

    ics += "END:VEVENT\n";
  }

  ics += "END:VCALENDAR";
  return ics;
}

export interface ExternalSyncResult {
  errors: string[];
  didSync: boolean;
}

// In-memory locks and caches to prevent repetitive fetching & UI clears
const syncRecord: Record<string, number> = {};
const syncErrorsCache: Record<string, string[]> = {};
let isSyncing = false;

export async function syncExternalCalendars(
  userId: string,
  force: boolean = false
): Promise<ExternalSyncResult> {
  const failedSources: string[] = [];
  if (isSyncing) {
    return { errors: syncErrorsCache[userId] || [], didSync: false };
  }

  const now = Date.now();
  if (!force && syncRecord[userId] && now - syncRecord[userId] < 60 * 1000) {
    return { errors: syncErrorsCache[userId] || [], didSync: false };
  }

  isSyncing = true;
  let didSync = false;

  try {
    const { data: sources } = await supabase
      .from("calendar_sources")
      .select("*")
      .eq("user_id", userId)
      .eq("type", "link")
      .eq("is_active", true);

    if (!sources || sources.length === 0) {
      syncErrorsCache[userId] = [];
      syncRecord[userId] = Date.now();
      return { errors: [], didSync: false };
    }

    for (const source of sources) {
      if (!source.url) continue;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);

      try {
        const res = await fetch(`/api/calendar/fetch-ics?url=${encodeURIComponent(source.url)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) {
          failedSources.push(source.name || "Unnamed Calendar");
          continue;
        }

        const icsText = await res.text();
        // Guard against partial/truncated responses so we never wipe a valid calendar feed
        if (!icsText.includes("BEGIN:VCALENDAR") || !icsText.includes("END:VCALENDAR")) {
          failedSources.push(source.name || "Unnamed Calendar");
          continue;
        }

        const events = parseICS(icsText, source.color, userId, source.id);

        const { data: existingData, error: existingErr } = await supabase
          .from("calendar_events")
          .select("id, title, start_time, end_time, location, description, is_all_day")
          .eq("source_id", source.id);

        if (existingErr) {
          failedSources.push(source.name || "Unnamed Calendar");
          continue;
        }

        const existingByBaseKey = new Map<string, any[]>();
        if (existingData) {
          existingData.forEach((e: any) => {
            const startEpoch = new Date(e.start_time).getTime();
            const baseKey = `${startEpoch}_${e.title}_${e.is_all_day}`;
            const list = existingByBaseKey.get(baseKey) || [];
            list.push(e);
            existingByBaseKey.set(baseKey, list);
          });
        }

        const toInsert: any[] = [];
        const toUpdate: any[] = [];

        events.forEach((newEvent) => {
          const startEpoch = new Date(newEvent.start_time!).getTime();
          const baseKey = `${startEpoch}_${newEvent.title}_${newEvent.is_all_day}`;
          const matches = existingByBaseKey.get(baseKey);

          if (matches && matches.length > 0) {
            const existing = matches.shift()!;
            if (matches.length === 0) {
              existingByBaseKey.delete(baseKey);
            }

            if (
              new Date(existing.end_time).getTime() !== new Date(newEvent.end_time!).getTime() ||
              existing.location !== newEvent.location ||
              existing.description !== newEvent.description
            ) {
              toUpdate.push({
                ...newEvent,
                id: existing.id,
              });
            }
          } else {
            toInsert.push(newEvent);
          }
        });

        const toDeleteIds = Array.from(existingByBaseKey.values())
          .flat()
          .map((e) => e.id);

        if (toDeleteIds.length > 0) {
          const chunkSize = 200;
          for (let i = 0; i < toDeleteIds.length; i += chunkSize) {
            await supabase.from("calendar_events").delete().in("id", toDeleteIds.slice(i, i + chunkSize));
          }
          didSync = true;
        }

        if (toUpdate.length > 0) {
          const chunkSize = 200;
          for (let i = 0; i < toUpdate.length; i += chunkSize) {
            await supabase.from("calendar_events").upsert(toUpdate.slice(i, i + chunkSize));
          }
          didSync = true;
        }

        if (toInsert.length > 0) {
          const chunkSize = 200;
          for (let i = 0; i < toInsert.length; i += chunkSize) {
            await supabase.from("calendar_events").insert(toInsert.slice(i, i + chunkSize));
          }
          didSync = true;
        }
      } catch (e) {
        console.error(`Failed to background sync source ${source.name}`, e);
        failedSources.push(source.name || "Unnamed Calendar");
      } finally {
        clearTimeout(timeoutId);
      }
    }

    syncRecord[userId] = Date.now();
  } catch (e) {
    console.error("Failed background calendar sync", e);
  } finally {
    isSyncing = false;
    syncErrorsCache[userId] = failedSources;
  }

  return { errors: failedSources, didSync };
}