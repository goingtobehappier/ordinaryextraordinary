"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, CalendarOff, Loader2, Plus, Trash2, X } from "lucide-react";
import {
  ALL_DAY_COLORS,
  ALL_DAY_EMOJIS,
  ALL_DAY_PRESETS,
  coversDate,
  useAllDay,
  type AllDayEvent,
  type AllDayInput,
} from "@/store/allDay";
import { cn } from "@/lib/cn";
import { GlassButton, GlassInput } from "@/components/ui/Glass";
import { useCalendar } from "@/store/calendar";
import { useSourceColors } from "./ExternalEvents";

/** "2026-11-10" → "11/10" */
const md = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

/** 칩 배경·테두리용 반투명 색 (#rrggbb + alpha) */
const tint = (hex: string, alpha: string) => `${hex}${alpha}`;

/** 해당 날짜에 걸치는 종일 일정 (등록순) */
export function useAllDayOn(date: string) {
  const events = useAllDay((s) => s.events);
  return events.filter((e) => coversDate(e, date));
}

/** 종일 표시 항목: 직접 등록한 종일 일정 + 외부 캘린더의 종일 일정(성탄절·휴일 등) */
export type AllDayItem = {
  key: string;
  title: string;
  emoji: string | null;
  color: string;
  /** 직접 등록한 일정 (외부 일정은 읽기 전용이라 없음) */
  event: AllDayEvent | null;
  /** 외부 캘린더 이름 */
  source?: string;
};

const EXTERNAL_FALLBACK = "#8e8e93";

/** 날짜 → 종일 표시 항목 (주간 카드·월간 칸·타임블록 종일 줄 공용) */
export function useAllDayItemsByDate() {
  const events = useAllDay((s) => s.events);
  const external = useCalendar((s) => s.events);
  const sources = useCalendar((s) => s.sources);
  const colors = useSourceColors();
  return useMemo(() => {
    const extByDate = new Map<string, AllDayItem[]>();
    for (const e of external) {
      if (!e.allDay) continue;
      const item: AllDayItem = {
        key: e.id,
        title: e.title,
        emoji: null,
        color: colors.get(e.sourceId) ?? EXTERNAL_FALLBACK,
        event: null,
        source: sources.find((s) => s.id === e.sourceId)?.name,
      };
      const list = extByDate.get(e.date);
      if (list) list.push(item);
      else extByDate.set(e.date, [item]);
    }
    return (iso: string): AllDayItem[] => [
      ...events
        .filter((e) => coversDate(e, iso))
        .map((e) => ({ key: e.id, title: e.title, emoji: e.emoji, color: e.color, event: e })),
      ...(extByDate.get(iso) ?? []),
    ];
  }, [events, external, sources, colors]);
}

