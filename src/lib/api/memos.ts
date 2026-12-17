import { CAS_RETRIES, conflict, sameInstant } from "./conflict";
import type { UserDb } from "./db";
import { dbError } from "./errors";

type Row = { content: string | null; updated_at: string };
const COLUMNS = "content, updated_at";

const view = (date: string, row: Row | null) => ({
  date,
  content: row?.content ?? "",
  updated_at: row?.updated_at ?? null,
  exists: !!row,
});

async function load(db: UserDb, date: string): Promise<Row | null> {
  // 레거시 DB에 같은 날짜 행이 여러 개여도 웹 앱처럼 최신 1개
  const { data, error } = await db
    .select("daily_notes", COLUMNS)
    .eq("date", date)
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw dbError("load memo", error);
  return (data as unknown as Row[])[0] ?? null;
}

export const getMemo = async (db: UserDb, date: string) => view(date, await load(db, date));

/** 생성. 이미 있으면 null */
async function create(db: UserDb, date: string, content: string): Promise<Row | null> {
  const insert = (extra: Record<string, unknown> = {}) =>
    db.insert("daily_notes", { date, content, ...extra }).select(COLUMNS).single();
  let { data, error } = await insert();
  // 레거시 note_date가 NOT NULL이면 같은 날짜로 채움
  if (error?.code === "23502" && /note_date/.test(error.message)) ({ data, error } = await insert({ note_date: date }));
  if (error?.code === "23505") return null;
  if (error) throw dbError("create memo", error);
  return data as Row;
}

/** expected: undefined = 조건 없이 교체, null = 없을 때만 생성, 문자열 = 그 버전일 때만 교체 */
export async function putMemo(db: UserDb, date: string, content: string, expected?: string | null) {
  for (let i = 0; i < CAS_RETRIES; i++) {
    const cur = await load(db, date);
    const stale = expected === null ? !!cur : expected !== undefined && (!cur || !sameInstant(expected, cur.updated_at));
    if (stale) throw conflict(view(date, cur));
    if (!cur) {
      const row = await create(db, date, content);
      if (row) return { created: true, memo: view(date, row) };
      continue; // 그 사이 생성됨
    }
    const { data, error } = await db
      .update("daily_notes", { content })
      .eq("date", date)
      .eq("updated_at", cur.updated_at)
      .select(COLUMNS);
    if (error) throw dbError("update memo", error);
    if (data.length) return { created: false, memo: view(date, data[0] as Row) };
  }
  throw conflict(view(date, await load(db, date)));
}
