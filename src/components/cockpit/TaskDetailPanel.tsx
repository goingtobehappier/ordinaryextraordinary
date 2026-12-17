"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, CalendarOff, CalendarRange, Check, ChevronDown, Clock, Loader2, Pencil, Plus, Repeat as RepeatIcon, RotateCw, SkipForward, Trash2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { loadTodoDetail, saveTodoDetail, toSubtasks, type Detail } from "@/lib/todoDetails";
import { DETAIL_REMOTE_EVENT, type RemoteDetail } from "@/hooks/useRealtimeSync";
import { DEFAULT_TAG, isTodoDeleted, useCockpit } from "@/store/cockpit";
import { useDebouncedCallback } from "@/hooks/useDebouncedCallback";
import {
  addDays,
  daysBetween,
  formatLong,
  isCarryOver,
  isDoneOn,
  occurrenceDate,
  occursOn,
  rangeLength,
  shortTime,
  timedOn,
  isMultiDay,
  shortMonthDay,
  OFF_DAY_TAG,
  isOffDayMarker,
} from "@/lib/date";
import { REPEAT_LABEL, REPEATS, type Repeat, type Subtask, type Todo } from "@/lib/types";
import { useCategoryLabels, useCategoryStyle } from "@/store/categories";
import { cn } from "@/lib/cn";
import { formatCombo } from "@/hooks/useHotkeys";
import { GlassButton, GlassInput, GlassPanel, Kbd } from "@/components/ui/Glass";
import { SplitHandle } from "@/components/ui/SplitHandle";
import { useVerticalSplit } from "@/hooks/useVerticalSplit";
import { useHorizontalSplit } from "@/hooks/useSplit";
import { parseTags } from "./TodoBoard";
import { DETAIL_RELOAD_EVENT } from "@/store/assistant";

export function TaskDetailPanel({ variant = "panel" }: { variant?: "panel" | "side" }) {
  const selectedTodoId = useCockpit((s) => s.selectedTodoId);
  // 닫히는 애니메이션 동안 마지막 내용을 유지
  const [shownId, setShownId] = useState(selectedTodoId);
  if (selectedTodoId && selectedTodoId !== shownId) setShownId(selectedTodoId);

  // 오늘 목록의 지난 미완료 항목은 캐시(todos) 밖일 수 있어 이동 필요 목록도 함께 찾음
  const todo = useCockpit(
    (s) => s.todos.find((t) => t.id === shownId) ?? s.overdue.find((t) => t.id === shownId),
  );
  if (!todo) return <div className={variant === "side" ? SIDE_HEIGHT : "h-[300px]"} />;
  return <DetailBody key={todo.id} todo={todo} variant={variant} />;
}

/** 데스크톱 우측 열: 메모 작성 영역 자리를 그대로 채움 */
const SIDE_HEIGHT = "min-h-0 flex-1";

type SaveState = "idle" | "saving" | "saved" | "error";

