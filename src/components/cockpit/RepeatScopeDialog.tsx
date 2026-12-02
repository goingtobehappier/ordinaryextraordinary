"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Repeat as RepeatIcon } from "lucide-react";
import { useCockpit, type RepeatScope } from "@/store/cockpit";
import { WEEKDAY_KO, endTimeLabel, parseISODate, shortTime, weekdayIndex } from "@/lib/date";
import { REPEAT_LABEL } from "@/lib/types";
import { CategoryBadge, GlassButton } from "@/components/ui/Glass";

const dayLabel = (iso: string) => {
  const d = parseISODate(iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY_KO[weekdayIndex(iso)]})`;
};

const timeLabel = (start: string | null, end: string | null) =>
  start ? `${shortTime(start)}${end ? `–${endTimeLabel(end)}` : ""}` : "시간 미지정";

/**
 * 반복 일정의 날짜·시간을 옮길 때 적용 범위를 고르는 창.
 * 이번 일정만 / 모든 반복 일정 / 취소(원래 위치 유지 — 저장 전이므로 되돌릴 것이 없음)
 * 기본 포커스는 가장 안전한 '이번 일정만', Esc·바깥 클릭 = 취소
 */
export function RepeatScopeDialog() {
  const prompt = useCockpit((s) => s.repeatPrompt);
  const resolve = useCockpit((s) => s.resolveRepeatPrompt);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!prompt) return;
    const prev = document.activeElement as HTMLElement | null;
    firstRef.current?.focus();
    return () => {
      if (prev?.isConnected) prev.focus();
    };
  }, [prompt]);

  if (!prompt) return null;
  const { todo, occDate, change } = prompt;
  const toDate = change.date ?? occDate;
  const toStart = change.start_time !== undefined ? change.start_time : todo.start_time;
  const toEnd = change.end_time !== undefined ? change.end_time : todo.end_time;
  const pick = (scope: RepeatScope | null) => void resolve(scope);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return createPortal(
    <div
      data-keep-selection
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/20 backdrop-blur-sm print:hidden"
      onPointerDown={stop}
      onClick={stop}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) pick(null);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          pick(null);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="repeat-scope-title"
        aria-describedby="repeat-scope-desc"
        className="w-[400px] max-w-[calc(100vw-32px)] rounded-lg border border-white/40 bg-white/90 p-5 shadow-2xl backdrop-blur-2xl"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-apple-blue/10">
            <RepeatIcon className="size-[18px] text-apple-blue" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="repeat-scope-title" className="text-[15px] font-semibold text-ink">
              반복 일정을 변경할까요?
            </h2>
            <div className="mt-2 rounded-md bg-black/[0.04] px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <CategoryBadge category={todo.category} />
                <span className="truncate text-sm font-medium text-ink">{todo.title}</span>
                <span className="ml-auto shrink-0 text-[11px] text-ink-2">{REPEAT_LABEL[todo.repeat]}</span>
              </div>
              <p className="mt-1.5 flex flex-wrap items-center gap-1 text-xs tabular-nums text-ink-2">
                <span>
                  {dayLabel(occDate)} {timeLabel(todo.start_time, todo.end_time)}
                </span>
                <ArrowRight className="size-3 shrink-0" aria-label="에서" />
                <span className="font-semibold text-ink">
                  {dayLabel(toDate)} {timeLabel(toStart, toEnd)}
                </span>
              </p>
            </div>
            <p id="repeat-scope-desc" className="mt-2 text-xs leading-relaxed text-ink-2">
              이번 일정만 바꾸면 이 회차가 별도 일정으로 분리되고 반복 규칙은 그대로 유지돼요.
            </p>
          </div>
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <GlassButton onClick={() => pick(null)} className="bg-black/5 sm:mr-auto">
            취소
          </GlassButton>
          <GlassButton onClick={() => pick("all")} className="bg-black/5">
            모든 반복 일정 변경
          </GlassButton>
          <GlassButton ref={firstRef} variant="primary" onClick={() => pick("this")}>
            이번 일정만 변경
          </GlassButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}
