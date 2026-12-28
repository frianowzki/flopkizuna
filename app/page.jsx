import { redirect } from 'next/navigation';

// The root now serves the flooping interface (static, /index.html in public).
// The bulk FLOP Desk (import/compare/plan/review/execute) lives at /desk.
export default function Page() {
  redirect('/index.html');
}
