import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'FoodSplit — Split the bill, not the fun',
  description: 'Share a link, track who ordered what, and split the bill fairly with tax and service charge.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-gradient-to-br from-orange-50 via-white to-amber-50">
        {children}
      </body>
    </html>
  );
}
