import type { Metadata, Viewport } from "next";
import { ServiceWorkerRegister } from "@/components/pwa/ServiceWorkerRegister";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "ordinaryextraordinary", template: "%s · ordinaryextraordinary" },
  description: "주간 일정 · 할 일 · 데일리 노트를 한 화면에서",
  applicationName: "Ordinary Extraordinary",
  // iOS 홈 화면 앱 (standalone)
  appleWebApp: { capable: true, title: "오디너리엑스트라오디너리", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  openGraph: {
    siteName: "ordinaryextraordinary",
    title: "ordinaryextraordinary",
    description: "주간 일정 · 할 일 · 데일리 노트를 한 화면에서",
  },
};

export const viewport: Viewport = {
  themeColor: "#f1f1f0",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased">
      <head>
        {/* Pretendard Variable(가변, 한글 dynamic subset) 하나로 모든 굵기를 커버.
            정적 Pretendard 스타일시트는 같은 글꼴을 중복으로 받아 제거함 (--font-sans 폴백 체인은 유지) */}
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          as="style"
          crossOrigin="anonymous"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
      </head>
      <body className="h-full">
        {children}
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
