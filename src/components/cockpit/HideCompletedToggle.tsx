"use client";

import { useCockpit } from "@/store/cockpit";
import { cn } from "@/lib/cn";

/** 주간·월간 달력 칸의 완료 항목 숨김 스위치 (기본 켜짐: 남은 일만 표시). 설정은 기기에 저장 */
export function HideCompletedToggle({ className }: { className?: string }) {
  const hide = useCockpit((s) => s.hideCompleted);
  const setHide = useCockpit((s) => s.setHideCompleted);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={hide}
      onClick={() => setHide(!hide)}
      title={hide ? "완료한 일정을 숨기고 있어요 · 눌러서 함께 보기" : "완료한 일정도 함께 보고 있어요 · 눌러서 숨기기"}
      className={cn(
        "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-xs text-ink-2 outline-none transition-colors",
        "hover:bg-black/5 hover:text-ink focus-visible:ring-2 focus-visible:ring-apple-blue/40",
        className,
      )}
    >
      완료 항목 숨김
      <span
        aria-hidden
        className={cn(
          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-150",
          hide ? "bg-apple-blue" : "bg-black/15",
        )}
      >
        <span
          className={cn(
            "size-3 rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:transition-none",
            hide ? "translate-x-3.5" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}
