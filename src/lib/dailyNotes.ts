import type { SupabaseClient } from "@supabase/supabase-js";
import { dbSetupMessage, isMissingTableError } from "@/lib/dbSetup";

/**
 * Daily Memopad 서버 저장소 접근.
 * 실제 스키마 기준으로 통일: 테이블 `daily_notes`, 날짜 컬럼 `date`, 내용 `content`, `updated_at`
 * (supabase/schema.sql + 010 마이그레이션). 레거시 note_date·memo_date 컬럼이 남아 있어도 010의 트리거가 같은 값으로 채움.
 *
 *  - unique 제약 없음(42P10, upsert 불가)      → update 후 없으면 insert
 *    (010은 같은 날짜 중복 행이 있으면 unique 인덱스를 건너뛰므로 이 경로는 유지)
 *  - 세션 만료(401 · PGRST301 · JWT)           → 토큰 갱신 후 1회 재시도
 */

export const NOTE_TABLE = "daily_notes";
export const NOTE_DATE_COL = "date";

/** (user_id, date) unique 제약이 있어 upsert 가능 — 42P10을 한 번 받으면 세션 동안 update → insert */
let upsertOk = true;

export type DbError = { code?: string; message: string; details?: string | null; hint?: string | null; status?: number };
export type NoteRow = { content: string; updated_at: string | null };
export type Result<T> = { ok: true; data: T } | { ok: false; error: DbError; message: string };

const MAX_ATTEMPTS = 3;

const isMissingTable = (e: DbError) => isMissingTableError(e) || e.status === 404;
const isAuth = (e: DbError) =>
  e.code === "PGRST301" || e.code === "PGRST303" || e.code === "NO_SESSION" || e.status === 401 || /jwt/i.test(e.message);

/** 오류를 보고 저장 방식을 고침. 고쳤으면 true (재시도 가치 있음) */
function adapt(e: DbError): boolean {
  if (e.code === "42P10" && upsertOk) {
    upsertOk = false;
    return true;
  }
  return false;
}

/** 사용자에게 보여줄 원인 (마이그레이션 파일 경로는 노출하지 않음) */
export function describeNoteError(e: DbError): string {
  if (e.code === "NO_SESSION") return "로그인 세션이 없습니다. 다시 로그인하면 자동으로 동기화됩니다.";
  if (isAuth(e)) return "로그인 세션이 만료되었습니다. 새로고침하면 자동으로 동기화됩니다.";
  if (e.code === "42501") return dbSetupMessage("당일 메모 저장", "M010", "RLS");
  if (isMissingTable(e)) return dbSetupMessage("당일 메모 저장", "M010");
  if (["PGRST204", "42703", "23502"].includes(e.code ?? "")) return dbSetupMessage("당일 메모 저장", "M010", e.code);
  if (e.code === "FETCH_ERROR" || /fetch|network/i.test(e.message)) return "네트워크에 연결할 수 없습니다.";
  return e.message || "알 수 없는 오류";
}

const lastLogged = new Set<string>();
function logOnce(action: string, e: DbError, context: Record<string, unknown>) {
  const key = `${action}:${e.code}:${e.message}`;
  if (lastLogged.has(key)) return;
  lastLogged.add(key);
  console.groupCollapsed(`%c memopad %c ${action} 실패 %c ${e.code ?? ""} ${e.message}`,
    "background:#b86b00;color:#fff;border-radius:4px;padding:1px 4px;font-weight:600",
    "color:#b86b00;font-weight:600",
    "color:#888");
  console.table({ code: e.code ?? "", status: e.status ?? "", message: e.message, details: e.details ?? "", hint: e.hint ?? "", 원인: describeNoteError(e) });
  console.log("context", { upsertOk, ...context });
  console.groupEnd();
}

const asDbError = (e: unknown): DbError => {
  const err = e as Partial<DbError> & { name?: string };
  return { code: err?.code ?? "FETCH_ERROR", message: err?.message ?? String(e), details: err?.details ?? null };
};

