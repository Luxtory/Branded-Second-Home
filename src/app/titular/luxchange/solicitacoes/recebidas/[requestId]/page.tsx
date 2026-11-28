import type { Metadata } from 'next';
import { requestMessages } from '@/features/luxchange/presentation/i18n/request-pt-br';
import { TitularReceivedRequestPage } from '@/features/luxchange/presentation/request-pages';

export const metadata: Metadata = {
  title: requestMessages.metadataTitle,
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = await params;
  return <TitularReceivedRequestPage requestId={requestId} />;
}
