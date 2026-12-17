import { readJson, readQuery } from "@/lib/api/errors";
import { ok, withApi } from "@/lib/api/handler";
import { taskCreate, taskQuery } from "@/lib/api/schemas";
import { createTask, listTasks } from "@/lib/api/tasks";

export const GET = withApi(async (request, { db, now }) => ok(await listTasks(db, readQuery(request, taskQuery), now)));

export const POST = withApi(async (request, { db }) => ok({ data: await createTask(db, await readJson(request, taskCreate)) }, 201));
