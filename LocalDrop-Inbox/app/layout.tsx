import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LocalDrop · 发送到 Mac",
  description: "从相册选择或拖入文件，断网后自动续传，收到后按类型和日期归档。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
