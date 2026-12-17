import { errorResponse, parse } from "@/lib/api/errors";
import { ok } from "@/lib/api/handler";
import { revokeKey, sessionUserId } from "@/lib/api/keys";
import { uuid } from "@/lib/api/schemas";

/** API 키 폐기 (즉시 무효). 웹 로그인 세션 전용 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await sessionUserId();
    const id = parse(uuid, (await params).id);
    await revokeKey(userId, id);
    return ok({ data: { id, revoked: true } });
  } catch (e) {
    return errorResponse(e);
  }
}
