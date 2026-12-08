import type { Amount, User } from './types';

export type DiscountEntryType = 'AMOUNT' | 'PERCENT';

export function discountLimitAmount(user: Pick<User, 'role' | 'discount_limit_type' | 'discount_limit_value' | 'discount_limit_percent'>, subtotal: number): number {
  if (user.role === 'OWNER') return Math.max(0, subtotal);
  const value = Number(user.discount_limit_value ?? user.discount_limit_percent ?? 0);
  if ((user.discount_limit_type ?? 'PERCENT') === 'AMOUNT') return Math.max(0, value);
  return Math.max(0, Math.round(subtotal * value) / 100);
}

export function discountInputMaximum(
  user: Pick<User, 'role' | 'discount_limit_type' | 'discount_limit_value' | 'discount_limit_percent'>,
  subtotal: number,
  entryType: DiscountEntryType,
  existingDiscount = 0,
): number {
  const cap = Math.max(discountLimitAmount(user, subtotal), existingDiscount);
  if (entryType === 'AMOUNT') return Math.min(Math.max(0, subtotal), cap);
  if (subtotal <= 0) return 0;
  return Math.min(100, Math.round(cap / subtotal * 10000) / 100);
}

export function discountLimitText(user: Pick<User, 'role' | 'discount_limit_type' | 'discount_limit_value' | 'discount_limit_percent'>): string {
  if (user.role === 'OWNER') return 'No limit';
  const type = user.discount_limit_type ?? 'PERCENT';
  const value: Amount = user.discount_limit_value ?? user.discount_limit_percent ?? 0;
  return type === 'AMOUNT' ? `₹${Number(value).toLocaleString('en-IN')} per bill` : `${Number(value)}% of item subtotal`;
}
