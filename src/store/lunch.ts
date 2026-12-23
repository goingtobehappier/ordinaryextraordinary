"use client";

import { create } from "zustand";
import { createClient } from "@/lib/supabase/client";
import { todayISO } from "@/lib/date";
import { useCockpit } from "./cockpit";
import { dbSetupMessage, isMissingTableError, isSchemaMismatchError } from "@/lib/dbSetup";

/** 당일 점심시간 삭제(스킵) 상태. 기본 점심시간 설정은 건드리지 않고 날짜별 예외만 관리 */
type LunchState = {
  /** 점심시간을 삭제한 날짜 (YYYY-MM-DD → true) */
  skipped: Record<string, true>;
  loadedRange: string | null;
  load: (from: string, to: string) => Promise<string | null>;
  /** 현재 범위를 다시 불러옴 (Realtime: 다른 기기에서 바뀐 경우) */
  refresh: () => Promise<void>;
  /** 해당 날짜 점심시간 삭제. 실패 시 롤백하고 오류 메시지 반환 */
  skip: (date?: string | null) => Promise<string | null>;
  /** 해당 날짜 점심시간 복원 */
  restore: (date?: string | null) => Promise<string | null>;
};

type DbError = { code?: string; message: string; details?: string | null };

/**
 * 날짜 컬럼은 `date` 하나로 통일 (실제 스키마: 008 + 009 마이그레이션).
 * 레거시 `skip_date` 컬럼이 남아 있는 DB는 009의 트리거가 같은 값으로 채우므로 앱은 보내지 않음.
 * 모든 조회·삭제는 RLS와 별개로 user_id 조건을 함께 걸어 다른 사용자 행에 닿지 않게 함.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 누락·잘못된 날짜는 선택된 날짜 → 오늘 순으로 대체 */
function resolveDate(date?: string | null): string {
  const d = typeof date === "string" ? date.slice(0, 10) : "";
  if (ISO_DATE.test(d)) return d;
  const selected = useCockpit.getState().selectedDate;
  return ISO_DATE.test(selected) ? selected : todayISO();
}

/** 현재 로그인 사용자 id (세션 우선, 없으면 화면 상태) */
async function currentUserId(sb: ReturnType<typeof createClient>): Promise<string | null> {
  const { data } = await sb.auth.getSession();
  return data.session?.user.id ?? useCockpit.getState().userId ?? null;
}

const NO_SESSION = "로그인이 필요합니다.";

const describe = (e: DbError) =>
  isMissingTableError(e)
    ? dbSetupMessage("점심시간 삭제", "M008")
    : isSchemaMismatchError(e)
      ? dbSetupMessage("점심시간 삭제", "M009", e.code)
      : e.message;

const logError = (action: string, e: DbError, date: string) =>
  console.error(`[lunch_skips] ${action} 실패`, { date, code: e.code, message: e.message, details: e.details });

const without = (map: Record<string, true>, date: string) => {
  const next = { ...map };
  delete next[date];
  return next;
};

export const useLunch = create<LunchState>()((set, get) => ({
  skipped: {},
  loadedRange: null,

  load: async (from, to) => {
    const key = `${from}_${to}`;
    if (get().loadedRange === key) return null;
    set({ loadedRange: key });
    const sb = createClient();
    const userId = await currentUserId(sb);
    if (!userId) {
      set({ loadedRange: null });
      return NO_SESSION;
    }
    const { data, error } = await sb
      .from("lunch_skips")
      .select("date")
      .eq("user_id", userId)
      .gte("date", from)
      .lte("date", to);
    // 테이블이 아직 없으면 점심시간은 기본대로 표시 (스킵 시점에 안내)
    if (error) return describe(error);
    set((s) => {
      const next = { ...s.skipped };
      for (const d of Object.keys(next)) if (d >= from && d <= to) delete next[d];
      for (const row of (data ?? []) as { date: string | null }[]) {
        const d = (row.date ?? "").slice(0, 10);
        if (ISO_DATE.test(d)) next[d] = true;
      }
      return { skipped: next };
    });
    return null;
  },

  refresh: async () => {
    const range = get().loadedRange;
    if (!range) return;
    const [from, to] = range.split("_");
    set({ loadedRange: null });
    await get().load(from, to);
  },

  skip: async (rawDate) => {
    const date = resolveDate(rawDate);
    set((s) => ({ skipped: { ...s.skipped, [date]: true } }));
    const sb = createClient();
    const userId = await currentUserId(sb);
    if (!userId) {
      set((s) => ({ skipped: without(s.skipped, date) }));
      return NO_SESSION;
    }
    // upsert 대신 insert + 중복(23505)은 성공 처리 → 테이블마다 다른 unique 구성과 무관
    const { error } = await sb.from("lunch_skips").insert({ user_id: userId, date });
    if (error && error.code !== "23505") {
      logError("삭제(스킵)", error, date);
      set((s) => ({ skipped: without(s.skipped, date) }));
      return describe(error);
    }
    return null;
  },

  restore: async (rawDate) => {
    const date = resolveDate(rawDate);
    set((s) => ({ skipped: without(s.skipped, date) }));
    const sb = createClient();
    const userId = await currentUserId(sb);
    if (!userId) {
      set((s) => ({ skipped: { ...s.skipped, [date]: true } }));
      return NO_SESSION;
    }
    const { error } = await sb.from("lunch_skips").delete().eq("user_id", userId).eq("date", date);
    if (error) {
      logError("복원", error, date);
      set((s) => ({ skipped: { ...s.skipped, [date]: true } }));
      return describe(error);
    }
    return null;
  },
}));
