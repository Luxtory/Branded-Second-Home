import type { Metadata } from 'next';
import { luxplusMessages } from '@/features/booking/presentation/i18n/luxplus-pt-br';
import { TitularLuxplusReviewPage } from '@/features/booking/presentation/luxplus-pages';

export const metadata: Metadata = {
  title: luxplusMessages.review,
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <TitularLuxplusReviewPage searchParams={await searchParams} />;
}
