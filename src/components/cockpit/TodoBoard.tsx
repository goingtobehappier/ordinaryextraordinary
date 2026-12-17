"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  GripVertical,
  Loader2,
  Plus,
  Repeat as RepeatIcon,
  Settings2,
  Tags,
  Trash2,
} from "lucide-react";
import { DEFAULT_TAG, useCockpit } from "@/store/cockpit";
import { useAssistant } from "@/store/assistant";
import { addDays, formatLong, isCarryOver, isDoneOn, isMultiDay, minutesToTime, occurrenceDate, occursOn, rangeLabel, rangeLength, shortMonthDay, timeToMinutes, todayISO, timedOn } from "@/lib/date";
import { startTodoDrag } from "@/lib/dnd";
import {
  REPEAT_LABEL,
  REPEATS,
  type Category,
  type Repeat,
  type Todo,
} from "@/lib/types";
import { cn } from "@/lib/cn";
import { getKoreanHoliday } from "@/lib/holidays";
import { HolidayBadge } from "./HolidayBadge";
import { formatCombo } from "@/hooks/useHotkeys";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useVerticalSplit } from "@/hooks/useVerticalSplit";
import { useHorizontalSplit } from "@/hooks/useSplit";
import { SplitHandle } from "@/components/ui/SplitHandle";
import { CategoryBadge, GlassButton, GlassInput, GlassPanel, Kbd, TagChip } from "@/components/ui/Glass";
import { CategoryPicker } from "./CategoryPicker";
import { CategoryFilterChips, useActiveCategoryFilter } from "./CategoryFilterChips";
import { useCategories, useCategoryStyle } from "@/store/categories";
import { TagChipInput, finalizeTags } from "./TagChipInput";
import { createClient } from "@/lib/supabase/client";
import { resolveTodoTags } from "@/lib/tagInference";
import { TimeBlocks } from "./TimeBlocks";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { ExternalEventStrip } from "./ExternalEvents";
import { AllDayInline } from "./AllDayBanner";

export const NEW_TODO_INPUT_ID = "cockpit-new-todo";

/** 태그 문자열 파싱. 비어 있으면 기본 태그(기타업무) */
export function parseTags(raw: string): string[] {
  const tags = Array.from(
    new Set(
      raw
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#/, "").trim())
        .filter(Boolean),
    ),
  );
  return tags.length ? tags : [DEFAULT_TAG];
}

