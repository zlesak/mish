import { StrictMode, Suspense } from 'react';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider, useTranslation, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { ToastRegion } from '@mish/ui/toast';
import { App } from './App';
import { SessionExpiredDialog } from './auth/SessionExpiredDialog';
import { SignOutDialog } from './auth/SignOutDialog';
import { AppError } from './AppError';
import { ErrorBoundary } from './ErrorBoundary';
import { MissingTexts } from './errors/MissingTexts';
import { OutsideLinkGuard } from './links/OutsideLinkGuard';

function Toasts() {
  const { t } = useTranslation('shell');
  return <ToastRegion label={t('toast.region')} closeLabel={t('toast.close')} />;
}

/**
 * Providers of the whole page, once: one QueryClient (DS-01), the one i18n instance (MF-01), React Aria's locale from
 * it (#491: the app language, not the browser's) and the one ToastRegion, where a remote's showToast() lands
 * (@mish/ui/toast is a shell-provided singleton).
 */
export function Root({ i18n, queryClient }: { i18n: I18n; queryClient: QueryClient }) {
  return (
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <AppLocaleProvider>
          <QueryClientProvider client={queryClient}>
            {/* Outside the page's boundaries: it has to show whatever of the page is missing its texts. */}
            <MissingTexts i18n={i18n} />
            {/* Nothing the shell renders may blank the page: the last-resort boundary keeps a message and a way home. */}
            <ErrorBoundary name="shell" fallback={(error, code) => <AppError error={error} code={code} />}>
              <BrowserRouter>
                <Suspense fallback={null}>
                  <App />
                </Suspense>
              </BrowserRouter>
            </ErrorBoundary>
            <Toasts />
            {/* Outside the router and the page: a re-login never unmounts what the user is working on. */}
            <SessionExpiredDialog />
            <SignOutDialog />
            {/* NAV-031: over whatever is shown, also a dialog or a preview. */}
            <OutsideLinkGuard />
          </QueryClientProvider>
        </AppLocaleProvider>
      </I18nextProvider>
    </StrictMode>
  );
}
