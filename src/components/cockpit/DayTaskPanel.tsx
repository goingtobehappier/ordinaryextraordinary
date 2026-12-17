"use client";

import { useMemo, useRef, useState } from "react";
import { CalendarOff, CalendarRange, Clock, List, ListChecks, Loader2, Plus } from "lucide-react";
import { DEFAULT_TAG, useCockpit } from "@/store/cockpit";
import { OFF_DAY_TAG, formatLong, isDoneOn, minutesToTime, occursOn, timeToMinutes, todayISO, timedOn } from "@/lib/date";
import { DEFAULT_CATEGORY } from "@/lib/types";
import { cn } from "@/lib/cn";
import { GlassInput, GlassPanel } from "@/components/ui/Glass";
import { TodoList } from "./TodoBoard";
import { TimeBlocks } from "./TimeBlocks";
import { AllDayInline } from "./AllDayBanner";
import { createClient } from "@/lib/supabase/client";
import { resolveTodoTags } from "@/lib/tagInference";
import { useCategories } from "@/store/categories";

/**
 * 월간 보기 우측 상단: 달력에서 선택한 날짜의 과업 리스트 / 타임블록 전환
 * - 항목 클릭 → 상세 패널, 달력의 다른 날짜로 끌어 옮기기 가능
 * - 타임블록: 월간 보기에서도 블록을 끌어 시간 이동·길이 조절, 목록·달력에서 끌어다 놓아 시간 지정
 * - 간단 추가: 제목만 입력 후 Enter (빈 시간 칸을 누르면 그 시간으로 추가)
 * - 종일 토글을 켜고 추가하면 시간 없이 종일 일정으로 저장 (상세 패널에서 켜고 끌 수 있음)
 * - 종일 + 휴일을 켜고 추가하면 '휴일' 태그가 붙어, 그 날짜에는 업무 일정이 생성·노출·알림되지 않음
 */