export const allDayItemTooltip = (it: AllDayItem) =>
  [
    `${it.emoji ? `${it.emoji} ` : ""}${it.title}`,
    it.event?.end_date ? `${md(it.event.date)}–${md(it.event.end_date)}` : "종일",
    it.source && `외부 캘린더 · ${it.source}`,
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * 주간 카드·월간 칸의 종일 일정 요약: 첫 항목을 칩으로, 나머지는 +N.
 * inverted = 파란 선택 카드 위 (흰 글씨)
 */
export function AllDaySummary({
  items,
  inverted = false,
  className,
}: {
  items: AllDayItem[];
  inverted?: boolean;
  className?: string;
}) {
  if (!items.length) return null;
  const first = items[0];
  return (
    <div
      className={cn("flex min-w-0 items-center gap-0.5", className)}
      title={items.map(allDayItemTooltip).join("\n")}
      aria-label={`종일 일정 ${items.length}건: ${items.map((i) => i.title).join(", ")}`}
    >
      <span
        className={cn(
          "flex min-w-0 items-center gap-0.5 rounded-md border px-1 py-px text-[10px] font-semibold leading-tight md:text-[11px]",
          inverted && "border-white/30 bg-white/20 text-white",
        )}
        style={inverted ? undefined : allDayChipStyle(first.color)}
      >
        {first.emoji ? (
          <span aria-hidden className="shrink-0">{first.emoji}</span>
        ) : (
          <CalendarDays aria-hidden className="size-2.5 shrink-0" />
        )}
        <span className="min-w-0 truncate">{first.title}</span>
      </span>
      {items.length > 1 && (
        <span className={cn("shrink-0 text-[10px] font-semibold", inverted ? "text-white/80" : "text-ink-2")}>
          +{items.length - 1}
        </span>
      )}
    </div>
  );
}

/** 다른 화면(주간 카드 등)에서 쓰는 칩 색상 */
export const allDayChipStyle = (color: string) => ({
  color,
  backgroundColor: tint(color, "1f"),
  borderColor: tint(color, "40"),
});

/**
 * 종일 일정 인라인 칩: 날짜 헤더와 같은 줄에 배치 (별도 줄 없음).
 * 해당 날짜에 걸치는 연차·휴가·여행 등을 색상 칩으로 보여 주고, 칩을 누르면 수정·삭제, '+'로 추가.
 * 칩이 많으면 이 영역 안에서만 가로 스크롤.
 */
export function AllDayInline({ date, compact = false, className }: { date: string; compact?: boolean; className?: string }) {
  const events = useAllDayOn(date);
  const externalAllDay = useAllDayItemsByDate()(date).filter((i) => !i.event);
  const openEditor = useAllDay((s) => s.openEditor);

  return (
    <div className={cn("flex min-w-0 items-center gap-1 overflow-x-auto py-0.5 scroll-thin", className)} aria-label="종일 일정">
      {events.map((e) => (
        <button
          key={e.id}
          type="button"
          onClick={() => openEditor(date, e)}
          title={`${e.title}${e.end_date ? ` (${md(e.date)}–${md(e.end_date)})` : ""}${e.is_off_day ? " · 휴일(업무 일정 제외)" : ""} · 눌러서 수정`}
          className="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition-[filter,transform] hover:brightness-95 active:scale-[0.97]"
          style={allDayChipStyle(e.color)}
        >
          <span aria-hidden>{e.emoji}</span>
          <span className={cn("truncate", compact ? "max-w-[88px]" : "max-w-[160px]")}>{e.title}</span>
          {e.is_off_day && <CalendarOff className="size-3 shrink-0" aria-label="휴일" />}
          {e.end_date && !compact && (
            <span className="font-medium tabular-nums opacity-70">
              {md(e.date)}–{md(e.end_date)}
            </span>
          )}
        </button>
      ))}
      {/* 외부 캘린더 종일 일정(성탄절·휴일 등): 읽기 전용 */}
      {externalAllDay.map((it) => (
        <span
          key={it.key}
          title={allDayItemTooltip(it)}
          className="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold"
          style={allDayChipStyle(it.color)}
        >
          <CalendarDays aria-hidden className="size-3 shrink-0" />
          <span className={cn("truncate", compact ? "max-w-[88px]" : "max-w-[160px]")}>{it.title}</span>
        </span>
      ))}
      <button
        type="button"
        onClick={() => openEditor(date)}
        className="flex h-7 shrink-0 items-center gap-0.5 rounded-full border border-dashed border-black/15 px-2 text-xs font-medium text-ink-2 transition-colors hover:border-apple-blue/40 hover:text-apple-blue"
        aria-label="종일 일정 추가"
        title="종일 일정 추가 (연차·휴가·여행 등)"
      >
        <Plus className="size-3.5" />
        {events.length + externalAllDay.length === 0 && !compact && (
          <span className="flex items-center gap-0.5">
            <CalendarDays className="size-3" />
            종일
          </span>
        )}
      </button>
    </div>
  );
}

/** 종일 일정 추가·수정 모달. Cockpit에 하나만 두고 useAllDay.openEditor로 어느 뷰에서든 엶 */
export function AllDayEditorHost() {
  const editor = useAllDay((s) => s.editor);
  const close = useAllDay((s) => s.closeEditor);
  if (!editor) return null;
  return <AllDayDialog key={editor.event?.id ?? `new-${editor.date}`} date={editor.date} event={editor.event} onClose={close} />;
}

function AllDayDialog({ date, event, onClose }: { date: string; event: AllDayEvent | null; onClose: () => void }) {
  const add = useAllDay((s) => s.add);
  const update = useAllDay((s) => s.update);
  const remove = useAllDay((s) => s.remove);

  const [form, setForm] = useState<AllDayInput>(() =>
    event
      ? {
          date: event.date,
          end_date: event.end_date,
          title: event.title,
          emoji: event.emoji,
          color: event.color,
          is_off_day: event.is_off_day === true,
        }
      : { date, end_date: null, title: "", emoji: ALL_DAY_PRESETS[0].emoji, color: ALL_DAY_PRESETS[0].color, is_off_day: false },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();
    return () => {
      if (prev?.isConnected) prev.focus();
    };
  }, []);

  const patch = (p: Partial<AllDayInput>) => {
    setForm((f) => ({ ...f, ...p }));
    setError(null);
  };

  const rangeInvalid = !!form.end_date && form.end_date < form.date;
  const canSave = !!form.title.trim() && !!form.date && !rangeInvalid && !busy;

  async function save() {
    if (!canSave) return;
    setBusy(true);
    const err = event ? await update(event.id, form) : await add(form);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  async function del() {
    if (!event) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    const err = await remove(event.id);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return createPortal(
    <div
      data-keep-selection
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/20 backdrop-blur-sm sm:items-center print:hidden"
      onPointerDown={stop}
      onClick={stop}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="all-day-title"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        // 모바일: 하단 시트 / sm 이상: 가운데 다이얼로그
        className="w-full max-w-[420px] rounded-t-lg border border-white/40 bg-white/90 p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl backdrop-blur-2xl sm:rounded-lg sm:pb-5"
      >
        <div className="flex items-center gap-2">
          <h2 id="all-day-title" className="flex-1 text-[15px] font-semibold text-ink">
            {event ? "종일 일정 수정" : "종일 일정 추가"}
          </h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-ink-2 hover:bg-black/5" aria-label="닫기">
            <X className="size-4" />
          </button>
        </div>

        {!event && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {ALL_DAY_PRESETS.map((p) => {
              const active = form.title === p.title && form.emoji === p.emoji;
              return (
                <button
                  key={p.title}
                  type="button"
                  onClick={() => patch(p)}
                  className={cn(
                    "flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition-[box-shadow]",
                    active && "ring-2 ring-current/40",
                  )}
                  style={{ color: p.color, backgroundColor: tint(p.color, "1f"), borderColor: tint(p.color, "40") }}
                >
                  <span aria-hidden>{p.emoji}</span>
                  {p.title}
                </button>
              );
            })}
          </div>
        )}

        <label className="mt-4 block text-xs font-medium text-ink-2" htmlFor="all-day-name">
          이름
        </label>
        <div className="mt-1 flex gap-2">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-md border text-lg"
            style={{ backgroundColor: tint(form.color, "1f"), borderColor: tint(form.color, "40") }}
            aria-hidden
          >
            {form.emoji}
          </span>
          <GlassInput
            id="all-day-name"
            ref={titleRef}
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="예: 연차, 가족 여행"
            maxLength={60}
            autoComplete="off"
            className="min-w-0 flex-1"
          />
        </div>

        <div className="mt-3 flex flex-wrap gap-1" role="radiogroup" aria-label="아이콘">
          {ALL_DAY_EMOJIS.map((em) => (
            <button
              key={em}
              type="button"
              role="radio"
              aria-checked={form.emoji === em}
              onClick={() => patch({ emoji: em })}
              className={cn(
                "flex size-8 items-center justify-center rounded-md text-base transition-colors",
                form.emoji === em ? "bg-apple-blue/15 ring-1 ring-apple-blue/40" : "hover:bg-black/5",
              )}
            >
              {em}
            </button>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="색상">
          {ALL_DAY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={form.color === c}
              aria-label={c}
              onClick={() => patch({ color: c })}
              className={cn("size-6 rounded-full transition-transform", form.color === c ? "scale-110 ring-2 ring-offset-2" : "hover:scale-105")}
              style={{ backgroundColor: c, ["--tw-ring-color" as string]: c }}
            />
          ))}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <label className="text-xs font-medium text-ink-2">
            시작일
            <GlassInput
              type="date"
              value={form.date}
              onChange={(e) => e.target.value && patch({ date: e.target.value })}
              className="mt-1 w-full tabular-nums"
              required
            />
          </label>
          <label className="text-xs font-medium text-ink-2">
            종료일 <span className="font-normal">(선택)</span>
            <GlassInput
              type="date"
              value={form.end_date ?? ""}
              min={form.date}
              onChange={(e) => patch({ end_date: e.target.value || null })}
              className={cn("mt-1 w-full tabular-nums", rangeInvalid && "ring-2 ring-[#ff3b30]/50")}
            />
          </label>
        </div>

        {/* 휴일 지정: 이 기간에는 '업무' 일정이 생성·표시·알림되지 않음 (개인·일반 일정은 그대로) */}
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-md bg-black/[0.03] px-3 py-2.5">
          <input
            type="checkbox"
            checked={!!form.is_off_day}
            onChange={(e) => patch({ is_off_day: e.target.checked })}
            className="mt-0.5 size-4 shrink-0 accent-[#c4271d]"
          />
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-[13px] font-semibold text-ink">
              <CalendarOff className="size-3.5 text-[#c4271d]" aria-hidden />
              휴일로 지정
            </span>
            <span className="mt-0.5 block break-keep text-xs text-ink-2">
              이 기간에는 &apos;업무&apos; 일정이 생성·표시·알림되지 않습니다. 개인·일반 일정은 그대로 보입니다.
            </span>
          </span>
        </label>

        {(error || rangeInvalid) && (
          <p className="mt-2 break-keep text-xs text-[#c4271d]" role="alert">
            {error ?? "종료일은 시작일 이후여야 합니다."}
          </p>
        )}

        <div className="mt-5 flex items-center gap-2">
          {event && (
            <GlassButton
              type="button"
              onClick={() => void del()}
              disabled={busy}
              className={cn(
                "gap-1",
                confirmDelete ? "bg-[#ff3b30] text-white hover:bg-[#e0352b] hover:text-white" : "text-[#ff3b30] hover:bg-[#ff3b30]/10",
              )}
            >
              <Trash2 className="size-4" />
              {confirmDelete ? "정말 삭제" : "삭제"}
            </GlassButton>
          )}
          <GlassButton type="button" onClick={onClose} className="ml-auto bg-black/5">
            취소
          </GlassButton>
          <GlassButton type="submit" variant="primary" disabled={!canSave} className="min-w-[64px] justify-center">
            {busy ? <Loader2 className="size-4 animate-spin" /> : "저장"}
          </GlassButton>
        </div>
      </form>
    </div>,
    document.body,
  );
}
