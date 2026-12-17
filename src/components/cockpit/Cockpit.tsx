"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { isFullView, useCockpit, weekStartFor, type ShortcutAction } from "@/store/cockpit";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useRealtimeSync } from "@/hooks/useRealtimeSync";
import { isMobileNow, useIsDesktop, useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/cn";
import { useAssistant } from "@/store/assistant";
import { useLite } from "@/store/lite";
import { AssistantChat } from "./AssistantChat";
import { MobileManagerScreen, MobileTabBar } from "./MobileTabBar";
import { MobileMonthScreen } from "./MobileMonthScreen";
import { addDays, monthGrid, todayISO } from "@/lib/date";
import type { CockpitUser } from "@/lib/types";
import { GlassPanel } from "@/components/ui/Glass";
import { Header } from "./Header";
import { WeekBar } from "./WeekBar";
import { MonthView } from "./MonthView";
import { SearchView } from "./SearchView";
import { SummaryView } from "./SummaryView";
import { TaskEditModal } from "./TaskEditModal";
import { TodoBoard, NEW_TODO_INPUT_ID } from "./TodoBoard";
import { OnboardingTour } from "./OnboardingTour";
import { TaskDetailPanel } from "./TaskDetailPanel";
import { DailyNote, FOCUS_NOTE_EVENT } from "./DailyNote";
import { SplitHandle } from "@/components/ui/SplitHandle";
import { useVerticalSplit } from "@/hooks/useVerticalSplit";
import { useHorizontalSplit } from "@/hooks/useSplit";
import { DayTaskPanel } from "./DayTaskPanel";
import { SEARCH_INPUT_ID } from "./SearchBar";
import { ShortcutSettings } from "./ShortcutSettings";
import { TaskReminders } from "./TaskReminders";
import { CalendarSyncModal } from "./CalendarSyncModal";
import { useCalendar } from "@/store/calendar";
import { useLunch } from "@/store/lunch";
import { useAllDay } from "@/store/allDay";
import { useCategories } from "@/store/categories";
import { CategoryEditor } from "./CategoryEditor";
import { RepeatScopeDialog } from "./RepeatScopeDialog";
import { AllDayEndDialog } from "./AllDayEndDialog";
import { AllDayEditorHost } from "./AllDayBanner";
import { FloatingAssistant, useAssistantHotkey } from "./FloatingAssistant";

const noopSubscribe = () => () => {};

/** 서버 렌더와 첫 클라이언트 렌더를 일치시키기 위한 마운트 여부 (타임존·localStorage 의존 UI 보호) */
function useMounted() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

/** 클릭해도 선택을 유지하는 요소: 조작 가능한 요소 + 명시적으로 표시한 영역 */
const KEEP_SELECTION =
  "button, a, input, textarea, select, label, [role=button], [role=option], [role=combobox], [role=tab], [role=dialog], [contenteditable=true], [data-keep-selection]";

/**
 * 선택 해제 (Deselect)
 * - 빈 배경 / 타임라인 빈 칸 / 바깥 레이아웃 클릭 → 선택 해제
 *   (document 캡처 단계에서 감지하므로 하위 컴포넌트의 stopPropagation과 무관하게 동작)
 * - ESC → 선택 해제 (드롭다운이 열려 있으면 드롭다운이 먼저 닫힘)
 */
function useDeselect() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || !useCockpit.getState().selectedTodoId) return;
      const target = e.target as Element | null;
      if (!target?.closest) return;
      // 타임라인 빈 시간 칸 등 data-deselect가 붙은 곳은 버튼이어도 해제
      if (!target.closest("[data-deselect]") && target.closest(KEEP_SELECTION)) return;
      // 텍스트를 드래그 선택한 경우는 제외
      if (window.getSelection()?.toString()) return;
      useCockpit.getState().selectTodo(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      const s = useCockpit.getState();
      if (s.shortcutsOpen) return;
      if (s.selectedTodoId) s.selectTodo(null);
      // 선택된 항목이 없으면 검색 결과 뷰를 닫고 이전 보기로
      else if (isFullView(s.view)) s.closeFullView();
    };
    document.addEventListener("click", onClick, { capture: true });
    // 버블 단계: 드롭다운이 Escape를 처리하며 stopPropagation하면 여기까지 오지 않음
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

function focusById(id: string) {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  el?.focus();
  el?.select?.();
}