type Raw = { data: unknown; error: (DbError & { code: string }) | null; status?: number };
const withStatus = (r: Raw): DbError | null => (r.error ? { ...r.error, status: r.status } : null);

const COLUMNS = "content, updated_at";
const toRow = (d: unknown): NoteRow | null => {
  const r = (Array.isArray(d) ? d[0] : d) as { content?: string | null; updated_at?: string | null } | null | undefined;
  return r ? { content: r.content ?? "", updated_at: r.updated_at ?? null } : null;
};

/** 오류에 맞춰 스키마를 고쳐 가며 실행. 세션 오류는 토큰 갱신 후 한 번 더 */
async function run<T>(sb: SupabaseClient, action: string, context: Record<string, unknown>, attempt: () => Promise<{ data: T } | { error: DbError }>): Promise<Result<T>> {
  let refreshed = false;
  let last: DbError = { message: "unknown" };
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    let res: { data: T } | { error: DbError };
    try {
      res = await attempt();
    } catch (e) {
      res = { error: asDbError(e) };
    }
    if ("data" in res) return { ok: true, data: res.data };
    last = res.error;
    if (adapt(last)) continue;
    if (isAuth(last) && !refreshed) {
      refreshed = true;
      const { error } = await sb.auth.refreshSession();
      if (!error) continue;
    }
    break;
  }
  logOnce(action, last, context);
  return { ok: false, error: last, message: describeNoteError(last) };
}

/** 해당 날짜 노트 조회 (없으면 null) */
export function loadNote(sb: SupabaseClient, userId: string, date: string) {
  return run<NoteRow | null>(sb, "불러오기", { date }, async () => {
    // 같은 날짜 행이 여러 개여도(unique 없음) 최신 1개만
    const r = (await sb
      .from(NOTE_TABLE)
      .select(COLUMNS)
      .eq("user_id", userId)
      .eq(NOTE_DATE_COL, date)
      .order("updated_at", { ascending: false })
      .limit(1)) as unknown as Raw;
    const error = withStatus(r);
    return error ? { error } : { data: toRow(r.data) };
  });
}

/** 저장 (upsert, 불가하면 update → insert). 세션이 없으면 NO_SESSION 오류 */
export function saveNote(sb: SupabaseClient, fallbackUserId: string, date: string, content: string) {
  return run<NoteRow>(sb, "저장", { date, length: content.length }, async () => {
    const { data: auth } = await sb.auth.getSession();
    const userId = auth.session?.user.id ?? null;
    if (!userId) return { error: { code: "NO_SESSION", message: "no session" } };
    if (userId !== fallbackUserId) console.warn("[memopad] 세션 사용자와 화면 사용자가 다릅니다", { session: userId, prop: fallbackUserId });

    const payload = { user_id: userId, [NOTE_DATE_COL]: date, content };

    if (upsertOk) {
      const r = (await sb
        .from(NOTE_TABLE)
        .upsert(payload, { onConflict: `user_id,${NOTE_DATE_COL}` })
        .select(COLUMNS)
        .limit(1)) as unknown as Raw;
      const error = withStatus(r);
      return error ? { error } : { data: toRow(r.data) ?? { content, updated_at: null } };
    }

    const u = (await sb
      .from(NOTE_TABLE)
      .update({ content })
      .eq("user_id", userId)
      .eq(NOTE_DATE_COL, date)
      .select(COLUMNS)) as unknown as Raw;
    const uErr = withStatus(u);
    if (uErr) return { error: uErr };
    const updated = toRow(u.data);
    if (updated) return { data: updated };

    const ins = (await sb.from(NOTE_TABLE).insert(payload).select(COLUMNS).limit(1)) as unknown as Raw;
    const iErr = withStatus(ins);
    return iErr ? { error: iErr } : { data: toRow(ins.data) ?? { content, updated_at: null } };
  });
}
