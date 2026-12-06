import type { Metadata } from 'next';
import { adminRentalMessages } from '@/features/booking/presentation/i18n/rental-pt-br';
import { AdminRentalOffersPage } from '@/features/booking/presentation/rental-pages';

export const metadata: Metadata = {
  title: adminRentalMessages.metadataTitle,
  robots: { index: false, follow: false },
};

export default async function Page() {
  return <AdminRentalOffersPage />;
}