/** 이전 사용자의 데이터를 화면·메모리에서 비움 */
function clearUserData(userId: string | null) {
  useCockpit.setState((s) => ({
    userId,
    todos: [],
    overdue: [],
    allTags: [],
    recentTags: [],
    loadedRange: null,
    selectedTodoId: null,
    selectedDate: todayISO(),
    weekStart: weekStartFor(s.weekMode, todayISO()),
  }));
  useAllDay.getState().reset();
  useCategories.getState().reset();
}

/**
 * 세션 리스너: 다른 탭 로그아웃·세션 만료 → 로그인 화면으로,
 * 다른 계정으로 전환 → 서버에서 새 사용자 정보로 다시 렌더링
 */
function useAuthListener(userId: string) {
  const router = useRouter();
  useEffect(() => {
    const {
      data: { subscription },
    } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        clearUserData(null);
        router.replace("/login");
        router.refresh();
      } else if (session?.user && session.user.id !== userId) {
        router.refresh();
      }
    });
    return () => subscription.unsubscribe();
  }, [router, userId]);
}

export function Cockpit({ user }: { user: CockpitUser }) {
  const mounted = useMounted();
  const storeUserId = useCockpit((s) => s.userId);

  // 로그인 사용자를 스토어에 등록하고, 사용자가 바뀌면 캐시를 비움.
  // 등록이 끝난 뒤에만 본 화면을 렌더링 → 모든 조회가 처음부터 user_id로 한정됨
  useEffect(() => {
    if (useCockpit.getState().userId === user.id) return;
    clearUserData(user.id);
    void useCockpit.getState().loadAllTags();
    void useCockpit.getState().loadOverdue();
  }, [user.id]);

  useAuthListener(user.id);

  if (!mounted || storeUserId !== user.id) return <CockpitSkeleton />;
  return <CockpitApp user={user} />;
}

