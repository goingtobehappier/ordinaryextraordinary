import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "./errors";

let admin: SupabaseClient | undefined;

/**
 * 서버 전용 service_role 클라이언트. RLS를 우회하므로 라우트에서 직접 쓰지 말고
 * 반드시 UserDb(db.ts)를 거쳐 user_id로 범위를 제한할 것.
 */
export function adminClient(): SupabaseClient {
  if (admin) return admin;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("[api] SUPABASE_SERVICE_ROLE_KEY 환경변수가 없습니다.");
    throw new ApiError(503, "not_configured", "서버에 API 연동 설정이 아직 완료되지 않았습니다.");
  }
  admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return admin;
}
