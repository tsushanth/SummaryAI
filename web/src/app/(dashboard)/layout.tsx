import { Sidebar } from '@/components/layout/Sidebar';
import { ActivationSession } from '@/components/ActivationSession';
import { OutreachAttributionSender } from '@/components/OutreachAttribution';
import AppAnalytics from '@/components/analytics/AppAnalytics';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-screen flex-col bg-background md:flex-row">
      <ActivationSession />
      <OutreachAttributionSender />
      <AppAnalytics />
      <Sidebar />
      <main id="main" className="min-w-0 flex-1 overflow-auto">{children}</main>
    </div>
  );
}
