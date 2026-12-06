import type { Metadata } from 'next';
import { rentalMessages } from '@/features/booking/presentation/i18n/rental-pt-br';
import { TitularRentalReviewPage } from '@/features/booking/presentation/rental-pages';

export const metadata: Metadata = {
  title: rentalMessages.review,
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <TitularRentalReviewPage searchParams={await searchParams} />;
}
