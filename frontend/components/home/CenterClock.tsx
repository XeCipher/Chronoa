// frontend/components/home/CenterClock.tsx
"use client";

import { useState, useEffect } from "react";
import { useUiStore } from "@/store/uiStore";
import { HomeClockStyle, getClockTimeParts } from "@/lib/clockStyles";
import {
  EditorialClock,
  SplitEditorialClock,
  OrbitCelestialClock,
  StackedMonumentClock,
} from "./clocks/ClassicAndEditorialClocks";
import {
  ChronoDialClock,
  FlipBoardClock,
  DotMatrixClock,
} from "./clocks/MechanicalClocks";
import { FullscreenClock, ClockTimeOfDay } from "./clocks/FullscreenClock";

interface CenterClockProps {
  clockStyle?: HomeClockStyle;
  showSeconds?: boolean;
  use24Hour?: boolean;
  forceTheme?: "light" | "dark";
  timeOfDay?: ClockTimeOfDay;
  isCompact?: boolean;
}

export default function CenterClock({
  clockStyle,
  showSeconds,
  use24Hour,
  forceTheme,
  timeOfDay,
  isCompact = false,
}: CenterClockProps = {}) {
  const [time, setTime] = useState<Date | null>(() =>
    typeof window !== "undefined" && useUiStore.getState().hasDashboardMounted
      ? new Date()
      : null
  );

  const storeSeconds = useUiStore((state) => state.showHomeSeconds);
  const store24Hour = useUiStore((state) => state.showHome24Hour);
  const storeStyle = useUiStore((state) => state.homeClockStyle);

  const activeStyle = clockStyle ?? storeStyle;
  const activeShowSeconds = showSeconds ?? storeSeconds;
  const activeUse24Hour = use24Hour ?? store24Hour;

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout>;
    let isActive = true;

    // Align ticks to the start of each real second so digital readouts and sweeping dials stay locked
    const syncAndSchedule = () => {
      if (!isActive) return;
      const now = Date.now();
      setTime(new Date(now));
      clearTimeout(timeoutId);
      const delay = 1000 - (now % 1000);
      timeoutId = setTimeout(syncAndSchedule, delay);
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        syncAndSchedule();
      }
    };

    syncAndSchedule();
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", syncAndSchedule);

    return () => {
      isActive = false;
      clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", syncAndSchedule);
    };
  }, []);

  if (!time) {
    return <div className={activeStyle === "fullscreen" ? "w-full h-full" : "h-[200px]"} />;
  }

  const parts = getClockTimeParts(time, activeUse24Hour);
  const themeClass =
    forceTheme === "dark"
      ? "clock-theme-dark"
      : forceTheme === "light"
      ? "clock-theme-light"
      : "clock-theme-auto";

  const renderFace = () => {
    const faceProps = {
      time,
      parts,
      showSeconds: activeShowSeconds,
      use24Hour: activeUse24Hour,
    };

    switch (activeStyle) {
      case "split":
        return <SplitEditorialClock {...faceProps} />;
      case "chrono":
        return <ChronoDialClock {...faceProps} />;
      case "flip":
        return <FlipBoardClock {...faceProps} />;
      case "orbit":
        return <OrbitCelestialClock {...faceProps} />;
      case "stacked":
        return <StackedMonumentClock {...faceProps} />;
      case "dotmatrix":
        return <DotMatrixClock {...faceProps} />;
      case "fullscreen":
        return <FullscreenClock {...faceProps} timeOfDay={timeOfDay} isCompact={isCompact} />;
      case "editorial":
      default:
        return <EditorialClock {...faceProps} />;
    }
  };

  return (
    <div
      key={activeStyle}
      className={`${themeClass} animate-fade-up ${
        activeStyle === "fullscreen" ? "w-full h-full flex items-center justify-center" : ""
      }`}
    >
      {renderFace()}
    </div>
  );
}