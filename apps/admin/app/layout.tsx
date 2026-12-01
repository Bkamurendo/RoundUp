import type { ReactNode } from 'react';
import { appName } from '../lib/app-name';
import './globals.css';

export const metadata = { title: `${appName()} — Ops console`, robots: { index: false } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
