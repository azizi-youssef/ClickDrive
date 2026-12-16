'use client';

import { ErrorView } from '@/components/shared/ErrorView';

export default function SiteStaticError(props: { error: unknown; retry: () => void }) {
  return <ErrorView {...props} />;
}
