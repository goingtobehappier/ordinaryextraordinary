import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /api/v1은 라우트가 API 키를 직접 검증해 JSON 401을 돌려줌 (openapi.json은 공개)
const PUBLIC_PATHS = ["/login", "/auth", "/api/v1"];

/** 모든 요청에서 Supabase 세션을 갱신하고, 비로그인 사용자는 /login으로 보냅니다. */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // createServerClient와 getUser 사이에 다른 로직을 넣지 마세요 (세션 갱신 타이밍 이슈).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  // Bearer 토큰으로 호출하는 API(쿠키 없음)는 라우트가 직접 토큰을 검증하고 401을 돌려줌
  const bearerApi = path.startsWith("/api/") && /^bearer\s+\S/i.test(request.headers.get("authorization") ?? "");

  if (!user && !isPublic && !bearerApi) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return redirectWithCookies(url, response);
  }

  if (user && path === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return redirectWithCookies(url, response);
  }

  return response;
}

function redirectWithCookies(url: URL, from: NextResponse) {
  const redirect = NextResponse.redirect(url);
  from.cookies.getAll().forEach((c) => redirect.cookies.set(c));
  return redirect;
}