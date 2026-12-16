'use client';

import { ErrorView } from '@/components/shared/ErrorView';

export default function AppError(props: { error: unknown; retry: () => void }) {
  return <ErrorView {...props} />;
}
