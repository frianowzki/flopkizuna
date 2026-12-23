export const metadata = {
  title: 'FLOP Desk',
  description: 'Client-side bulk FLOP transfer desk: import wallets, compare files, plan, review, execute.',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="dark">
      <body>{children}</body>
    </html>
  );
}