function CockpitApp({ user }: { user: CockpitUser }) {
  const selectedDate = useCockpit((s) => s.selectedDate);
  const weekStart = useCockpit((s) => s.weekStart);
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  const shortcuts = useCockpit((s) => s.shortcuts);
  const shortcutsOpen = useCockpit((s) => s.shortcutsOpen);
  const view = useCockpit((s) => s.view);
  const loadRange = useCockpit((s) => s.loadRange);
  const error = useCockpit((s) => s.error);
  const clearError = useCockpit((s) => s.clearError);
  const loadCalendar = useCalendar((s) => s.loadEvents);
  const calendarOpen = useCalendar((s) => s.modalOpen);
  const loadLunchSkips = useLunch((s) => s.load);
  const loadAllDay = useAllDay((s) => s.load);
  const loadCategories = useCategories((s) => s.load);
  const categoryEditorOpen = useCategories((s) => s.editorOpen);
  const isMobile = useIsMobile();
  const isDesktop = useIsDesktop();
  const lite = useLite();
  const mobileTab = useAssistant((s) => s.mobileTab);
  // PC·태블릿: 우측 메모 패널 ↔ O.E. Buddy 교체 / 모바일: 하단 탭으로 전환
  const assistantOpen = useAssistant((s) => s.open) && !isMobile;
  const managerActive = isMobile && mobileTab === "manager";
  // 모바일 월간 탭: 본문 대신 달력 화면 (보기 상태 view는 건드리지 않음)
  const monthActive = isMobile && mobileTab === "month";
  const monthRange = view === "month" || monthActive;

  // 모바일(앱) 접속 시 기본 보기는 일간 — 좁은 화면에서 한 날짜에 집중 (접속 후 보기 전환은 자유)
  useEffect(() => {
    if (isMobileNow() && useCockpit.getState().view !== "day") useCockpit.getState().setView("day");
  }, []);

  // 보기에 맞는 범위만 불러오기 (일간/주간 = 해당 주, 월간·모바일 월간 탭 = 6주 그리드)
  const [rangeStart, rangeEnd] = useMemo(() => {
    if (monthRange) {
      const grid = monthGrid(selectedDate);
      return [grid[0], grid[grid.length - 1]];
    }
    // 일간·주간: 상단 7일 스트립(첫째 날 ~ +6일). 선택 날짜는 항상 스트립 안이지만 안전하게 함께 포함
    const end = addDays(weekStart, 6);
    return [selectedDate < weekStart ? selectedDate : weekStart, selectedDate > end ? selectedDate : end];
  }, [monthRange, selectedDate, weekStart]);

  // 할 일: 보이는 범위 + 기준 날짜 앞뒤 2개월을 캐시. 날짜·월·주를 옮겨 캐시 밖으로 나가면 빠진 구간만 추가 조회
  // (같은 주 안에서 달이 바뀌는 경우도 잡도록 기준 월도 의존성에 포함)
  const anchorMonth = selectedDate.slice(0, 7);
  useEffect(() => {
    void loadRange(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, anchorMonth, loadRange, user.id]);

  // 외부 캘린더: 같은 범위만 서버에서 펼쳐 받음 (동기화 시작 날짜 이전은 서버에서 제외)
  useEffect(() => {
    void loadCalendar(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, loadCalendar, user.id]);

  // 당일 점심시간 삭제 기록 (테이블이 없으면 점심시간은 기본대로 표시)
  useEffect(() => {
    void loadLunchSkips(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, loadLunchSkips, user.id]);

  // 종일 일정 (테이블이 없으면 배너는 비어 있고, 추가 시 안내)
  useEffect(() => {
    void loadAllDay(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, loadAllDay, user.id]);

  // 사용자별 1차 태그 이름 (테이블이 없으면 기본 이름)
  useEffect(() => {
    void loadCategories(user.id);
  }, [loadCategories, user.id]);

  const bindings = useMemo(() => {
    const s = useCockpit.getState;
    const actions: Record<ShortcutAction, () => void> = {
      newTodo: () => focusById(NEW_TODO_INPUT_ID),
      focusNote: () => {
        // 데스크톱에서는 상세 패널이 메모 자리를 쓰므로 먼저 닫고, 메모가 다시 보인 뒤 포커스
        if (isDesktop && s().selectedTodoId) s().selectTodo(null);
        requestAnimationFrame(() => window.dispatchEvent(new Event(FOCUS_NOTE_EVENT)));
      },
      focusSearch: () => focusById(SEARCH_INPUT_ID),
      prevDay: () => s().shiftDate(-1),
      nextDay: () => s().shiftDate(1),
      goToday: () => s().goToday(),
      viewDay: () => s().setView("day"),
      viewWeek: () => s().setView("week"),
      viewMonth: () => s().setView("month"),
      viewSummary: () => s().openSummary(),
      closeDetail: () => s().selectTodo(null),
      openShortcuts: () => s().setShortcutsOpen(true),
    };
    return Object.fromEntries(
      (Object.keys(actions) as ShortcutAction[]).map((a) => [shortcuts[a], actions[a]]),
    );
  }, [shortcuts, isDesktop]);

  // 단축키 설정 중에는 녹화 입력과 충돌하지 않도록 비활성화
  // O.E. Buddy: A = 열기/닫기, Esc = 닫기 (PC). 선택 해제 Esc보다 먼저 등록해 우선 처리
  useAssistantHotkey(!isMobile && !shortcutsOpen && !calendarOpen && !categoryEditorOpen);
  useHotkeys(bindings, !shortcutsOpen && !calendarOpen && !categoryEditorOpen);
  useDeselect();
  // 다른 기기(PC ↔ 모바일)의 변경을 실시간 반영 (사용자당 1회 구독, 언마운트 시 해제)
  useRealtimeSync(user.id);

  /** 월간 우측 열(데스크톱): 과업 리스트 ↔ 메모 높이 비율 */
  const { bindContainer: monthSplitContainer, ...monthSplit } = useVerticalSplit({ storageKey: "oe.split.month-side", minTop: 100, minBottom: 100, handleSize: lite ? 10 : 20 });
  /** 월간 우측(태블릿): 과업 리스트 ↔ 메모 너비 비율 */
  const { bindContainer: monthColsContainer, ...monthCols } = useHorizontalSplit({ storageKey: "oe.split.month-side-cols", minStart: 240, minEnd: 240, handleSize: 16 });
  const bindMonthContainer = useCallback(
    (el: HTMLElement | null) => {
      monthSplitContainer(el);
      monthColsContainer(el);
    },
    [monthSplitContainer, monthColsContainer],
  );
  /** 데스크톱 2열: 좌측(할 일·타임블록) ↔ 우측(메모·상세) 너비 비율 */
  const { bindContainer: mainSplitContainer, ...mainSplit } = useHorizontalSplit({
    storageKey: "oe.split.main-cols",
    defaultRatio: 0.7,
    minStart: 560,
    minEnd: 300,
    handleSize: lite ? 10 : 20,
  });
  const detailOpen = !!selectedTodoId && !isFullView(view);
  /** 데스크톱: 상세 패널이 메모 작성 영역 자리를 같은 크기로 대신 씀 */
  const sideDetail = isDesktop && detailOpen;

  /**
   * 우측 메모 패널 자리: PC에서 O.E. Buddy를 열면 같은 위치·크기로 대화창과 교체,
   * 과업을 선택하면 상세 패널로 교체 (메모·대화는 숨기기만 해 입력 중 내용 보존)
   */
  const memoSlot = (className?: string) => (
    <div data-tour="memo" className={cn("flex min-h-0 min-w-0", className, sideDetail && "hidden")}>
      <DailyNote userId={user.id} className={cn("w-full flex-1", assistantOpen && "hidden")} />
      {assistantOpen && <AssistantChat variant="panel" className="w-full flex-1" />}
    </div>
  );

  /** 데스크톱 상세 패널: 선택 해제(바깥 클릭·같은 항목 재클릭·Esc·닫기)하면 숨고 메모가 돌아옴 */
  const detailSlot = (className?: string) =>
    isDesktop && (
      <div
        className={cn("flex min-h-0 min-w-0 flex-col print:hidden", className, !sideDetail && "hidden")}
        aria-hidden={!sideDetail}
        inert={!sideDetail}
        data-keep-selection
      >
        <TaskDetailPanel variant="side" />
      </div>
    );

  return (
    // contents: 레이아웃에는 영향 없이 lite: 스타일의 기준점만 제공
    <div className="contents" data-lite={lite || undefined}>
    {/* 데스크톱(lg+): 한 화면 고정 2열 / 태블릿·모바일: 상하 1열로 쌓고 페이지 스크롤
        모바일: 하단 탭 바만큼, 태블릿: 우측 하단 O.E. Buddy 버튼만큼 하단 여백
        모바일 O.E. Buddy 탭에서는 숨기기만 함(상태·스크롤 유지) */}
    <div
      className={cn(
        "flex min-h-dvh flex-col gap-3 p-3 pb-[calc(72px+env(safe-area-inset-bottom))] sm:gap-4 sm:p-4 sm:pb-[calc(76px+env(safe-area-inset-bottom))] md:pb-24 lg:h-dvh lg:min-h-[720px] lg:gap-5 lg:p-5 print:block print:h-auto print:min-h-0 print:p-0",
        // 라이트모드: 바깥 여백·간격을 줄이고, 낮은 노트북 화면에서도 페이지 스크롤이 생기지 않게 최소 높이를 낮춤
        "lite:gap-2 lite:px-2 lite:pt-2 lite:lg:min-h-[560px] lite:lg:pb-2",
        (managerActive || monthActive) && "hidden",
      )}
    >
      <Header user={user} />

      {/* 데스크톱: 좌·우 열 사이 간격 자리를 핸들로 써서 너비 조절 (더블클릭 = 기본 7:3) */}
      <main
        ref={mainSplitContainer}
        style={mainSplit.style}
        className="flex min-w-0 flex-col gap-3 sm:gap-4 lg:grid lg:min-h-0 lg:flex-1 lg:gap-0 lg:[grid-template-columns:var(--split-cols)] lite:max-lg:gap-2 print:block"
      >
        <div className="flex min-w-0 flex-col gap-3 sm:gap-4 lg:min-h-0 lg:gap-5 lite:gap-2 print:block">
          {view === "week" && <WeekBar />}
          {view === "search" ? (
            <SearchView />
          ) : view === "summary" ? (
            <SummaryView />
          ) : view === "month" ? (
            <MonthView />
          ) : (
            <TodoBoard />
          )}
          {/* 태블릿: 할 일 목록 아래 상세 패널 (모바일은 편집 모달, 데스크톱은 우측 열 하단) */}
          {!isMobile && !isDesktop && (
            <div
              className={`grid print:hidden transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                detailOpen ? "grid-rows-[1fr] opacity-100" : "-mt-3 grid-rows-[0fr] opacity-0 sm:-mt-4 lite:-mt-2"
              }`}
              aria-hidden={!detailOpen}
              data-keep-selection
            >
              <div className="min-h-0 overflow-hidden">
                <TaskDetailPanel />
              </div>
            </div>
          )}
        </div>

        <SplitHandle {...mainSplit.handleProps} label="좌측 · 우측 열 너비 조절" className="hidden lg:flex" />

        {/* 우측 열: 메모(월간은 과업 리스트 + 메모) 위, 데스크톱에서는 그 아래에 상세 패널이 열림
            좌측 할 일 목록·타임블록은 가리지 않고, 메모와 상세가 각자 내부 스크롤 */}
        <div className="flex min-w-0 flex-col lg:min-h-0">
          {view === "month" ? (
            // 월간 보기: 우측 = 선택 날짜의 과업 리스트(상단) + Daily Memopad(하단)
            // 모바일: 상하 / 태블릿: 좌우 2열 / 데스크톱: 우측 열 안에서 상하
            // 태블릿: 좌우 경계선으로 너비 조절 / 데스크톱: 과업 리스트 ↔ 메모(상세) 경계선으로 높이 조절 (간격 자리를 핸들로 씀)
            <div
              ref={bindMonthContainer}
              style={{ ...monthSplit.style, ...monthCols.style }}
              className="grid h-[900px] min-w-0 grid-rows-2 gap-3 sm:gap-4 md:h-[480px] md:grid-rows-1 md:gap-0 md:[grid-template-columns:var(--split-cols)] lg:h-auto lg:min-h-0 lg:flex-1 lg:grid-cols-1 lg:[grid-template-rows:var(--split-rows)]"
            >
              <DayTaskPanel />
              <SplitHandle {...monthSplit.handleProps} label="과업 리스트 · 메모 높이 조절" className="hidden lg:flex" />
              <SplitHandle {...monthCols.handleProps} label="과업 리스트 · 메모 너비 조절" className="hidden md:flex lg:hidden" />
              {memoSlot()}
              {detailSlot()}
            </div>
          ) : (
            <>
              {memoSlot("h-[520px] lg:h-auto lg:flex-1")}
              {detailSlot("flex-1")}
            </>
          )}
        </div>
      </main>
    </div>

      {/* 편집 모달: 검색·요약 뷰, 모바일(타임블록 탭에서 본문을 탭했을 때) */}
      {(isFullView(view) || isMobile) && selectedTodoId && <TaskEditModal />}
      {shortcutsOpen && <ShortcutSettings />}
      {calendarOpen && <CalendarSyncModal />}
      {categoryEditorOpen && <CategoryEditor />}
      <RepeatScopeDialog />
      <AllDayEndDialog />
      {/* 종일 일정(연차·휴가·휴일) 추가·수정: 월간·주간·일간 어디서 열어도 이 모달 하나 */}
      <AllDayEditorHost />
      <TaskReminders userId={user.id} />
      <FloatingAssistant />
      <OnboardingTour userId={user.id} />
      {isMobile && (
        <>
          <MobileManagerScreen active={managerActive} />
          {monthActive && <MobileMonthScreen />}
          <MobileTabBar />
        </>
      )}

      {error && (
        <div
          role="alert"
          className="fixed bottom-[calc(72px+env(safe-area-inset-bottom))] left-1/2 z-50 print:hidden flex w-max max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-3 rounded-lg border border-white/40 bg-white/85 px-4 py-3 text-sm text-[#c4271d] shadow-xl backdrop-blur-xl md:bottom-6"
        >
          <CircleAlert className="size-4 shrink-0" />
          <span className="min-w-0 break-keep">{error}</span>
          <button onClick={clearError} className="shrink-0 rounded-md p-0.5 text-ink-2 hover:bg-black/5" aria-label="닫기">
            <X className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
}

export function CockpitSkeleton() {
  return (
    <div className="flex min-h-dvh flex-col gap-3 p-3 sm:gap-4 sm:p-4 lg:h-dvh lg:min-h-[720px] lg:gap-5 lg:p-5">
      <GlassPanel className="h-16 animate-pulse rounded-lg" />
      <div className="flex flex-col gap-3 sm:gap-4 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] lg:gap-5">
        <div className="flex flex-col gap-3 sm:gap-4 lg:gap-5">
          <GlassPanel className="h-[120px] animate-pulse md:h-[170px]" />
          <GlassPanel className="h-[560px] animate-pulse lg:h-auto lg:flex-1" />
        </div>
        <GlassPanel className="h-[400px] animate-pulse lg:h-auto" />
      </div>
    </div>
  );
}
