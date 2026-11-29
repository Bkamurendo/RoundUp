import type { ReactNode } from 'react';
import { appName } from '../lib/app-name';

export const metadata = { title: `${appName()} — Ops console` };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: 0, padding: 24 }}>
        {children}
      </body>
    </html>
  );
}
