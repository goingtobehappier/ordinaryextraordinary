import { parse, readJson, readQuery } from "@/lib/api/errors";
import { ok, withApi } from "@/lib/api/handler";
import { taskDeleteQuery, taskPatch, uuid } from "@/lib/api/schemas";
import { deleteTask, updateTask } from "@/lib/api/tasks";

type Route = { params: Promise<{ id: string }> };

export const PATCH = withApi<Route>(async (request, { db }, { params }) => {
  const id = parse(uuid, (await params).id);
  return ok({ data: await updateTask(db, id, await readJson(request, taskPatch)) });
});

export const DELETE = withApi<Route>(async (request, { db }, { params }) => {
  const id = parse(uuid, (await params).id);
  return ok({ data: await deleteTask(db, id, readQuery(request, taskDeleteQuery).expected_updated_at) });
});
