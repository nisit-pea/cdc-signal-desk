import { getWatchlistStates } from '@/lib/data-service';
import { WatchlistClient } from '@/components/WatchlistClient';

export const dynamic = 'force-dynamic';

export default async function WatchlistPage({
  searchParams,
}: {
  searchParams: Promise<{ zone?: string; signal?: string }>;
}) {
  const [data, params] = await Promise.all([getWatchlistStates(), searchParams]);
  return (
    <WatchlistClient
      initialItems={data.items}
      dataSource={data.source}
      initialZone={params.zone ?? 'ALL'}
      initialSignal={params.signal ?? 'ALL'}
    />
  );
}
