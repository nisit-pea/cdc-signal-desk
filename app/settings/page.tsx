import { getSettings } from '@/lib/data-service';
import { RiskSettingsClient } from '@/components/RiskSettingsClient';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const res = await getSettings();
  return <RiskSettingsClient initialSettings={res.settings} dataSource={res.source} />;
}
