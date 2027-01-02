// frontend/components/calendar/WeekView.tsx
"use client";

import { CalendarEvent } from "@/types/app.types";
import TimeGridCalendar from "./TimeGridCalendar";

interface Props {
  currentDate: Date;
  events: CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
  onTimeRangeSelected: (start: Date, end: Date) => void;
  onEventMove: (event: CalendarEvent, newStart: Date, newEnd: Date, newIsAllDay?: boolean) => void;
  eventColors: Record<string, string>;
  targetScrollTime: string | null;
  daysCount?: number;
  scrollToNowTrigger?: number;
}

export default function WeekView({
  currentDate,
  events,
  onEventClick,
  onTimeRangeSelected,
  onEventMove,
  eventColors,
  targetScrollTime,
  daysCount = 7,
  scrollToNowTrigger,
}: Props) {
  return (
    <TimeGridCalendar
      currentDate={currentDate}
      events={events}
      onEventClick={onEventClick}
      onTimeRangeSelected={onTimeRangeSelected}
      onEventMove={onEventMove}
      eventColors={eventColors}
      targetScrollTime={targetScrollTime}
      daysCount={daysCount}
      scrollToNowTrigger={scrollToNowTrigger}
    />
  );
}