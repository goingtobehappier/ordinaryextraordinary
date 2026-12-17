import { parse, readJson } from "@/lib/api/errors";
import { ok, withApi } from "@/lib/api/handler";
import { getMemo, putMemo } from "@/lib/api/memos";
import { isoDate, memoPut } from "@/lib/api/schemas";

type Route = { params: Promise<{ date: string }> };

export const GET = withApi<Route>(async (_request, { db }, { params }) =>
  ok({ data: await getMemo(db, parse(isoDate, (await params).date)) }),
);

export const PUT = withApi<Route>(async (request, { db }, { params }) => {
  const date = parse(isoDate, (await params).date);
  const { content, expected_updated_at } = await readJson(request, memoPut);
  const { created, memo } = await putMemo(db, date, content, expected_updated_at);
  return ok({ data: memo }, created ? 201 : 200);
});
