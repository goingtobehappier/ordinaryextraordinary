"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CalendarRange } from "lucide-react";
import { useCockpit } from "@/store/cockpit";
import { WEEKDAY_KO, parseISODate, rangeEnd, spanDates, weekdayIndex } from "@/lib/date";
import { CategoryBadge, GlassButton } from "@/components/ui/Glass";

const dayLabel = (iso: string) => {
  const d = parseISODate(iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY_KO[weekdayIndex(iso)]})`;
};

/**
 * 종일 기간 일정을 마지막 날이 아닌 날짜에서 완료(종료)하려 할 때의 확인 창.
 * 종료하면 기간 전체가 완료로 표시됨. 기본 포커스는 안전한 '취소', Esc·바깥 클릭 = 취소
 */
export function AllDayEndDialog() {
  const prompt = useCockpit((s) => s.endPrompt);
  const resolve = useCockpit((s) => s.resolveEndPrompt);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!prompt) return;
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => {
      if (prev?.isConnected) prev.focus();
    };
  }, [prompt]);

  if (!prompt) return null;
  const { todo, date } = prompt;
  const days = spanDates(todo).length;
  const answer = (ok: boolean) => void resolve(ok);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return createPortal(
    <div
      data-keep-selection
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/20 backdrop-blur-sm print:hidden"
      onPointerDown={stop}
      onClick={stop}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) answer(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          answer(false);
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="all-day-end-title"
        aria-describedby="all-day-end-desc"
        className="w-[400px] max-w-[calc(100vw-32px)] rounded-lg border border-white/40 bg-white/90 p-5 shadow-2xl backdrop-blur-2xl"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-apple-blue/10">
            <CalendarRange className="size-[18px] text-apple-blue" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="all-day-end-title" className="text-[15px] font-semibold text-ink">
              {days}일 연속 일정 종료하시겠습니까?
            </h2>
            <div className="mt-2 rounded-md bg-black/[0.04] px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <CategoryBadge category={todo.category} />
                <span className="truncate text-sm font-medium text-ink">{todo.title}</span>
              </div>
              <p className="mt-1.5 text-xs tabular-nums text-ink-2">
                {dayLabel(todo.date)} – {dayLabel(rangeEnd(todo))} · 종일 {days}일
              </p>
            </div>
            <p id="all-day-end-desc" className="mt-2 text-xs leading-relaxed text-ink-2">
              {dayLabel(date)}은 마지막 날이 아니에요. 종료하면 기간 전체가 완료로 표시돼요.
            </p>
          </div>
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <GlassButton ref={cancelRef} onClick={() => answer(false)} className="bg-black/5">
            취소
          </GlassButton>
          <GlassButton variant="primary" onClick={() => answer(true)}>
            {days}일 일정 종료
          </GlassButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}
