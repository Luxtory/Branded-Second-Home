import type { Metadata } from 'next';
import { TitularDirectReviewPage } from '@/features/luxchange/presentation/direct-pages';
import { directMessages } from '@/features/luxchange/presentation/i18n/direct-pt-br';

export const metadata: Metadata = {
  title: directMessages.review,
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <TitularDirectReviewPage searchParams={await searchParams} />;
}
