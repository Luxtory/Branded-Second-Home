import type { Metadata } from 'next';
import { luxplusMessages } from '@/features/booking/presentation/i18n/luxplus-pt-br';
import { TitularLuxplusPage } from '@/features/booking/presentation/luxplus-pages';

export const metadata: Metadata = {
  title: luxplusMessages.title,
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <TitularLuxplusPage searchParams={await searchParams} />;
}