export function TodoBoard() {
  const openCategoryEditor = useCategories((s) => s.setEditorOpen);
  const view = useCockpit((s) => s.view);
  const selectedDate = useCockpit((s) => s.selectedDate);
  const setSelectedDate = useCockpit((s) => s.setSelectedDate);
  const allTodos = useCockpit((s) => s.todos);
  const storedActiveCategories = useCockpit((s) => s.activeCategories);
  const toggleCategory = useCockpit((s) => s.toggleCategory);
  const clearCategories = useCockpit((s) => s.clearCategories);
  const clearTags = useCockpit((s) => s.clearTags);
  const query = useCockpit((s) => s.searchQuery);
  const loading = useCockpit((s) => s.loading);

  const [prefillStart, setPrefillStart] = useState<{ start: string; nonce: number } | null>(null);
  const isMobile = useIsMobile();
  /** 모바일: 시간 미지정 목록 ↔ 타임블록 경계선 (위 목록의 최대 높이를 조절) */
  const { bindContainer: mobileSplitContainer, ...mobileSplit } = useVerticalSplit({
    storageKey: "oe.split.mobile-untimed",
    defaultRatio: 0.3,
    minTop: 80,
    minBottom: 160,
    handleSize: 16,
  });
  /** 태블릿 이상: 할 일 목록 ↔ 타임블록 너비 (더블클릭 = 기본 11:9) */
  const { bindContainer: listSplitContainer, ...listSplit } = useHorizontalSplit({
    storageKey: "oe.split.list-timeblocks",
    defaultRatio: 0.55,
    minStart: 240,
    minEnd: 220,
  });
  const startDraft = useAssistant((s) => s.startDraft);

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

  // 2차(#해시태그)는 필터 칩 없이 검색으로만 조회. 1차 태그 필터만 적용
  const activeCategories = useActiveCategoryFilter(storedActiveCategories);

  // 오늘을 볼 때만: 지난 날짜의 미완료 단일 일정을 원래 날짜 그대로 목록에 함께 표시 (타임블록에는 올리지 않음)
  const overdue = useCockpit((s) => s.overdue);
  const isTodayView = selectedDate === todayISO();
  const holiday = getKoreanHoliday(selectedDate);
  const carryOver = useMemo(
    () => (isTodayView ? overdue.filter((t) => isCarryOver(t, selectedDate)) : []),
    [isTodayView, overdue, selectedDate],
  );

  const q = query.trim().toLowerCase().replace(/^#/, "");
  const matches = (t: Todo) =>
    (activeCategories.length === 0 || activeCategories.includes(t.category)) &&
    (!q ||
      t.title.toLowerCase().includes(q) ||
      t.category.includes(q) ||
      t.tags.some((tag) => tag.toLowerCase().includes(q)));
  const visible = dayTodos.filter(matches);
  // 같은 id가 두 번 보이지 않도록 (이동 중 낙관적 상태에서 이월 목록과 겹치는 순간 방지)
  const visibleCarry = carryOver.filter((t) => matches(t) && !visible.some((v) => v.id === t.id));
  // 목록(시간 미지정 영역 포함)에만 이월 항목을 뒤에 붙임. 타임블록에는 visible만 전달
  const listTodos = visibleCarry.length ? [...visible, ...visibleCarry] : visible;

  const doneCount = dayTodos.filter((t) => isDoneOn(t, selectedDate)).length;
  const noFilter = activeCategories.length === 0;
  const untimed = isMobile ? [...visible.filter((t) => !t.start_time), ...visibleCarry] : [];

  return (
    // 데스크톱: 남은 높이를 채움 / 태블릿: 고정 높이
    // 모바일(타임블록 탭): 입력 바 없이 화면 높이(하단 탭 제외)를 거의 다 타임블록에 씀
    <GlassPanel
      className={cn(
        "@container flex min-h-0 min-w-0 flex-col overflow-hidden md:h-[720px] lg:h-auto lg:flex-1",
        isMobile && "h-[calc(100dvh-96px-env(safe-area-inset-bottom))] min-h-[520px]",
      )}
    >
      {/* 헤더 + 태그 필터 */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-y-2 border-b border-black/5 pb-3 pt-3.5 sm:pt-4 xl:flex-nowrap",
          // 모바일: 날짜 전체가 한 줄에 보이도록 좌우 여백·간격을 줄임
          isMobile ? "gap-x-2 px-3" : "gap-x-4 px-4 sm:px-6",
          // 라이트모드: 날짜·종일·태그 필터를 한 줄로 (태그는 이 줄 안에서 가로 스크롤)
          "lite:gap-y-1 lite:py-1.5 lite:md:flex-nowrap lite:md:gap-x-2 lite:md:px-3",
        )}
      >
        {view === "day" && (
          <div className="flex shrink-0">
            <GlassButton className="px-1.5" onClick={() => setSelectedDate(addDays(selectedDate, -1))} aria-label="이전 날">
              <ChevronLeft className="size-4" />
            </GlassButton>
            <GlassButton className="px-1.5" onClick={() => setSelectedDate(addDays(selectedDate, 1))} aria-label="다음 날">
              <ChevronRight className="size-4" />
            </GlassButton>
          </div>
        )}
        {/* 모바일: 날짜는 말줄임 없이 전체 표시 (줄어들지 않음, 공간이 부족하면 토글 버튼이 다음 줄로) */}
        <div className={cn(isMobile ? "shrink-0" : "min-w-0 shrink lite:shrink-0")}>
          <h2
            className={cn(
              "font-semibold tracking-[-0.01em]",
              isMobile ? "whitespace-nowrap text-[16px]" : "truncate text-[17px] sm:text-[19px] lite:text-[15px]",
            )}
          >
            {formatLong(selectedDate)}
            {selectedDate === todayISO() && (
              <span className={cn("font-medium text-apple-blue", isMobile ? "ml-1.5 text-xs" : "ml-2 text-sm")}>오늘</span>
            )}
            {holiday && (
              <HolidayBadge
                name={holiday}
                className={cn("inline-block max-w-[10rem] align-middle", isMobile ? "ml-1.5" : "ml-2 px-1.5 text-[11px]")}
              />
            )}
          </h2>
          <p className="truncate text-xs text-ink-2">
            {dayTodos.length}개 중 {doneCount}개 완료
            {carryOver.length > 0 && <> · 지난 미완료 {carryOver.length}</>}
            {loading && <Loader2 className="ml-1.5 inline size-3 animate-spin" />}
          </p>
        </div>

        {/* 종일 일정(연차·휴가·여행): 날짜 바로 오른쪽, 같은 줄 — 남는 폭을 쓰고 넘치면 이 영역만 가로 스크롤 */}
        <AllDayInline
          date={selectedDate}
          compact={isMobile}
          className={cn("flex-1", isMobile ? "min-w-[30px]" : "min-w-[80px]")}
        />

        {/* 모바일 일간: 1차 태그 필터만 아랫줄 전체 폭 + 가로 스크롤 (주간은 주간 바에 있음) */}
        {isMobile && view === "day" && (
          <CategoryFilterChips value={activeCategories} onToggle={toggleCategory} onClear={clearCategories} className="w-full" />
        )}

        {/* 1차 태그 필터: 모바일(앱)에서는 렌더링하지 않음 / 소형 화면: 아랫줄 전체 폭 / 데스크톱: 우측 정렬. 2차 태그는 검색으로만 조회 */}
        {!isMobile && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 pb-0.5 xl:ml-auto xl:w-auto xl:max-w-[66%] lite:ml-auto lite:w-auto lite:flex-nowrap lite:pb-0">
          <Tags className="size-4 shrink-0 text-ink-2" />
          <button
            onClick={clearTags}
            className={cn(
              "shrink-0 rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors",
              noFilter ? "bg-ink text-white" : "bg-black/5 text-ink-2 hover:bg-black/10",
            )}
          >
            전체
          </button>
          {/* 주간 보기에서는 위 주간 바의 칩이 같은 필터를 다루므로 중복 표시하지 않음 */}
          {view !== "week" && (
            <CategoryFilterChips
              value={activeCategories}
              onToggle={toggleCategory}
              onClear={clearCategories}
              className="mx-0 shrink-0 overflow-visible px-0 lite:shrink lite:overflow-x-auto"
            />
          )}
          <button
            onClick={() => openCategoryEditor(true)}
            title="1차 태그 이름 편집"
            aria-label="1차 태그 이름 편집"
            className="shrink-0 rounded-md p-1 text-ink-2 transition-colors hover:bg-black/5 hover:text-ink"
          >
            <Settings2 className="size-3.5" />
          </button>
        </div>
        )}
      </div>

      {/* 모바일은 입력 바 없음 — 일정 추가는 O.E. Buddy 탭에서 (타임블록 빈 칸을 탭하면 시간이 채워진 채로 이동) */}
      {!isMobile && <AddTodoForm prefill={prefillStart} />}
      <ExternalEventStrip date={selectedDate} />

      {isMobile ? (
        // 모바일: 시간 미지정 할 일(상단, 콤팩트) + 타임블록(나머지 전체)
        <div ref={mobileSplitContainer} className="flex min-h-0 flex-1 flex-col">
          <UntimedStrip
            todos={untimed}
            date={selectedDate}
            maxHeight={mobileSplit.topPx > 0 ? mobileSplit.topPx : undefined}
          />
          {untimed.length > 0 && (
            <SplitHandle {...mobileSplit.handleProps} line label="시간 미지정 · 타임블록 높이 조절" />
          )}
          <TimeBlocks
            todos={visible}
            date={selectedDate}
            showCheck
            className="flex-1"
            onPickSlot={(start) => startDraft(`${formatLong(selectedDate)} ${start}에 `)}
          />
        </div>
      ) : (
        // 태블릿 이상: 목록 · 타임블록 좌우
        <div
          ref={listSplitContainer}
          style={listSplit.style}
          className="grid min-h-0 flex-1 grid-rows-1 md:[grid-template-columns:var(--split-cols)]"
        >
          <TodoList todos={listTodos} date={selectedDate} emptyFiltered={dayTodos.length + carryOver.length > 0} />
          <SplitHandle {...listSplit.handleProps} label="할 일 목록 · 타임블록 너비 조절" className="hidden md:flex" />
          <TimeBlocks
            todos={visible}
            date={selectedDate}
            onPickSlot={(start) => setPrefillStart({ start, nonce: Date.now() })}
          />
        </div>
      )}
    </GlassPanel>
  );
}

