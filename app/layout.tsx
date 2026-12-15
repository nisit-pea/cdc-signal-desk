import type { Metadata } from 'next';
import { Noto_Sans_Thai, Red_Hat_Mono, Wix_Madefor_Display } from 'next/font/google';
import { TopNav } from '@/components/TopNav';
import './globals.css';

const wixDisplay = Wix_Madefor_Display({
  subsets: ['latin'],
  weight: ['500'],
  variable: '--font-display',
  display: 'swap',
});

const notoThai = Noto_Sans_Thai({
  subsets: ['thai', 'latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
  display: 'swap',
});

const redHatMono = Red_Hat_Mono({
  subsets: ['latin'],
  weight: ['500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'CDC Signal Desk — SET & US ActionZone V3 Command Center',
  description:
    'Standalone Cobalt Minimal UI web command center for SET & US equities using CDC ActionZone V3 and Non-Repainting Wilder RSI Divergence.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="th"
      className={`${wixDisplay.variable} ${notoThai.variable} ${redHatMono.variable}`}
    >
      <body className="min-h-screen bg-[#FFFFFF] text-[#0A1317] flex flex-col">
        <TopNav />
        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-8 md:px-8">
          {children}
        </main>
        <footer className="border-t border-[#E2E8F0] bg-[#FFFFFF] py-5">
          <div className="mx-auto flex max-w-[1360px] flex-col gap-2 px-4 sm:flex-row sm:items-center sm:justify-between md:px-8">
            <p className="type-body-sm text-[#566065]">
              CDC Signal Desk · Cobalt Minimal UI — CDC ActionZone V3 &amp; Non-Repainting Wilder&apos;s RSI
            </p>
            <p className="type-label-md text-[#566065] tabular-nums">
              Web-Only Decision Support · SET Tick 16 พ.ย. 2569 · Wilder&apos;s RMA Parity
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
