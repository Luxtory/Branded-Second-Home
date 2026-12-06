import type { Metadata } from 'next';
import { adminRentalMessages } from '@/features/booking/presentation/i18n/rental-pt-br';
import { AdminRentalOfferPage } from '@/features/booking/presentation/rental-pages';

export const metadata: Metadata = {
  title: adminRentalMessages.metadataTitle,
  robots: { index: false, follow: false },
};

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ offerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { offerId } = await params;
  return <AdminRentalOfferPage offerId={offerId} searchParams={await searchParams} />;
}
