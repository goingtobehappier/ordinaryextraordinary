"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarClock, Loader2, MapPin, X } from "lucide-react";
import { useCockpit } from "@/store/cockpit";
import { useAssistant } from "@/store/assistant";
import { formatLong, isDoneOn, occursOn, timeToMinutes, todayISO, weekdayIndex, timedOn } from "@/lib/date";
import { getKoreanHoliday } from "@/lib/holidays";
import { cn } from "@/lib/cn";
import { GlassButton } from "@/components/ui/Glass";
import { MonthView } from "./MonthView";
import { TodoList } from "./TodoBoard";
import { AllDayInline } from "./AllDayBanner";
import { eventTimeLabel, useExternalEvents, useSourceColors } from "./ExternalEvents";
import { useCalendar } from "@/store/calendar";
import { TAB_BAR_HEIGHT } from "./MobileTabBar";

/**
 * 모바일 월간 탭: 탭 바 위 화면 전체에 이번 달 달력.
 * 날짜를 누르면 그날의 종일 일정·외부 일정·할 일을 하단 시트 팝업으로 보여 줌.
 * (활성일 때만 렌더링 → 탭을 옮기면 열린 팝업도 함께 닫힘)
 */
export function MobileMonthScreen() {
  const [openDate, setOpenDate] = useState<string | null>(null);
  return (
    <div
      className="fixed inset-x-0 top-0 z-30 flex flex-col p-3 md:hidden print:hidden"
      style={{ bottom: `calc(${TAB_BAR_HEIGHT}px + env(safe-area-inset-bottom))` }}
    >
      <MonthView className="h-auto flex-1 sm:h-auto" onPickDate={setOpenDate} />
      {openDate && <DayPopup date={openDate} onClose={() => setOpenDate(null)} />}
    </div>
  );
}

/** 날짜 팝업: 바깥 클릭 · Esc · 닫기 버튼으로 닫힘. 할 일을 누르면 편집 모달이 이 위에 열림 */
function DayPopup({ date, onClose }: { date: string; onClose: () => void }) {
  const allTodos = useCockpit((s) => s.todos);
  const loading = useCockpit((s) => s.loading);
  const setView = useCockpit((s) => s.setView);
  const setMobileTab = useAssistant((s) => s.setMobileTab);
  const external = useExternalEvents(date).filter((e) => !e.allDay);
  const colors = useSourceColors();
  const sources = useCalendar((s) => s.sources);
  const dialogRef = useRef<HTMLDivElement>(null);

  const dayTodos = useMemo(
    () =>
      allTodos
        .filter((t) => occursOn(t, date))
        // 기간 업무는 이 날짜에 따로 정한 시간으로
        .map((t) => timedOn(t, date))
        .sort(
          (a, b) =>
            (timeToMinutes(a.start_time) ?? 9999) - (timeToMinutes(b.start_time) ?? 9999) ||
            a.created_at.localeCompare(b.created_at),
        ),
    [allTodos, date],
  );
  const doneCount = dayTodos.filter((t) => isDoneOn(t, date)).length;
  const holiday = getKoreanHoliday(date);
  const weekend = weekdayIndex(date) >= 5;
  const isToday = date === todayISO();

  // 열릴 때 팝업으로 포커스, 닫히면 누른 날짜 칸으로 복귀
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      if (prev?.isConnected) prev.focus();
    };
  }, []);

  // 포커스가 팝업 밖(body)으로 빠진 상태에서도 Esc로 닫히게. 편집 모달이 열려 있으면 그쪽이 먼저 닫힘
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (useCockpit.getState().selectedTodoId) return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [onClose]);

  const openDay = () => {
    setView("day");
    setMobileTab("timeblock");
    onClose();
  };

  return createPortal(
    <div
      data-keep-selection
      className="fixed inset-0 z-[45] flex items-end justify-center bg-black/25 backdrop-blur-sm sm:items-center print:hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        // 팝업 안의 다이얼로그(종일 일정·삭제 확인)는 각자 Esc를 처리하고 전파를 막음
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="day-popup-title"
        tabIndex={-1}
        // 모바일: 하단 시트 / sm 이상: 가운데 다이얼로그
        className="flex max-h-[85dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-t-xl border border-white/40 bg-white/95 shadow-2xl outline-none backdrop-blur-2xl sm:rounded-xl"
      >
        <header className="flex items-start gap-3 border-b border-black/5 px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2
              id="day-popup-title"
              className={cn("text-[17px] font-semibold", weekend || holiday ? "text-[#c4271d]" : "text-ink")}
            >
              {formatLong(date)}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
              {isToday && <span className="rounded-md bg-apple-blue/10 px-1.5 font-semibold text-apple-blue">오늘</span>}
              {holiday && <span className="rounded-md bg-[#ff3b30]/10 px-1.5 font-semibold text-[#c4271d]">{holiday}</span>}
              {weekend && !holiday && <span className="rounded-md bg-[#ff3b30]/10 px-1.5 font-semibold text-[#c4271d]">주말</span>}
              <span className="tabular-nums">
                {loading ? (
                  <Loader2 className="inline size-3.5 animate-spin" aria-label="불러오는 중" />
                ) : (
                  <>
                    할 일 {doneCount}/{dayTodos.length} 완료
                    {external.length > 0 && ` · 일정 ${external.length}건`}
                  </>
                )}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 -mt-1 flex size-10 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-apple-blue/40"
            aria-label="닫기"
          >
            <X className="size-5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
          <section aria-label="종일 일정" className="border-b border-black/5 px-5 py-2.5">
            <AllDayInline date={date} />
          </section>

          {external.length > 0 && (
            <section aria-labelledby="day-popup-events" className="border-b border-black/5 px-5 py-3">
              <h3 id="day-popup-events" className="mb-1.5 text-xs font-semibold text-ink-2">
                캘린더 일정
              </h3>
              <ul className="space-y-1">
                {external.map((e) => {
                  const color = colors.get(e.sourceId) ?? "#8e8e93";
                  const source = sources.find((s) => s.id === e.sourceId)?.name;
                  return (
                    <li key={e.id} className="flex min-w-0 items-start gap-2.5 rounded-md py-1">
                      <span className="mt-0.5 h-4 w-1 shrink-0 rounded-full" style={{ background: color }} />
                      <span className="w-[86px] shrink-0 text-xs font-semibold tabular-nums text-ink">{eventTimeLabel(e)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block break-keep text-sm text-ink">{e.title}</span>
                        {(e.location || source) && (
                          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-ink-2">
                            {e.location && <MapPin className="size-3 shrink-0" />}
                            <span className="truncate">{[e.location, source].filter(Boolean).join(" · ")}</span>
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section aria-labelledby="day-popup-todos" className="py-2">
            <h3 id="day-popup-todos" className="px-5 pb-0.5 pt-1 text-xs font-semibold text-ink-2">
              할 일
            </h3>
            <TodoList
              todos={dayTodos}
              date={date}
              emptyFiltered={false}
              compact
              emptyHint="아래 버튼으로 일간 보기를 열어 할 일을 추가하세요."
              className="overflow-visible px-3"
            />
          </section>
        </div>

        <footer className="border-t border-black/5 px-5 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 sm:pb-3">
          <GlassButton type="button" onClick={openDay} className="h-11 w-full bg-black/5 text-ink">
            <CalendarClock className="size-4" />
            일간 보기로 열기
          </GlassButton>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
