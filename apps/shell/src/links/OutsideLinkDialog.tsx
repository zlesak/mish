import { useEffect } from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Dialog } from '@mish/ui/dialog';
import { outsideLinks, type OutsideLink } from './outsideLinks';
import styles from './OutsideLinkDialog.module.css';

/** The whole address as text, the host (as the browser reads it: a non-ASCII one as punycode) emphasised. */
function Address({ url }: { url: URL }) {
  const user = url.username || url.password;
  const start = `${url.protocol}//${user ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''}`;
  return (
    <p className={styles.address} dir="ltr">
      {start}
      <strong>{url.host}</strong>
      {url.href.slice(start.length + url.host.length)}
    </p>
  );
}

export function OutsideLinkDialog({ link }: { link: OutsideLink }) {
  const { t } = useTranslation('shell');
  // A full screen (the model's) shows only its own element: the question would stand unseen behind it.
  useEffect(() => {
    // eslint-disable-next-line mish/no-dropped-rejection -- refused when full screen has already ended
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  const stay = () => {
    outsideLinks.clear();
    // After the dialog is gone, which holds the focus until then; Safari does not focus what is pressed.
    setTimeout(() => link.anchor.focus());
  };
  const open = () => {
    // Within the press of the button, so no pop-up blocker stops it.
    window.open(link.url.href, '_blank', 'noopener,noreferrer');
    stay();
  };
  return (
    <Dialog
      isOpen
      described
      title={t('outsideLink.title')}
      closeLabel={t('session.close')}
      onOpenChange={(isOpen) => {
        if (!isOpen) stay();
      }}
      actions={() => (
        <>
          <Button variant="secondary" onPress={stay}>
            {t('outsideLink.stay')}
          </Button>
          <Button onPress={open}>{t('outsideLink.open')}</Button>
        </>
      )}
    >
      <span className={styles.picture} aria-hidden="true">
        <ExternalLink className={styles.icon} strokeWidth={1.5} focusable="false" />
      </span>
      <p className={styles.text}>{t('outsideLink.text')}</p>
      <Address url={link.url} />
    </Dialog>
  );
}
