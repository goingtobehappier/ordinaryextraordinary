import { addDays, isFinished } from "@/lib/date";
import { normalizeTodo } from "@/lib/types";
import type { UserDb } from "./db";
import { loadOffDays, occurrencesIn, withOffDays } from "./occurrences";

type Count = { total: number; completed: number };
const zero = (): Count => ({ total: 0, completed: 0 });
const add = (c: Count, done: boolean) => {
  c.total++;
  if (done) c.completed++;
};

/**
 * 기간 요약. 단일·기간 업무는 시작일 기준 1건(웹 앱 요약과 동일, 기간을 나눠 조회해도 중복 없음),
 * 반복 일정은 범위 안의 회차마다 1건.
 */
export async function summarize(db: UserDb, from: string, to: string) {
  const [rows, offDays, notes, labels] = await Promise.all([
    db.all<Record<string, unknown>>("summary tasks", () =>
      db.select("todos").or(`repeat.neq.none,date.gte.${from}`).lte("date", to).order("id"),
    ),
    loadOffDays(db),
    db.all<{ date: string; content: string | null }>("summary memos", () =>
      db.select("daily_notes", "id, date, content").gte("date", from).lte("date", to).order("date").order("id"),
    ),
    db.primaryTags(),
  ]);

  const single = zero();
  const recurring = zero();
  const byTag = new Map(labels.map((l) => [l, zero()]));
  const byDate = new Map<string, Count>();
  for (let d = from; d <= to; d = addDays(d, 1)) byDate.set(d, zero());

  withOffDays(offDays, () => {
    for (const t of rows.map(normalizeTodo)) {
      const isSingle = t.repeat === "none";
      const tag = byTag.get(t.category) ?? zero();
      const items = isSingle ? [{ date: t.date, is_completed: isFinished(t) }] : occurrencesIn(t, from, to);
      if (items.length) byTag.set(t.category, tag);
      for (const o of items) {
        for (const c of [isSingle ? single : recurring, tag, byDate.get(o.date)!]) add(c, o.is_completed);
      }
    }
  });

  const memoDates = [...new Set(notes.filter((n) => n.content?.trim()).map((n) => n.date.slice(0, 10)))];
  const total = single.total + recurring.total;
  const completed = single.completed + recurring.completed;
  return {
    from,
    to,
    tasks: {
      total,
      completed,
      incomplete: total - completed,
      completion_rate: total ? Math.round((completed / total) * 1000) / 1000 : null,
      single,
      recurring,
    },
    by_primary_tag: [...byTag].map(([primary_tag, c]) => ({ primary_tag, ...c })),
    by_date: [...byDate].map(([date, c]) => ({ date, ...c, has_memo: memoDates.includes(date) })),
    memos: { count: memoDates.length, dates: memoDates },
  };
}