/** 기간 업무 뱃지 (예: 12/7–12/8 · 2일) */
export function RangeBadge({ todo }: { todo: Todo }) {
  if (!isMultiDay(todo)) return null;
  return (
    <span
      title={`기간 업무 · ${formatLong(todo.date)} ~ ${rangeLabel(todo)} (${rangeLength(todo)}일)`}
      className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md bg-[#007aff]/10 px-1.5 py-px text-[10px] font-medium tabular-nums text-[#0057b8]"
    >
      <CalendarRange className="size-3" aria-hidden />
      {rangeLabel(todo)}
    </span>
  );
}

/** 오늘 목록에 함께 보이는 지난 미완료 항목의 원래 예정일 뱃지 (예: 11/22) */
function CarryOverBadge({ date }: { date: string }) {
  return (
    <span
      title={`${formatLong(date)}에 예정된 미완료 일정`}
      className="shrink-0 whitespace-nowrap rounded-md bg-[#ff9500]/10 px-1.5 py-px text-[10px] font-medium tabular-nums text-[#9a4a00]"
    >
      {shortMonthDay(date)}
    </span>
  );
}

// ───────────────────────────── 모바일: 시간 미지정 할 일 ─────────────────────────────
/**
 * 타임블록에 나타나지 않는(시간 없는) 할 일을 상단에 콤팩트하게.
 * 왼쪽 체크 = 즉시 완료 토글 / 본문 탭 = 편집 창(제목·시간·태그·세부 메모)
 */
function UntimedStrip({ todos, date, maxHeight }: { todos: Todo[]; date: string; maxHeight?: number }) {
  const toggleDone = useCockpit((s) => s.toggleDone);
  const selectTodo = useCockpit((s) => s.selectTodo);
  const styleOf = useCategoryStyle();
  if (!todos.length) return null;

  return (
    <section
      aria-label="시간 미지정 할 일"
      className="flex min-h-0 shrink-0 flex-col px-3 pb-1 pt-2.5"
      style={{ maxHeight: maxHeight ?? 160 }}
    >
      <p className="mb-1 shrink-0 px-1 text-[11px] font-medium text-ink-2">
        시간 미지정 <span className="tabular-nums">{todos.length}</span>
      </p>
      <ul className="scroll-thin min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        {todos.map((t) => {
          // 하루짜리는 원래 날짜, 기간 업무는 그 날짜에 완료 기록 (occurrenceDate)
          const doneDate = occurrenceDate(t, date);
          const done = isDoneOn(t, doneDate);
          const carried = isCarryOver(t, date);
          return (
            <li key={t.id} className="flex min-h-10 items-center rounded-md active:bg-black/[0.04]">
              <button
                type="button"
                onClick={() => void toggleDone(t, doneDate)}
                aria-label={done ? `${t.title} 완료 취소` : `${t.title} 완료`}
                aria-pressed={done}
                className="flex size-10 shrink-0 items-center justify-center outline-none"
              >
                <span
                  className={cn(
                    "flex size-[18px] items-center justify-center rounded-full border-[1.5px] transition-colors",
                    done ? "border-apple-mint bg-apple-mint" : "border-black/25",
                  )}
                >
                  <Check className={cn("size-3 text-white", !done && "opacity-0")} strokeWidth={3} />
                </span>
              </button>
              <button
                type="button"
                onClick={() => selectTodo(t.id)}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 pr-2 text-left outline-none"
              >
                <span className={cn("size-1.5 shrink-0 rounded-full", styleOf(t.category).dot)} aria-hidden />
                <span className={cn("min-w-0 flex-1 truncate text-sm", done && "text-ink-2 line-through")}>{t.title}</span>
                {carried && <CarryOverBadge date={t.date} />}
                <RangeBadge todo={t} />
                <span className="shrink-0 text-[11px] text-ink-2">{t.category}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ───────────────────────────── 추가 폼 ─────────────────────────────
/**
 * 키보드 동선: 할 일 → (Enter) 시작 → 종료 → 1차 태그 → 2차 태그 → (Enter) 추가
 *  - 시간 칸이 비어 있거나 두 번째 Enter → 시간 없이 1차 태그로
 *  - 1차 태그 Enter → 선택값(없으면 '업무') 확정 후 2차 태그로
 *  - 2차 태그 Enter → 제출 (비어 있으면 '기타업무')
 */
function AddTodoForm({ prefill }: { prefill: { start: string; nonce: number } | null }) {
  const selectedDate = useCockpit((s) => s.selectedDate);
  const addTodo = useCockpit((s) => s.addTodo);
  const combo = useCockpit((s) => s.shortcuts.newTodo);

  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [category, setCategory] = useState<Category | null>(null);
  const [tagChips, setTagChips] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [repeat, setRepeat] = useState<Repeat>("none");
  /** 기간 업무 종료일 (선택). 비우거나 시작일 이하면 하루짜리 */
  const [endDate, setEndDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [timeError, setTimeError] = useState(false);

  const titleRef = useRef<HTMLInputElement>(null);
  const startRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const categoryRef = useRef<HTMLButtonElement>(null);
  const tagsRef = useRef<HTMLInputElement>(null);

  // 타임라인 빈 칸 클릭 → 시작/종료(1시간)를 채우고 제목에 포커스
  const [appliedNonce, setAppliedNonce] = useState<number | null>(null);
  if (prefill && prefill.nonce !== appliedNonce) {
    setAppliedNonce(prefill.nonce);
    setStart(prefill.start);
    setEnd(minutesToTime(timeToMinutes(prefill.start)! + 60));
    setTimeError(false);
  }
  useEffect(() => {
    if (prefill) titleRef.current?.focus();
  }, [prefill]);

  // 한글 IME 조합 중 Enter는 무시
  const isEnter = (e: React.KeyboardEvent) => e.key === "Enter" && !e.nativeEvent.isComposing;

  function onTitleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") e.currentTarget.blur();
    if (!isEnter(e)) return;
    e.preventDefault();
    if (title.trim()) startRef.current?.focus();
  }

  function onStartKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!isEnter(e)) return;
    e.preventDefault();
    if (!e.currentTarget.value) {
      // 시간 미입력 → 시간 없이 태그로
      setStart("");
      setEnd("");
      setTimeError(false);
      categoryRef.current?.focus();
    } else {
      endRef.current?.focus();
    }
  }

  function onEndKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!isEnter(e)) return;
    e.preventDefault();
    categoryRef.current?.focus();
  }

  async function submit(finalTags?: string[]) {
    const t = title.trim();
    if (saving) return;
    if (!t) {
      titleRef.current?.focus();
      return;
    }
    if (start && end && end <= start) {
      setTimeError(true);
      startRef.current?.focus();
      return;
    }
    setSaving(true);
    // 직접 고르지 않은 1차·2차 태그는 과거 이력(DB 전체 기간)에서 찾아 채움 — 없으면 기본값
    const resolved = await resolveTodoTags(
      createClient(),
      useCockpit.getState().userId ?? "",
      t,
      { category, tags: finalTags ?? finalizeTags(tagChips, tagDraft) },
      { categories: useCategories.getState().labels },
    );
    const created = await addTodo({
      title: t,
      category: resolved.category,
      date: selectedDate,
      end_date: repeat === "none" && endDate > selectedDate ? endDate : null,
      // 시간·반복은 선택 사항: 비우면 null / 반복 없음
      start_time: start || null,
      end_time: start ? end || null : null,
      tags: resolved.tags,
      repeat,
    });
    setSaving(false);
    if (created) {
      setTitle("");
      setStart("");
      setEnd("");
      setCategory(null);
      setTagChips([]);
      setTagDraft("");
      setRepeat("none");
      setEndDate("");
      setTimeError(false);
      titleRef.current?.focus();
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-tour="quick-add"
      // 패널 폭 기준(화면 폭 아님: 좌우 열 너비를 조절할 수 있음). 1520px 미만이면 제목 입력이 윗줄 전체,
      // 시간·태그·반복·추가는 아랫줄에서 줄바꿈 → 제목칸이 다른 칸에 밀려 찌그러지지 않음
      // 라이트모드: 제목은 최소 280px(패널이 더 좁으면 한 줄 전체)를 먼저 확보하고 시간이 옆에, 나머지는 아랫줄로
      className="flex flex-wrap items-center gap-2 border-b border-black/5 px-4 py-3 sm:px-6 @min-[1520px]:flex-nowrap lite:gap-1.5 lite:px-3 lite:py-1.5"
    >
      <div className="relative min-w-0 flex-1 basis-full @min-[1520px]:basis-0 lite:grow-[3] lite:basis-[280px]">
        <Plus className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-apple-blue" />
        <GlassInput
          id={NEW_TODO_INPUT_ID}
          ref={titleRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={onTitleKeyDown}
          placeholder="할 일 → Enter → 시간 → 1차 태그 → #2차 태그 → Enter"
          className="w-full truncate pl-9 pr-3 @min-[480px]:pr-20 lite:h-8 lite:pl-8 lite:pr-10"
          maxLength={300}
          autoComplete="off"
        />
        <span className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 gap-0.5 @min-[480px]:flex">
          {formatCombo(combo).map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
      </div>
      <div
        className={cn(
          "flex h-9 shrink-0 items-center gap-1 rounded-md border border-black/5 bg-white/60 px-2 text-sm lite:h-8 lite:px-1.5 lite:text-xs",
          timeError && "ring-2 ring-[#ff3b30]/50",
        )}
        title={timeError ? "종료 시간은 시작 시간 이후여야 합니다" : "시간 (선택)"}
      >
        <Clock className="size-3.5 text-ink-2" />
        <input
          ref={startRef}
          type="time"
          value={start}
          onKeyDown={onStartKeyDown}
          onChange={(e) => {
            setStart(e.target.value);
            setTimeError(false);
          }}
          className="bg-transparent tabular-nums outline-none"
          aria-label="시작 시간 (선택)"
        />
        <span className="text-ink-2">–</span>
        <input
          ref={endRef}
          type="time"
          value={end}
          onKeyDown={onEndKeyDown}
          onChange={(e) => {
            setEnd(e.target.value);
            setTimeError(false);
          }}
          className="bg-transparent tabular-nums outline-none"
          aria-label="종료 시간 (선택)"
        />
      </div>
      {/* 기간(선택): 선택한 날짜부터 이 날짜까지 이어지는 업무. 반복 일정에는 쓰지 않음 */}
      {repeat === "none" && (
        <label
          className={cn(
            "flex h-9 shrink-0 items-center gap-1 rounded-md border border-black/5 bg-white/60 px-2 text-sm lite:h-8 lite:px-1.5",
            endDate && endDate <= selectedDate && "ring-2 ring-[#ff3b30]/50",
          )}
          title="기간 업무: 종료일 (선택)"
        >
          <CalendarRange className="size-3.5 text-ink-2" aria-hidden />
          <span className="text-xs text-ink-2">~</span>
          <input
            type="date"
            value={endDate}
            min={addDays(selectedDate, 1)}
            onChange={(e) => setEndDate(e.target.value)}
            className="w-[118px] bg-transparent text-xs tabular-nums outline-none"
            aria-label="종료일 (선택, 기간 업무)"
          />
          {endDate && (
            <button
              type="button"
              onClick={() => setEndDate("")}
              className="rounded px-0.5 text-xs text-ink-2 hover:bg-black/5"
              aria-label="종료일 지우기"
            >
              ×
            </button>
          )}
        </label>
      )}
      <CategoryPicker
        ref={categoryRef}
        value={category}
        onChange={setCategory}
        onDone={() => tagsRef.current?.focus()}
        className="w-[112px] shrink-0 lite:w-[104px] lite:[&>button]:h-8"
      />
      <TagChipInput
        ref={tagsRef}
        chips={tagChips}
        onChipsChange={setTagChips}
        draft={tagDraft}
        onDraftChange={setTagDraft}
        onSubmit={(tags) => void submit(tags)}
        className="min-w-[160px] flex-1 @min-[1520px]:w-56 @min-[1520px]:flex-none lite:min-w-[104px] lite:[&>div]:h-8"
      />
      <select
        value={repeat}
        onChange={(e) => setRepeat(e.target.value as Repeat)}
        className="h-9 shrink-0 rounded-md border border-black/5 bg-white/60 px-2 text-sm outline-none focus:ring-2 focus:ring-apple-blue/40 lite:h-8 lite:px-1 lite:text-xs"
        aria-label="반복 (선택)"
      >
        {REPEATS.map((r) => (
          <option key={r} value={r}>
            {REPEAT_LABEL[r]}
          </option>
        ))}
      </select>
      <GlassButton type="submit" variant="primary" className="h-9 shrink-0 whitespace-nowrap px-4 lite:h-8 lite:px-3" disabled={!title.trim() || saving}>
        {saving ? <Loader2 className="size-4 animate-spin" /> : "추가"}
      </GlassButton>
    </form>
  );
}

// ───────────────────────────── 목록 ─────────────────────────────
export function TodoList({
  todos,
  date,
  emptyFiltered,
  compact = false,
  emptyHint = "위 입력창에서 할 일을 추가해 보세요.",
  className,
}: {
  todos: Todo[];
  date: string;
  emptyFiltered: boolean;
  /** 좁은 영역(월간 보기 우측)용: 태그를 1개만 표시하고 테두리 제거 */
  compact?: boolean;
  emptyHint?: string;
  className?: string;
}) {
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  const selectTodo = useCockpit((s) => s.selectTodo);
  const toggleDone = useCockpit((s) => s.toggleDone);
  const [pendingDelete, setPendingDelete] = useState<Todo | null>(null);

  if (todos.length === 0) {
    return (
      <div className={cn("flex min-w-0 flex-col items-center justify-center gap-1 break-keep px-4 py-6 text-center text-sm text-ink-2", !compact && "border-b border-black/5 md:border-b-0 md:border-r", className)}>
        <p className="font-medium text-ink">{emptyFiltered ? "필터에 맞는 할 일이 없어요" : "이 날은 비어 있어요"}</p>
        <p className="max-w-[320px]">{emptyFiltered ? "태그 필터나 검색어를 확인하세요." : emptyHint}</p>
      </div>
    );
  }

  return (
    <>
    <ul className={cn("min-h-0 min-w-0 space-y-0.5 overflow-y-auto px-2 py-2 sm:px-3 scroll-thin lite:px-1 lite:py-1", compact ? "px-2 sm:px-3" : "border-b border-black/5 md:border-b-0 md:border-r", className)}>
      {todos.map((t) => {
        // 단일 일정은 원래 날짜에 완료 기록 (지난 미완료 항목도 원래 날짜의 완료로 남음)
        const doneDate = occurrenceDate(t, date);
        const done = isDoneOn(t, doneDate);
        const carried = isCarryOver(t, date);
        const selected = t.id === selectedTodoId;
        // 종일 일정은 시간이 없어도 '시간 미지정'(주황 표시)으로 보지 않음
        const untimed = !t.start_time && !t.is_all_day;
        const hint = t.is_all_day
          ? "종일 일정 · 다른 날짜로 끌어다 놓을 수 있어요"
          : untimed
          ? "시간 미지정 · 타임블록으로 끌어다 놓기"
          : compact
            ? "달력의 다른 날짜로 끌어다 놓을 수 있어요"
            : "타임블록이나 다른 날짜로 끌어다 놓을 수 있어요";
        return (
          <li key={t.id}>
            <div
              role="button"
              tabIndex={0}
              draggable
              onDragStart={(e) => startTodoDrag(e, t, date)}
              data-untimed={untimed || undefined}
              onClick={() => selectTodo(selected ? null : t.id)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  selectTodo(selected ? null : t.id);
                } else if (e.key === "Delete") {
                  // 포커스된 항목에서 Delete 키 → 삭제 확인
                  e.preventDefault();
                  setPendingDelete(t);
                }
              }}
              title={hint}
              className={cn(
                // 1줄 컴팩트 카드. 좌측 3px 테두리: 시간 미지정 = 주황, 시간 배정 = 투명
                "group flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-l-[3px] py-1 pl-0.5 pr-1.5 outline-none sm:gap-2 sm:pr-2",
                "transition-[background-color,border-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-apple-blue/40",
                selected
                  ? "border-apple-blue/30 bg-apple-blue/[0.07] shadow-sm"
                  : "border-transparent hover:bg-white/70",
                untimed ? "border-l-[#ff9500]" : "border-l-transparent",
              )}
            >
              <GripVertical className="size-3.5 shrink-0 cursor-grab text-ink-2/30 group-hover:text-ink-2/70" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleDone(t, doneDate);
                }}
                aria-label={done ? "완료 취소" : "완료"}
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-[background-color,border-color,transform] duration-150 active:scale-90",
                  done ? "border-apple-mint bg-apple-mint" : "border-black/20 hover:border-apple-mint",
                )}
              >
                <Check className={cn("size-3 text-white transition-opacity", done ? "opacity-100" : "opacity-0")} strokeWidth={3} />
              </button>

              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <CategoryBadge category={t.category} />
                <span title={t.title} className={cn("min-w-0 truncate text-[14px] font-medium transition-colors", done && "text-ink-2 line-through")}>
                  {t.title}
                </span>
                {untimed && <span className="sr-only">시간 미지정</span>}
                {t.is_all_day && (
                  <span className="shrink-0 whitespace-nowrap rounded-md bg-apple-blue/10 px-1 text-[10px] font-semibold text-[#0062cc]">
                    종일
                  </span>
                )}
                {/* 지난 미완료: 원래 예정일 뱃지 */}
                {carried && <CarryOverBadge date={t.date} />}
                <RangeBadge todo={t} />
                {t.repeat !== "none" && (
                  <span title={`${REPEAT_LABEL[t.repeat]} 반복`} className="flex shrink-0 items-center text-apple-blue">
                    <RepeatIcon className="size-3" aria-hidden />
                    <span className="sr-only">{REPEAT_LABEL[t.repeat]} 반복</span>
                  </span>
                )}
              </div>

              {/* 태그: 모바일 숨김 · 좁은 폭에선 1개 · 넓은 화면에서 최대 3개 */}
              <div className="hidden max-w-[40%] shrink-0 gap-1 overflow-hidden sm:flex">
                {t.tags.slice(0, compact ? 1 : 3).map((tag, idx) => (
                  <TagChip key={tag} tag={tag} className={cn("max-w-[120px] truncate", idx > 0 && "hidden 2xl:inline-flex")} />
                ))}
              </div>
              <button
                type="button"
                draggable={false}
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingDelete(t);
                }}
                aria-label={`${t.title} 과업 삭제`}
                title="과업 삭제 (Delete)"
                className={cn(
                  "-mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-ink-2/60 outline-none",
                  "opacity-0 transition-[opacity,background-color,color] duration-150 group-hover:opacity-100 group-focus-within:opacity-100",
                  // 터치 기기(hover 없음)에서는 항상 노출
                  "[@media(hover:none)]:opacity-100",
                  "hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[#ff3b30]/40",
                  selected && "opacity-100",
                )}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
    <ConfirmDeleteDialog todo={pendingDelete} onClose={() => setPendingDelete(null)} />
    </>
  );
}
