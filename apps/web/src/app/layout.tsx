import type { Metadata } from "next";
import { ToastProvider } from "@/components/shared/Toast";
import {
  ThemeProvider,
  themeScript,
} from "@/components/shared/ThemeProvider";
import "./globals.css";
import ClientProviders from "@/components/layout/ClientProviders";

export const metadata: Metadata = {
  title: "Grat — Soroban Transaction Debugger",
  description:
    "From cryptic error to root cause in one command. Decode, trace, and debug Soroban transactions.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      {/* Inline script runs before first paint to set data-theme and prevent
          a flash-of-wrong-theme when the user has an explicit preference stored. */}
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <ThemeProvider>
          <ToastProvider>
            {/* Skip-to-content link for keyboard and screen reader users */}
            <a
              href="#main-content"
              className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-violet-600 focus:text-white focus:rounded-lg focus:font-medium focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-violet-300"
            >
              Skip to main content
            </a>
            <div id="main-content">
              <ClientProviders>{children}</ClientProviders>
            </div>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
