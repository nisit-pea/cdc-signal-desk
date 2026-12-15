import type { Metadata } from 'next';
import { Noto_Sans_Thai, Red_Hat_Mono, Wix_Madefor_Display } from 'next/font/google';
import { ThemeProvider } from '@/components/ThemeProvider';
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
    'Standalone Cobalt Minimal UI web command center (Light & Dark Mode) for SET & US equities using CDC ActionZone V3 and Non-Repainting Wilder RSI Divergence.',
};

const NO_FOUC_THEME_SCRIPT = `
(function() {
  try {
    var saved = localStorage.getItem('cdc-signal-desk-theme');
    if (saved === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="th"
      suppressHydrationWarning
      className={`${wixDisplay.variable} ${notoThai.variable} ${redHatMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: NO_FOUC_THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--color-canvas)] text-[var(--color-ink)] flex flex-col">
        <ThemeProvider>
          <TopNav />
          <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-8 md:px-8">
            {children}
          </main>
          <footer className="border-t border-[var(--color-hairline)] bg-[var(--color-surface)] py-5">
            <div className="mx-auto flex max-w-[1360px] flex-col gap-2 px-4 sm:flex-row sm:items-center sm:justify-between md:px-8">
              <p className="type-body-sm text-[var(--color-muted)]">
                CDC Signal Desk · Cobalt Minimal UI — CDC ActionZone V3 &amp; Non-Repainting Wilder&apos;s RSI
              </p>
              <p className="type-label-md text-[var(--color-muted)] tabular-nums">
                Web-Only Decision Support · SET Tick 16 พ.ย. 2569 · Wilder&apos;s RMA Parity
              </p>
            </div>
          </footer>
        </ThemeProvider>
      </body>
    </html>
  );
}
