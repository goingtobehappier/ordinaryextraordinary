import { connection } from "next/server";
import { errorResponse, readJson } from "@/lib/api/errors";
import { ok } from "@/lib/api/handler";
import { issueKey, listKeys, sessionUserId } from "@/lib/api/keys";
import { keyCreate } from "@/lib/api/schemas";

const noStore = (r: Response) => {
  r.headers.set("Cache-Control", "private, no-store");
  return r;
};

/** 내 API 키 목록 (마스킹). 웹 로그인 세션 전용 */
export async function GET() {
  await connection(); // 빌드 시 프리렌더 제외
  try {
    return noStore(ok({ data: await listKeys(await sessionUserId()) }));
  } catch (e) {
    return noStore(errorResponse(e));
  }
}

/** API 키 발급. 원문은 이 응답에서 한 번만 */
export async function POST(request: Request) {
  try {
    const userId = await sessionUserId();
    const { name } = await readJson(request, keyCreate);
    return noStore(ok({ data: await issueKey(userId, name) }, 201));
  } catch (e) {
    return noStore(errorResponse(e));
  }
}