/** 상세 편집 본문. panel = 태블릿 하단 슬라이드 패널, side = 데스크톱 우측 열 하단, modal = 검색·요약 뷰·모바일 수정 모달 */
export function DetailBody({ todo, variant = "panel" }: { todo: Todo; variant?: "panel" | "side" | "modal" }) {
  const side = variant === "side";
  /** 세부 메모 ↔ 하위 작업 분할: 데스크톱 우측 열과 모바일·좁은 모달을 따로 저장 */
  const { bindContainer: splitContainer, ...split } = useVerticalSplit({
    storageKey: side ? "oe.split.detail-side" : "oe.split.detail-stack",
    defaultRatio: 1.2 / 2.2,
    minTop: 120,
    minBottom: 100,
  });
  /** 태블릿 패널·모달(md+): 세부 메모 ↔ 하위 작업 좌우 너비 */
  const { bindContainer: colsContainer, ...cols } = useHorizontalSplit({
    storageKey: "oe.split.detail-cols",
    defaultRatio: 1.2 / 2.2,
    minStart: 260,
    minEnd: 220,
  });
  const bindSplitContainer = useCallback(
    (el: HTMLElement | null) => {
      splitContainer(el);
      colsContainer(el);
    },
    [splitContainer, colsContainer],
  );
  const styleOf = useCategoryStyle();
  const CATEGORIES = useCategoryLabels();
  const bumpRev = useCockpit((s) => s.bumpRev);
  const userId = useCockpit((s) => s.userId);
  const selectedDate = useCockpit((s) => s.selectedDate);
  const selectTodo = useCockpit((s) => s.selectTodo);
  const updateTodo = useCockpit((s) => s.updateTodo);
  const moveTodoToDate = useCockpit((s) => s.moveTodoToDate);
  const scheduleTodo = useCockpit((s) => s.scheduleTodo);
  const setTodoRange = useCockpit((s) => s.setTodoRange);
  const deleteTodo = useCockpit((s) => s.deleteTodo);
  const toggleDone = useCockpit((s) => s.toggleDone);
  const skipOccurrence = useCockpit((s) => s.skipOccurrence);
  const closeCombo = useCockpit((s) => s.shortcuts.closeDetail);

  const setError = useCockpit((s) => s.setError);

  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [reloadKey, setReloadKey] = useState(0);
  const [memo, setMemo] = useState("");
  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const [newSub, setNewSub] = useState("");
  const [save, setSave] = useState<SaveState>("idle");
  const [title, setTitle] = useState(todo.title);
  const [tagsRaw, setTagsRaw] = useState(todo.tags.join(", "));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const loaded = loadState === "ready";

  // 제목·태그가 바깥(다른 기기 Realtime 등)에서 바뀌면 입력값도 맞춤
  const [syncedTitle, setSyncedTitle] = useState(todo.title);
  const tagsKey = todo.tags.join(", ");
  const [syncedTags, setSyncedTags] = useState(tagsKey);
  if (todo.title !== syncedTitle) {
    setSyncedTitle(todo.title);
    setTitle(todo.title);
  }
  if (tagsKey !== syncedTags) {
    setSyncedTags(tagsKey);
    setTagsRaw(tagsKey);
  }

  /** 서버에 저장이 확인된 마지막 상태 (실패 시 하위 작업 롤백 기준) */
  const confirmed = useRef<Detail>({ memo: "", subtasks: [] });
  /** 저장 직렬화: 진행 중인 요청이 있으면 최신 값만 대기열에 두고 끝난 뒤 이어서 저장 */
  const inflight = useRef(false);
  const queued = useRef<Detail | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadTodoDetail(createClient(), todo.id).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        // 불러오지 못한 상태로 편집하면 기존 하위 작업을 빈 목록으로 덮어쓰므로 편집을 막음
        setLoadState("error");
        setError(`상세를 불러오지 못했습니다: ${res.message}`);
        return;
      }
      confirmed.current = res.data;
      setMemo(res.data.memo);
      setSubtasks(res.data.subtasks);
      setLoadState("ready");
    });
    return () => {
      cancelled = true;
    };
  }, [todo.id, reloadKey, setError]);

  async function persist(next: Detail) {
    // 이미 삭제한 과업: 늦게 도착한 저장(입력 대기분·언마운트 flush)은 조용히 버림
    if (isTodoDeleted(todo.id)) return;
    if (inflight.current) {
      queued.current = next;
      return;
    }
    inflight.current = true;
    setSave("saving");
    let current: Detail | null = next;
    while (current) {
      queued.current = null;
      const res = await saveTodoDetail(createClient(), todo.id, current, userId);
      // 저장 도중 과업이 삭제됨(FK 23503 포함): 오류가 아니라 정상 삭제이므로 알리지 않음
      if (!res.ok && (isTodoDeleted(todo.id) || res.error.code === "23503")) {
        queued.current = null;
        inflight.current = false;
        return;
      }
      if (!res.ok) {
        // 하위 작업은 서버 기준으로 롤백, 메모는 입력 중인 내용을 지키고 재시도 버튼 제공
        queued.current = null;
        setSubtasks(confirmed.current.subtasks);
        setSave("error");
        setError(`하위 작업·메모 저장 실패: ${res.message}`);
        inflight.current = false;
        return;
      }
      confirmed.current = current;
      // 같은 과업을 띄운 다른 상세 화면(요약·검색 모달 ↔ 우측 패널)도 맞춤 → 낡은 목록으로 덮어쓰지 않게.
      // 이 화면은 아직 저장 중(inflight)이라 자기 이벤트는 건너뜀
      window.dispatchEvent(
        new CustomEvent<RemoteDetail>(DETAIL_REMOTE_EVENT, {
          detail: { todoId: todo.id, row: { memo: current.memo, subtasks: current.subtasks } },
        }),
      );
      current = queued.current;
    }
    inflight.current = false;
    setSave("saved");
    bumpRev();
  }

  const memoSaver = useDebouncedCallback((m: string, subs: Subtask[]) => void persist({ memo: m, subtasks: subs }), 600);
  const memoPending = memoSaver.isPending;

  // Realtime: 다른 기기에서 바뀐 메모·하위 작업 반영 (이 기기에서 저장 중·입력 대기 중이면 건너뜀)
  useEffect(() => {
    if (!loaded) return;
    const onRemote = (e: Event) => {
      const { todoId, row } = (e as CustomEvent<RemoteDetail>).detail;
      if (todoId !== todo.id || inflight.current || memoPending()) return;
      const remoteSubs = row.subtasks ?? row.sub_tasks;
      const next: Detail = {
        memo: typeof row.memo === "string" ? row.memo : confirmed.current.memo,
        // 값이 빠진 이벤트(null)를 빈 목록으로 오해하지 않도록
        subtasks: remoteSubs == null ? confirmed.current.subtasks : toSubtasks(remoteSubs),
      };
      confirmed.current = next;
      setMemo(next.memo);
      setSubtasks(next.subtasks);
    };
    window.addEventListener(DETAIL_REMOTE_EVENT, onRemote);
    return () => window.removeEventListener(DETAIL_REMOTE_EVENT, onRemote);
  }, [loaded, todo.id, memoPending]);

  // O.E. Buddy가 데이터를 바꿈 → 세부 메모·하위 작업을 조용히 다시 불러옴
  // 이 기기에서 저장 중·입력 대기 중이면 사용자의 입력을 덮어쓰지 않도록 건너뜀
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    const onReload = () => {
      if (inflight.current || memoPending()) return;
      void loadTodoDetail(createClient(), todo.id).then((res) => {
        if (cancelled || !res.ok || inflight.current || memoPending()) return;
        confirmed.current = res.data;
        setMemo(res.data.memo);
        setSubtasks(res.data.subtasks);
      });
    };
    window.addEventListener(DETAIL_RELOAD_EVENT, onReload);
    return () => {
      cancelled = true;
      window.removeEventListener(DETAIL_RELOAD_EVENT, onReload);
    };
  }, [loaded, todo.id, memoPending]);

  // 낙관적 업데이트: 화면에 먼저 반영하고 즉시 저장 (실패 시 persist에서 롤백)
  function updateSubtasks(next: Subtask[]) {
    if (!loaded) return;
    setSubtasks(next);
    memoSaver.call(memo, next);
    memoSaver.flush();
  }

  function retrySave() {
    setError(null);
    memoSaver.call(memo, subtasks);
    memoSaver.flush();
  }

  function addSubtask() {
    const text = newSub.trim();
    if (!text) return;
    updateSubtasks([...subtasks, { id: crypto.randomUUID(), text, done: false }]);
    setNewSub("");
  }

  function commitTitle() {
    const t = title.trim();
    if (!t) setTitle(todo.title);
    else if (t !== todo.title) void updateTodo(todo.id, { title: t });
  }

  /** '휴일' 지정 토글: 2차 태그에 '휴일'을 넣고 빼는 것과 같음 (종일 일정일 때만 효과) */
  function toggleOffDay() {
    const tags = todo.tags.includes(OFF_DAY_TAG)
      ? todo.tags.filter((t) => t !== OFF_DAY_TAG)
      : [...todo.tags.filter((t) => t !== DEFAULT_TAG), OFF_DAY_TAG];
    setTagsRaw(tags.join(", "));
    void updateTodo(todo.id, { tags });
  }

  function commitTags() {
    const tags = parseTags(tagsRaw);
    setTagsRaw(tags.join(", "));
    if (tags.join() !== todo.tags.join()) void updateTodo(todo.id, { tags });
  }

  // 기간 업무: 선택한 날짜(기간 안이면)의 시간을 보여 주고, 고치면 그 날짜만 따로 저장
  const timeDate = occursOn(todo, selectedDate) ? selectedDate : todo.date;
  const timed = timedOn(todo, timeDate);
  const perDateTime = isMultiDay(todo);

  /** 시간 변경 저장. 잘못된 범위면 false (입력칸을 원래 값으로 되돌림) */
  function commitTime(field: "start_time" | "end_time", raw: string): boolean {
    const v = raw || null;
    if (shortTime(v) === shortTime(timed[field])) return true;
    const other = field === "start_time" ? timed.end_time : timed.start_time;
    const [s, e] = field === "start_time" ? [v, other] : [other, v];
    // 잘못된 범위는 저장하지 않음 (DB 제약 위반 방지)
    if (s && e && shortTime(e) <= shortTime(s)) return false;
    // 오늘 목록에 함께 보이던 지난 미완료 항목에 시간을 지정하면 오늘 날짜로 이동
    if (v && isCarryOver(todo, selectedDate)) void moveTodoToDate(todo, selectedDate, { [field]: v });
    // 반복 일정은 범위 선택(이번 일정만 / 모든 반복 일정). 입력칸은 선택 결과가 반영될 때까지 원래 값으로
    else void scheduleTodo(todo, timeDate, { [field]: v });
    return todo.repeat === "none";
  }

  /** 시작일 변경: 기간 업무는 길이를 유지한 채 이동 */
  function commitStartDate(v: string) {
    if (!v || v === todo.date) return;
    const end = todo.end_date ? addDays(todo.end_date, daysBetween(todo.date, v)) : null;
    void setTodoRange(todo, v, end);
  }

  function commitEndDate(v: string) {
    void setTodoRange(todo, todo.date, v || null);
  }

  // 하루짜리 단일 일정은 원래 날짜, 기간 업무·반복 일정은 보는 날짜 기준으로 완료 표시·기록
  const doneDate = occurrenceDate(todo, selectedDate);
  const done = isDoneOn(todo, doneDate);
  const subDone = subtasks.filter((s) => s.done).length;
  // 이번 회차 건너뛰기: 선택한 날짜가 실제 반복 회차일 때만
  const skipDate = todo.repeat !== "none" && occursOn(todo, selectedDate) ? selectedDate : null;

  async function runSkip() {
    if (!skipDate || skipping) return;
    setSkipping(true);
    const ok = await skipOccurrence(todo, skipDate);
    // 성공하면 패널이 닫힘. 실패 시에만 확인 상태를 풀어 다시 시도할 수 있게 함
    if (!ok) {
      setSkipping(false);
      setConfirmSkip(false);
    }
  }

  return (
    <GlassPanel
      className={cn(
        "flex flex-col overflow-hidden",
        // 모바일: 메모·하위 작업을 상하로 쌓으므로 더 높게
        variant === "modal"
          ? "h-[min(640px,88dvh)] w-[min(960px,calc(100vw-24px))] bg-white/90 shadow-2xl md:h-[min(520px,80vh)]"
          : side
            ? SIDE_HEIGHT
            : "h-[560px] md:h-[300px]",
      )}
    >
      {/* 상단 바 */}
      <div className="flex min-w-0 items-center gap-2 border-b border-black/5 px-4 py-3 sm:gap-3 sm:px-6 lite:px-3 lite:py-1.5">
        <button
          onClick={() => void toggleDone(todo, doneDate)}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors",
            done ? "border-apple-mint bg-apple-mint" : "border-black/20 hover:border-apple-mint",
          )}
          aria-label={done ? "완료 취소" : "완료"}
        >
          <Check className={cn("size-4 text-white", !done && "opacity-0")} strokeWidth={3} />
        </button>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className={cn(
            "min-w-0 flex-1 rounded-md bg-transparent px-1 text-[17px] font-semibold outline-none focus:bg-white/70",
            done && "text-ink-2 line-through",
          )}
          maxLength={300}
          aria-label="제목"
        />
        {loadState === "error" ? (
          <SaveIndicator
            state="error"
            label="불러오기 실패"
            onRetry={() => {
              setError(null);
              setLoadState("loading");
              setReloadKey((k) => k + 1);
            }}
          />
        ) : (
          <SaveIndicator state={save} onRetry={retrySave} />
        )}
        {confirmDelete ? (
          <div className="flex shrink-0 items-center gap-1">
            <span className="hidden whitespace-nowrap text-xs text-ink-2 sm:inline">
              {todo.repeat !== "none" ? "반복 일정 전체를 삭제할까요?" : "삭제할까요?"}
            </span>
            <GlassButton variant="danger" onClick={() => void deleteTodo(todo.id)}>
              삭제
            </GlassButton>
            <GlassButton onClick={() => setConfirmDelete(false)}>취소</GlassButton>
          </div>
        ) : (
          <GlassButton variant="danger" className="px-2" onClick={() => setConfirmDelete(true)} aria-label="삭제">
            <Trash2 className="size-4" />
          </GlassButton>
        )}
        <GlassButton onClick={() => selectTodo(null)} className="shrink-0 gap-1 px-2" title="닫기" aria-label="닫기">
          <ChevronDown className="size-4 shrink-0" />
          <span className={cn("hidden gap-1", side ? "2xl:flex" : "sm:flex")}>
            {formatCombo(closeCombo).map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        </GlassButton>
      </div>

      {/* 모바일·데스크톱 우측 열(좁은 폭): 메모(상) · 하위 작업(하) / 태블릿·모달: 좌우 */}
      {/* 상하로 쌓일 때는 경계선을 끌어 세부 메모 ↔ 하위 작업 높이를 조절 (더블클릭 = 기본 비율) */}
      <div
        ref={bindSplitContainer}
        style={{ ...split.style, ...cols.style }}
        className={cn(
          "grid min-h-0 flex-1",
          side
            ? "[grid-template-rows:var(--split-rows)]"
            : "max-md:[grid-template-rows:var(--split-rows)] md:[grid-template-columns:var(--split-cols)] md:grid-rows-1",
        )}
      >
        {/* 메모 + 속성 */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-4 py-4 scroll-thin",
            side ? "py-3" : "sm:px-6",
            "lite:gap-2 lite:px-3 lite:py-2",
          )}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
            <select
              value={todo.category}
              onChange={(e) => void updateTodo(todo.id, { category: e.target.value })}
              className={cn("rounded-md px-1.5 py-1 text-xs font-semibold outline-none", styleOf(todo.category).badge)}
              aria-label="1차 태그"
            >
              {/* 이름이 바뀌기 전 값이 남아 있어도 선택값이 사라지지 않도록 */}
              {!CATEGORIES.includes(todo.category) && <option value={todo.category}>{todo.category}</option>}
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            {todo.repeat === "none" ? (
              // 단일 업무: 시작일 ~ 종료일(선택). 종료일을 비우면 하루짜리
              <label
                className="flex items-center gap-1 rounded-md bg-black/5 px-2 py-0.5"
                title={todo.end_date ? `기간 업무 · ${rangeLength(todo)}일` : "종료일을 지정하면 기간 업무가 됩니다"}
              >
                <CalendarDays className="size-3 shrink-0" />
                <DateField value={todo.date} onCommit={commitStartDate} required aria-label="시작일" />
                ~
                <DateField
                  value={todo.end_date ?? ""}
                  min={addDays(todo.date, 1)}
                  onCommit={commitEndDate}
                  aria-label="종료일 (선택, 기간 업무)"
                />
                {todo.end_date && (
                  <button
                    type="button"
                    onClick={() => commitEndDate("")}
                    className="rounded px-0.5 hover:bg-black/10"
                    aria-label="종료일 지우기 (하루짜리로)"
                    title="종료일 지우기"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </label>
            ) : (
              <span className="whitespace-nowrap rounded-md bg-black/5 px-2 py-1">{formatLong(todo.date)} 시작</span>
            )}
            {/* 종일 일정: 켜면 시간을 비우고 시간 없이 저장, 끄면 시간을 다시 지정할 수 있음 */}
            <button
              type="button"
              aria-pressed={todo.is_all_day}
              onClick={() => void updateTodo(todo.id, { is_all_day: !todo.is_all_day })}
              title={todo.is_all_day ? "종일 해제 (시간 지정 가능)" : "종일 일정으로 지정 (시간 없이 저장)"}
              className={cn(
                "flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium outline-none transition-colors",
                "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                todo.is_all_day ? "bg-apple-blue text-white" : "bg-black/5 text-ink hover:bg-black/10",
              )}
            >
              <CalendarRange className="size-3" aria-hidden />
              종일
            </button>
            {/* 휴일: 종일 일정인 날짜(기간·반복 회차 포함)에는 '업무' 일정이 생성·표시·알림되지 않음 */}
            {todo.is_all_day && (
              <button
                type="button"
                aria-pressed={isOffDayMarker(todo)}
                onClick={toggleOffDay}
                title={
                  isOffDayMarker(todo)
                    ? "휴일 해제 ('업무' 일정이 다시 이 날짜에 표시됨)"
                    : "휴일로 지정: 이 날짜에는 '업무' 일정이 생성·표시·알림되지 않습니다"
                }
                className={cn(
                  "flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium outline-none transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-apple-blue/50",
                  isOffDayMarker(todo) ? "bg-[#c4271d] text-white" : "bg-black/5 text-ink hover:bg-black/10",
                )}
              >
                <CalendarOff className="size-3" aria-hidden />
                휴일
              </button>
            )}
            {!todo.is_all_day && (
              <label
                className="flex items-center gap-1 rounded-md bg-black/5 px-2 py-0.5"
                title={perDateTime ? `${formatLong(timeDate)}의 시간만 바뀝니다 (기간 업무는 날짜마다 시간을 따로 정할 수 있음)` : undefined}
              >
                <Clock className="size-3" />
                {perDateTime && <span className="whitespace-nowrap tabular-nums text-ink-2">{shortMonthDay(timeDate)}</span>}
                <TimeField
                  value={shortTime(timed.start_time)}
                  live={todo.repeat === "none"}
                  onCommit={(v) => commitTime("start_time", v)}
                  aria-label="시작 시간"
                />
                –
                <TimeField
                  value={shortTime(timed.end_time)}
                  live={todo.repeat === "none"}
                  onCommit={(v) => commitTime("end_time", v)}
                  aria-label="종료 시간"
                />
              </label>
            )}
            <label className="flex items-center gap-1 rounded-md bg-black/5 px-2 py-0.5">
              <RepeatIcon className="size-3" />
              <select
                value={todo.repeat}
                onChange={(e) => void updateTodo(todo.id, { repeat: e.target.value as Repeat })}
                className="bg-transparent outline-none"
                aria-label="반복"
              >
                {REPEATS.map((r) => (
                  <option key={r} value={r}>
                    {REPEAT_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
            {skipDate &&
              (confirmSkip ? (
                <span className="flex items-center gap-1 rounded-md bg-black/5 py-0.5 pl-2 pr-0.5" role="group" aria-label="이번 회차 건너뛰기 확인">
                  <span className="whitespace-nowrap text-ink">{formatLong(skipDate)} 회차만 건너뛸까요?</span>
                  <GlassButton
                    variant="primary"
                    className="h-6 px-2 text-xs"
                    onClick={() => void runSkip()}
                    disabled={skipping}
                    autoFocus
                  >
                    {skipping ? <Loader2 className="size-3 animate-spin" /> : "건너뛰기"}
                  </GlassButton>
                  <GlassButton className="h-6 px-2 text-xs" onClick={() => setConfirmSkip(false)} disabled={skipping}>
                    취소
                  </GlassButton>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSkip(true)}
                  className="flex items-center gap-1 whitespace-nowrap rounded-md bg-black/5 px-2 py-1 font-medium text-ink transition-colors hover:bg-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-apple-blue/50"
                  title={`${formatLong(skipDate)} 회차만 제외합니다. 반복 규칙과 다른 날짜의 일정은 그대로 남습니다.`}
                >
                  <SkipForward className="size-3" />
                  이번 회차 건너뛰기
                </button>
              ))}
            <GlassInput
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              onBlur={commitTags}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              placeholder="#2차 태그"
              className="h-7 w-full min-w-0 rounded-md text-xs sm:w-44"
              aria-label="2차 태그"
            />
          </div>

          <textarea
            value={memo}
            onChange={(e) => {
              setMemo(e.target.value);
              memoSaver.call(e.target.value, subtasks);
            }}
            onBlur={memoSaver.flush}
            disabled={!loaded}
            placeholder={
              loaded ? "세부 메모를 작성하세요…" : loadState === "error" ? "불러오지 못했습니다. 상단의 다시 시도를 눌러 주세요." : "불러오는 중…"
            }
            className="min-h-20 flex-1 resize-none rounded-md border border-black/5 bg-white/50 p-3 text-sm leading-relaxed outline-none transition-[background-color,box-shadow] focus:bg-white/80 focus:ring-2 focus:ring-apple-blue/30 scroll-thin"
          />
        </div>

        <SplitHandle
          {...split.handleProps}
          line
          label="세부 메모 · 하위 작업 높이 조절"
          className={side ? undefined : "md:hidden"}
        />
        {!side && (
          <SplitHandle
            {...cols.handleProps}
            line
            label="세부 메모 · 하위 작업 너비 조절"
            className="hidden md:flex"
          />
        )}

        {/* 하위 작업 */}
        <div className="flex min-h-0 min-w-0 flex-col px-4 py-4 sm:px-5 lite:px-3 lite:py-2">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-semibold">하위 작업</span>
            <span className="text-xs tabular-nums text-ink-2">
              {subDone}/{subtasks.length}
            </span>
          </div>
          <div className="mb-2 h-1 overflow-hidden rounded-full bg-black/5">
            <div
              className="h-full rounded-full bg-apple-mint transition-[width] duration-300"
              style={{ width: subtasks.length ? `${(subDone / subtasks.length) * 100}%` : 0 }}
            />
          </div>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto scroll-thin">
            {subtasks.map((s) => (
              <SubtaskRow
                key={s.id}
                subtask={s}
                onToggle={() => updateSubtasks(subtasks.map((x) => (x.id === s.id ? { ...x, done: !x.done } : x)))}
                onRename={(text) => updateSubtasks(subtasks.map((x) => (x.id === s.id ? { ...x, text } : x)))}
                onDelete={() => updateSubtasks(subtasks.filter((x) => x.id !== s.id))}
              />
            ))}
          </ul>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addSubtask();
            }}
            className="mt-2 flex gap-1.5"
          >
            <GlassInput
              value={newSub}
              onChange={(e) => setNewSub(e.target.value)}
              placeholder="하위 작업 추가"
              className="h-8 flex-1"
              disabled={!loaded}
            />
            <GlassButton type="submit" variant="mint" className="h-8 px-2" disabled={!newSub.trim()} aria-label="추가">
              <Plus className="size-4" />
            </GlassButton>
          </form>
        </div>
      </div>
    </GlassPanel>
  );
}

const SUBTASK_ACTION =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-ink-2 outline-none transition-colors focus-visible:ring-2 pointer-coarse:size-9";

/**
 * 하위 작업 한 줄: 완료 체크 · 제목(클릭하면 인라인 수정) · 수정 · 삭제.
 * 수정 중 Enter·포커스 이동 = 저장, Esc = 취소. 빈 값은 저장하지 않음
 */
function SubtaskRow({
  subtask,
  onToggle,
  onRename,
  onDelete,
}: {
  subtask: Subtask;
  onToggle: () => void;
  onRename: (text: string) => void;
  onDelete: () => void;
}) {
  /** null = 보기 상태, 문자열 = 수정 중인 값 */
  const [draft, setDraft] = useState<string | null>(null);
  const textRef = useRef<HTMLButtonElement>(null);
  /** Enter·Esc로 끝낸 뒤 제목으로 포커스를 돌려줌 (이때 따라오는 blur는 무시) */
  const refocus = useRef(false);
  const editing = draft !== null;

  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    textRef.current?.focus();
  }, [editing]);

  function commit() {
    const text = draft?.trim();
    if (text && text !== subtask.text) onRename(text);
    setDraft(null);
  }

  return (
    <li className="flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-black/[0.03]">
      <button
        type="button"
        onClick={onToggle}
        className={cn(
          "mr-1 flex size-[18px] shrink-0 items-center justify-center rounded-md border-[1.5px] transition-colors",
          subtask.done ? "border-apple-blue bg-apple-blue" : "border-black/20 hover:border-apple-blue",
        )}
        aria-label={`${subtask.text} ${subtask.done ? "완료 취소" : "완료"}`}
      >
        <Check className={cn("size-3 text-white", !subtask.done && "opacity-0")} strokeWidth={3} />
      </button>
      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (!refocus.current) commit();
          }}
          onKeyDown={(e) => {
            // 한글 조합 중의 Enter·Esc는 글자 확정용이므로 무시
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (!draft.trim()) return; // 빈 값: 저장하지 않고 계속 수정
              refocus.current = true;
              commit();
            } else if (e.key === "Escape") {
              // 상세 패널까지 닫히지 않도록 전파를 막음
              e.preventDefault();
              e.stopPropagation();
              refocus.current = true;
              setDraft(null);
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md bg-white/90 px-1.5 text-sm outline-none ring-2 ring-apple-blue/40 aria-invalid:ring-[#c4271d]/50"
          aria-label="하위 작업 제목 수정"
          aria-invalid={!draft.trim()}
        />
      ) : (
        <button
          ref={textRef}
          type="button"
          onClick={() => setDraft(subtask.text)}
          className={cn(
            "h-7 min-w-0 flex-1 cursor-text truncate rounded-md px-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-apple-blue/40 pointer-coarse:h-9",
            subtask.done && "text-ink-2 line-through",
          )}
          title={subtask.text}
        >
          {subtask.text}
        </button>
      )}
      {!editing && (
        <button
          type="button"
          onClick={() => setDraft(subtask.text)}
          className={cn(SUBTASK_ACTION, "hover:bg-black/5 hover:text-ink focus-visible:ring-apple-blue/50")}
          aria-label={`${subtask.text} 수정`}
          title="수정"
        >
          <Pencil className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={onDelete}
        className={cn(SUBTASK_ACTION, "hover:bg-[#c4271d]/10 hover:text-[#c4271d] focus-visible:ring-[#c4271d]/40")}
        aria-label={`${subtask.text} 삭제`}
        title="삭제"
      >
        <Trash2 className="size-3.5" />
      </button>
    </li>
  );
}

/**
 * 시간 입력칸: 값을 바꾸면 잠시 뒤 바로 저장(live, 단일 업무) · 포커스를 잃거나 Enter면 즉시 저장.
 * 편집 중에는 바깥 값으로 덮어쓰지 않아 저장 후에도 커서가 유지됨. 저장이 거부되면 원래 값으로
 */
function TimeField({
  value,
  live,
  onCommit,
  ...rest
}: {
  value: string;
  live: boolean;
  onCommit: (v: string) => boolean;
  "aria-label": string;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [focused, setFocused] = useState(false);
  if (value !== synced && !focused) {
    setSynced(value);
    setDraft(value);
  }
  const commit = (v: string) => {
    if (!onCommit(v)) setDraft(value);
  };
  // 입력 중 자동 저장이 거부돼도(예: 시만 바꿔 잠시 종료보다 늦어짐) 입력값은 그대로 둠.
  // 여기서 되돌리면 이어서 친 '분'이 이전 '시'에 붙어 엉뚱한 시각이 저장됨. 되돌리기는 포커스를 잃을 때만
  const saver = useDebouncedCallback((v: string) => void onCommit(v), 700);
  return (
    <input
      type="time"
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        setDraft(e.target.value);
        // 입력이 끝난 값(HH:MM)일 때만 실시간 저장
        if (live && /^\d{2}:\d{2}$/.test(e.target.value)) saver.call(e.target.value);
      }}
      onBlur={(e) => {
        setFocused(false);
        saver.cancel();
        commit(e.currentTarget.value);
        setSynced(value);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="bg-transparent tabular-nums outline-none"
      {...rest}
    />
  );
}

/** 날짜 입력칸: 달력에서 고르면 바로 저장, 직접 입력은 포커스를 잃거나 Enter면 저장 */
function DateField({
  value,
  min,
  required = false,
  onCommit,
  ...rest
}: {
  value: string;
  min?: string;
  required?: boolean;
  onCommit: (v: string) => void;
  "aria-label": string;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setDraft(value);
  }
  const commit = (v: string) => {
    if (v === value) return;
    if ((required && !v) || (v && min && v < min)) {
      setDraft(value);
      return;
    }
    onCommit(v);
  };
  return (
    <input
      type="date"
      value={draft}
      min={min}
      required={required}
      onChange={(e) => {
        setDraft(e.target.value);
        // 달력 선택(완성된 날짜)은 바로 반영. 연도를 한 자리씩 입력하는 중간값(0002-…)은 무시
        if (/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(e.target.value)) commit(e.target.value);
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="w-[112px] bg-transparent tabular-nums outline-none"
      {...rest}
    />
  );
}

function SaveIndicator({ state, label, onRetry }: { state: SaveState; label?: string; onRetry?: () => void }) {
  if (state === "idle") return null;
  if (state === "error") {
    return (
      <button
        onClick={onRetry}
        className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs text-[#c4271d] hover:bg-[#c4271d]/10"
        title="다시 시도 (자세한 원인은 개발자 도구 콘솔 참고)"
      >
        <RotateCw className="size-3" />
        {label ?? "저장 실패"} · 다시 시도
      </button>
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-ink-2">
      {state === "saving" && <Loader2 className="size-3 animate-spin" />}
      {state === "saving" ? "저장 중" : "저장됨"}
    </span>
  );
}
