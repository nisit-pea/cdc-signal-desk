import { notFound } from 'next/navigation';
import { getStockDeepDive } from '@/lib/data-service';
import { StockDeepDiveClient } from '@/components/StockDeepDiveClient';

export const dynamic = 'force-dynamic';

export default async function StockDeepDivePage({
  params,
}: {
  params: Promise<{ symbol: string }>;
}) {
  const { symbol } = await params;
  const data = await getStockDeepDive(symbol);
  if (!data) notFound();
  return <StockDeepDiveClient data={data} />;
}
