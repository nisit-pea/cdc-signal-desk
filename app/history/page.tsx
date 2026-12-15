import { getSettings, getSignalsHistory } from '@/lib/data-service';
import { HistoryClient } from '@/components/HistoryClient';

export const dynamic = 'force-dynamic';

export default async function HistoryPage() {
  const [history, settingsRes] = await Promise.all([
    getSignalsHistory(),
    getSettings(),
  ]);
  return (
    <HistoryClient
      initialLogs={history.logs}
      initialSettings={settingsRes.settings}
      dataSource={history.source}
    />
  );
}
