import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "./admin";
import { ApiError, dbError, notFound } from "./errors";

const PREFIX = "oe_live_";
const KEY_FORMAT = /^oe_live_[A-Za-z0-9_-]{43}$/;
export const MAX_ACTIVE_KEYS = 10;

export const isApiKey = (v: string) => KEY_FORMAT.test(v);
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

const COLUMNS = "id, name, key_prefix, created_at, last_used_at";
type KeyRow = { id: string; name: string; key_prefix: string; created_at: string; last_used_at: string | null };

const toView = ({ key_prefix, ...k }: KeyRow) => ({ ...k, masked_key: `${key_prefix}${"•".repeat(8)}` });

/** 키 관리는 웹 로그인 세션(쿠키)으로만 가능. API 키로 키를 만들거나 폐기할 수 없음 */
export async function sessionUserId(): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new ApiError(401, "unauthorized", "로그인이 필요합니다.");
  return data.user.id;
}

export async function listKeys(userId: string) {
  const { data, error } = await adminClient()
    .from("api_keys")
    .select(COLUMNS)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw dbError("list api keys", error);
  return (data as KeyRow[]).map(toView);
}

/** 발급. 원문(key)은 이 응답에서만 돌려주고 저장하지 않음 */
export async function issueKey(userId: string, name: string) {
  if ((await listKeys(userId)).length >= MAX_ACTIVE_KEYS) {
    throw new ApiError(409, "key_limit_reached", `API 키는 최대 ${MAX_ACTIVE_KEYS}개까지 만들 수 있습니다. 쓰지 않는 키를 폐기해 주세요.`);
  }
  const key = PREFIX + randomBytes(32).toString("base64url");
  const { data, error } = await adminClient()
    .from("api_keys")
    .insert({ user_id: userId, name, key_prefix: key.slice(0, PREFIX.length + 6), key_hash: hashKey(key) })
    .select(COLUMNS)
    .single();
  if (error) throw dbError("issue api key", error);
  return { ...toView(data as KeyRow), key };
}

export async function revokeKey(userId: string, id: string) {
  const { data, error } = await adminClient()
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("id", id)
    .is("revoked_at", null)
    .select("id");
  if (error) throw dbError("revoke api key", error);
  if (!data.length) throw notFound("API 키를 찾을 수 없습니다.");
}
