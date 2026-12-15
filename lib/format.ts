export function formatPrice(value: number, currency: 'THB' | 'USD'): string {
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency === 'THB' ? `฿${formatted}` : `$${formatted}`;
}

export function formatIndexPoints(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatNumber(value: number, decimals = 2): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatInteger(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatSignedPct(value: number, decimals = 2): string {
  const sign = value >= 0 ? '+' : '-';
  return `${sign}${Math.abs(value).toFixed(decimals)}%`;
}

export function formatCurrencyAmount(value: number, currency: 'THB' | 'USD'): string {
  const formatted = Math.round(value).toLocaleString('en-US');
  return currency === 'THB' ? `฿${formatted}` : `$${formatted}`;
}

export function formatCompactCurrency(value: number, currency: 'THB' | 'USD'): string {
  const sym = currency === 'THB' ? '฿' : '$';
  if (Math.abs(value) >= 1_000_000) {
    return `${sym}${(value / 1_000_000).toFixed(2)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${sym}${(value / 1_000).toFixed(1)}K`;
  }
  return `${sym}${value.toFixed(0)}`;
}
