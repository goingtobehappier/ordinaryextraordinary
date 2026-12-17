import { readQuery } from "@/lib/api/errors";
import { ok, withApi } from "@/lib/api/handler";
import { summaryQuery } from "@/lib/api/schemas";
import { summarize } from "@/lib/api/summary";

export const GET = withApi(async (request, { db }) => {
  const { from, to } = readQuery(request, summaryQuery);
  return ok({ data: await summarize(db, from, to) });
});
