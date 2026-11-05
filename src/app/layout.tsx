import './globals.css';

import type { Metadata, Viewport } from 'next';
import type { JSX, ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Cloud TG — место для важного',
  description:
    'Личный диск для резервных копий в вашем Telegram. Большие файлы, продолжение загрузки и проверка целостности.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#f7f9fc' };

export default function RootLayout({ children }: { readonly children: ReactNode }): JSX.Element {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
