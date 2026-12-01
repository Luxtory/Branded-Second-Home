import type { Metadata } from 'next';
import { TitularDirectPage } from '@/features/luxchange/presentation/direct-pages';
import { directMessages } from '@/features/luxchange/presentation/i18n/direct-pt-br';

export const metadata: Metadata = {
  title: directMessages.title,
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <TitularDirectPage searchParams={await searchParams} />;
}