export function DayTaskPanel({ className }: { className?: string }) {
  const selectedDate = useCockpit((s) => s.selectedDate);
  const allTodos = useCockpit((s) => s.todos);
  const loading = useCockpit((s) => s.loading);
  const addTodo = useCockpit((s) => s.addTodo);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<"list" | "time">("list");
  /** 타임블록 빈 칸에서 고른 시작 시각 (다음 추가에 1시간으로 적용) */
  const [slot, setSlot] = useState<string | null>(null);
  /** 다음 추가를 종일 일정으로 (켜 두면 계속 유지) */
  const [allDay, setAllDay] = useState(false);
  /** 다음 종일 추가를 '휴일'(업무 일정 제외일)로 */
  const [offDay, setOffDay] = useState(false);
  const asOffDay = allDay && offDay;
  const inputRef = useRef<HTMLInputElement>(null);

  const dayTodos = useMemo(
    () =>
      allTodos
        .filter((t) => occursOn(t, selectedDate))
        // 기간 업무는 이 날짜에 따로 정한 시간으로
        .map((t) => timedOn(t, selectedDate))
        .sort(
          (a, b) =>
            (timeToMinutes(a.start_time) ?? 9999) - (timeToMinutes(b.start_time) ?? 9999) ||
            a.created_at.localeCompare(b.created_at),
        ),
    [allTodos, selectedDate],
  );
  const doneCount = dayTodos.filter((t) => isDoneOn(t, selectedDate)).length;

  async function submit() {
    const t = title.trim();
    if (!t || saving) return;
    setSaving(true);
    // 휴일 지정: 태그 추론 없이 '휴일' 태그 + 업무가 아닌 첫 슬롯(기본 '일정') — 업무 집계에 섞이지 않도록
    const labels = useCategories.getState().labels;
    // 간단 추가는 태그 입력이 없으므로 과거 이력(DB 전체 기간)에서 1차·2차 태그를 찾아 채움 — 없으면 기본값
    const resolved = asOffDay
      ? { category: labels[0] ?? DEFAULT_CATEGORY, tags: [OFF_DAY_TAG] }
      : await resolveTodoTags(
          createClient(),
          useCockpit.getState().userId ?? "",
          t,
          { category: DEFAULT_CATEGORY, tags: [DEFAULT_TAG] },
          { categories: labels },
        );
    const created = await addTodo({
      title: t,
      category: resolved.category,
      date: selectedDate,
      start_time: allDay ? null : slot,
      end_time: !allDay && slot ? minutesToTime(timeToMinutes(slot)! + 60) : null,
      is_all_day: allDay,
      tags: resolved.tags,
      repeat: "none",
    });
    setSaving(false);
    if (created) {
      setTitle("");
      setSlot(null);
    }
  }

  return (
    <GlassPanel className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden print:hidden", className)}>
      <div className="flex items-center gap-3 border-b border-black/5 px-4 py-3 sm:px-5 sm:py-4 lite:gap-2 lite:px-3 lite:py-1.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-apple-blue/10 lite:hidden">
          <ListChecks className="size-[18px] text-apple-blue" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">
            Task List
            {selectedDate === todayISO() && <span className="ml-1.5 text-xs font-medium text-apple-blue">오늘</span>}
          </h2>
          <p className="truncate text-xs text-ink-2">{formatLong(selectedDate)}</p>
        </div>
        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-ink-2">
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : `${doneCount}/${dayTodos.length} 완료`}
        </span>
        {/* 목록 ↔ 타임블록 */}
        <div role="radiogroup" aria-label="표시 방식" className="flex shrink-0 rounded-md bg-black/5 p-0.5">
          {(
            [
              ["list", List, "목록"],
              ["time", Clock, "타임블록 (끌어서 시간 변경)"],
            ] as const
          ).map(([value, Icon, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              aria-label={label}
              title={label}
              onClick={() => setMode(value)}
              className={cn(
                "flex size-7 items-center justify-center rounded-[5px] text-ink-2 transition-colors",
                mode === value ? "bg-white text-ink shadow-sm" : "hover:text-ink",
              )}
            >
              <Icon className="size-3.5" />
            </button>
          ))}
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex items-center gap-2 border-b border-black/5 px-4 py-2.5 lite:px-3 lite:py-1.5"
      >
        <div className="relative min-w-0 flex-1">
          {saving ? (
            <Loader2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-apple-blue" />
          ) : (
            <Plus className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-apple-blue" />
          )}
          <GlassInput
            ref={inputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") e.currentTarget.blur();
            }}
            placeholder={
              asOffDay ? "휴일 추가 (예: 연차) → Enter" : allDay ? "종일 일정 추가 → Enter" : slot ? `${slot}에 할 일 추가 → Enter` : "이 날짜에 할 일 추가 → Enter"
            }
            className="w-full pl-9 lite:h-8"
            maxLength={300}
            autoComplete="off"
            aria-label="선택한 날짜에 할 일 추가"
          />
        </div>
        <button
          type="button"
          aria-pressed={allDay}
          onClick={() => {
            setAllDay((v) => !v);
            setSlot(null);
            inputRef.current?.focus();
          }}
          title={allDay ? "종일 끄기 (시간 지정 일정으로 추가)" : "종일 일정으로 추가 (시간 없이 저장)"}
          className={cn(
            "flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium outline-none transition-colors",
            "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
            allDay ? "bg-apple-blue text-white" : "bg-black/5 text-ink hover:bg-black/10",
          )}
        >
          <CalendarRange className="size-3.5" aria-hidden />
          종일
        </button>
        {allDay && (
          <button
            type="button"
            aria-pressed={offDay}
            onClick={() => {
              setOffDay((v) => !v);
              inputRef.current?.focus();
            }}
            title={offDay ? "휴일 끄기 (일반 종일 일정으로 추가)" : "휴일로 추가: 이 날짜에는 '업무' 일정이 생성·표시·알림되지 않습니다"}
            className={cn(
              "flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium outline-none transition-colors",
              "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
              offDay ? "bg-[#c4271d] text-white" : "bg-black/5 text-ink hover:bg-black/10",
            )}
          >
            <CalendarOff className="size-3.5" aria-hidden />
            휴일
          </button>
        )}
      </form>

      {/* 종일 일정(연차·휴가·휴일): 칩을 누르면 수정, '+'로 추가 — 휴일로 지정하면 이 날짜에는 업무 일정 제외 */}
      <AllDayInline date={selectedDate} compact className="border-b border-black/5 px-4 py-1.5" />

      {mode === "list" ? (
        <TodoList
          todos={dayTodos}
          date={selectedDate}
          emptyFiltered={false}
          compact
          emptyHint="위 입력창에서 추가하거나, 달력 날짜를 더블클릭해 일간 보기로 여세요."
          className="flex-1"
        />
      ) : (
        <TimeBlocks
          todos={dayTodos}
          date={selectedDate}
          showCheck
          className="min-h-[240px] flex-1"
          onPickSlot={(start) => {
            // 시간 칸을 골랐으면 시간 지정 일정
            setAllDay(false);
            setSlot(start);
            inputRef.current?.focus();
          }}
        />
      )}
    </GlassPanel>
  );
}
