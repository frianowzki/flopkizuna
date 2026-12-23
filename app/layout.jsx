export const metadata = {
  title: 'FLOPKIZUNA — Bulk Transfer Desk',
  description: 'Client-side bulk FLOP transfer desk: import wallets, plan, review, execute.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="dark">
      <body>{children}</body>
    </html>
  );
}
