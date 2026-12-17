import { ok, withApi } from "@/lib/api/handler";

export const GET = withApi(async (_request, { db }) => {
  const [primary, rows] = await Promise.all([
    db.primaryTags(),
    db.all<{ tags: string[] | null }>("list tags", () => db.select("todos", "id, tags").order("id")),
  ]);
  const counts = new Map<string, number>();
  for (const tag of rows.flatMap((r) => r.tags ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const secondary = [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ko"));
  return ok({ data: { primary, secondary } });
});
