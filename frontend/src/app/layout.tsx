import type { Metadata } from 'next';
import { Shell } from '@/components/Shell';
import { AppProvider } from '@/lib/app-context';
import './globals.css';

export const metadata: Metadata = {
  title: 'LabX',
  description:
    'LabX: Create Amazing Things Together. Collaborative Python development and scientific computing platform',
  icons: { icon: '/favicon.svg' },
};

// Applies the saved theme before first paint (no flash of the wrong theme)
const themeScript = `try{var t=localStorage.getItem('pylab-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <AppProvider>
          <Shell>{children}</Shell>
        </AppProvider>
      </body>
    </html>
  );
}
