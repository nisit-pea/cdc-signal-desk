import { getDashboardData } from '@/lib/data-service';
import { BriefingClient } from '@/components/BriefingClient';

export const dynamic = 'force-dynamic';

export default async function BriefingPage() {
    const data = await getDashboardData();
    return <BriefingClient initialDashboard={data} />;
}
