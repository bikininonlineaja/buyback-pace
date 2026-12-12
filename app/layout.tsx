import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Archivo, Fraunces, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";

const display = Fraunces({
  subsets: ["latin"],
  axes: ["opsz", "SOFT", "WONK"],
  style: ["normal", "italic"],
  variable: "--font-display",
});
const sans = Archivo({ subsets: ["latin"], variable: "--font-sans" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "Buyback Pace — can this buyback keep all of its promises at once?",
  description:
    "A pre-vote stress test for DAO buyback proposals: budget, deadline, participation cap and max price checked against closed-day Solana DEX volume from CoinGecko. Disclosed DEX material pools, no forecast, no execution.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
