// The two dialogs of the toolbar that carry the heavy parts (React Aria tabs, select and progress): loaded on the first
// press, never with the editor's first load (nfr.md: shared JavaScript of the editor route stays within its row).
import { useEffect, useId, useRef, useState } from 'react';
import { internalHref, parseInternalHref, plainText, safeHref, tidyCredit, type WorkCredit } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { OriginFields, type OriginValues } from '@mish/remote-kit/origin-fields';
import { Button } from '@mish/ui/button';
import { Progress } from '@mish/ui/progress';
import { Tab, TabList, TabPanel, Tabs } from '@mish/ui/tabs';
import { TextField } from '@mish/ui/text-field';
import { LazyDialog } from '@mish/ui/notification';
import { InternalLinkPicker, type ChosenTarget } from '../InternalLinkPicker';
import { escapeText } from './convert';
import { describeFailure, storeImage, UPLOAD_TYPES, type ImageFailure, type UploadedImage } from './images';

/**
 * "Odkaz": a web address checked like the server's whitelist (http, https, mailto, relative; R33, no link preview), or,
 * on the second tab, a chapter, model or quiz of this application written as a relative address (R59, CH-035).
 */
export function LinkDialog({
  href,
  onClose,
  onConfirm,
  onRemove,
}: {
  href: string;
  onClose: () => void;
  onConfirm: (href: string, text?: string) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('chapters');
  const current = parseInternalHref(href);
  const [tab, setTab] = useState<'web' | 'app'>(current ? 'app' : 'web');
  const [value, setValue] = useState(href);
  const [touched, setTouched] = useState(false);
  const [target, setTarget] = useState<ChosenTarget | null>(current ? { ...current, name: '' } : null);
  const valid = safeHref(value) !== null;
  const confirm = () => {
    setTouched(true);
    if (tab === 'app') {
      return target ? { href: internalHref(target), text: target.name || undefined } : null;
    }
    return valid ? { href: value.trim(), text: undefined } : null;
  };
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('editor.link.title')}
      closeLabel={t('editor.link.close')}
      actions={(close) => (
        <>
          {href ? (
            <Button variant="quiet" onPress={() => (onRemove(), close())}>
              {t('editor.link.remove')}
            </Button>
          ) : null}
          <Button variant="secondary" onPress={close}>
            {t('editor.link.cancel')}
          </Button>
          <Button
            onPress={() => {
              const result = confirm();
              if (!result) return;
              onConfirm(result.href, result.text);
              close();
            }}
          >
            {t('editor.link.confirm')}
          </Button>
        </>
      )}
    >
      <Tabs selectedKey={tab} onSelectionChange={(key) => setTab(key as 'web' | 'app')}>
        <TabList aria-label={t('editor.link.tabs.label')}>
          <Tab id="web">{t('editor.link.tabs.web')}</Tab>
          <Tab id="app">{t('editor.link.tabs.app')}</Tab>
        </TabList>
        <TabPanel id="web">
          <TextField
            label={t('editor.link.url')}
            description={t('editor.link.hint')}
            value={value}
            onChange={setValue}
            onBlur={() => setTouched(true)}
            autoFocus
            isRequired
            {...(touched && !valid ? { isInvalid: true, errorMessage: t('editor.link.invalid') } : {})}
          />
        </TabPanel>
        <TabPanel id="app">
          <InternalLinkPicker
            value={target}
            chosenName={target?.name || undefined}
            onChoose={setTarget}
            showRequired={touched && target === null}
          />
        </TabPanel>
      </Tabs>
    </LazyDialog>
  );
}

/** A picture stored on the server and the `blob:` URL the editor shows it by. */
export interface StoredPicture {
  image: UploadedImage;
  url: string;
}

/** What the picture dialog confirms. */
export interface ConfirmedPicture {
  /** The newly uploaded picture; null when an inserted one was edited. */
  stored: StoredPicture | null;
  alt: string;
  caption: string;
  credit: WorkCredit | undefined;
}

type Upload =
  | { state: 'idle' }
  | { state: 'working'; name: string; percent: number }
  | { state: 'done'; name: string; stored: StoredPicture }
  | { state: 'failed'; failure: ImageFailure };

/**
 * "Obrázek" (R33, R58): a PNG, JPEG or WebP is shrunk in the browser (at most 2560 px) and uploaded as soon as it is
 * chosen, with progress and a text for every way it can fail; the node then holds the stored image's id. The text for
 * screen readers is required before it can be inserted.
 */
export function ImageDialog({
  current,
  file: initialFile,
  failureText,
  onClose,
  onConfirm,
}: {
  current: { alt: string; caption: string; credit?: WorkCredit | undefined } | null;
  file: File | undefined;
  failureText: (failure: ImageFailure) => string;
  onClose: () => void;
  onConfirm: (image: ConfirmedPicture) => void;
}) {
  const { t } = useTranslation('chapters');
  const fileId = useId();
  const [upload, setUpload] = useState<Upload>(() =>
    initialFile ? { state: 'working', name: initialFile.name, percent: 0 } : { state: 'idle' },
  );
  const [alt, setAlt] = useState(current?.alt ?? '');
  // The caption is edited as plain text (its inline formatting, if any, is not editable here).
  const [caption, setCaption] = useState(() => plainText(current?.caption ?? ''));
  const [touched, setTouched] = useState(false);
  const [credit, setCredit] = useState<OriginValues>(() => ({
    author: current?.credit?.author ?? '',
    source: current?.credit?.source ?? '',
    license: current?.credit?.license ?? '',
  }));
  // Closed unless the picture has an origin already.
  const [creditOpen] = useState(() => current?.credit !== undefined);
  const controllerRef = useRef<AbortController | null>(null);
  const [lastFile, setLastFile] = useState<File | undefined>(initialFile);
  // #443: "Zkusit znovu" gives way to the progress while the file uploads again (it may take a while), so a press from
  // the keyboard puts the focus at once on the file field, the control of this upload, which stays: it is there when the
  // picture is stored (the line saying so follows it). If the upload fails again and the focus is still there, it goes
  // on to the new "Zkusit znovu". (React Aria's dialog would move a lost focus to its first control.)
  const retryId = useId();
  const parkedRef = useRef(false);
  useEffect(() => {
    if (upload.state === 'working' || !parkedRef.current) return;
    parkedRef.current = false;
    if (upload.state === 'failed' && document.activeElement === document.getElementById(fileId))
      document.getElementById(retryId)?.focus();
  }, [upload.state, fileId, retryId]);
  const urlRef = useRef<{ url: string; consumed: boolean } | null>(null);
  const altMissing = alt.trim() === '';
  const ready = !altMissing && (current !== null || upload.state === 'done');

  /** Shrinks and uploads `file`; the state moves on in the callbacks (never synchronously, so it is safe in an effect). */
  const run = (file: File) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    storeImage(file, {
      signal: controller.signal,
      onProgress: (percent) => setUpload((u) => (u.state === 'working' ? { ...u, percent } : u)),
    }).then(
      (image) => {
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(image.blob);
        urlRef.current = { url, consumed: false };
        setUpload({ state: 'done', name: file.name, stored: { image, url } });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setUpload({ state: 'failed', failure: describeFailure(error) });
      },
    );
  };
  /** The teacher chose another file (or none): the one before is dropped. */
  const start = (file: File | undefined) => {
    setLastFile(file);
    controllerRef.current?.abort();
    if (urlRef.current && !urlRef.current.consumed) URL.revokeObjectURL(urlRef.current.url);
    urlRef.current = null;
    if (!file) return setUpload({ state: 'idle' });
    setUpload({ state: 'working', name: file.name, percent: 0 });
    run(file);
  };
  // A picture pasted or dropped into the text starts uploading when the dialog opens; leaving cancels it.
  useEffect(() => {
    if (initialFile) run(initialFile);
    return () => {
      controllerRef.current?.abort();
      if (urlRef.current && !urlRef.current.consumed) URL.revokeObjectURL(urlRef.current.url);
    };
    // Once, for the file the dialog was opened with.
    // eslint-disable-next-line @eslint-react/exhaustive-deps, react-hooks/exhaustive-deps
  }, []);

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={current ? t('editor.image.editTitle') : t('editor.image.title')}
      closeLabel={t('editor.image.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.image.cancel')}
          </Button>
          <Button
            onPress={() => {
              setTouched(true);
              if (!ready) return;
              const stored = current ? null : upload.state === 'done' ? upload.stored : null;
              if (urlRef.current) urlRef.current.consumed = true;
              onConfirm({ stored, alt: alt.trim(), caption: escapeText(caption.trim()), credit: tidyCredit(credit) });
              close();
            }}
          >
            {current ? t('editor.image.save') : t('editor.image.insert')}
          </Button>
        </>
      )}
    >
      <div className="mish-editor-dialog">
        {current ? null : (
          <div className="mish-editor-file">
            <label htmlFor={fileId}>{t('editor.image.file')}</label>
            <input
              id={fileId}
              type="file"
              accept={UPLOAD_TYPES.join(',')}
              aria-describedby={`${fileId}-hint`}
              onChange={(event) => start(event.currentTarget.files?.[0])}
            />
            <span id={`${fileId}-hint`}>{t('editor.image.fileHint')}</span>
            {upload.state === 'working' ? (
              <Progress
                label={t('editor.image.uploading', { name: upload.name })}
                value={upload.percent}
                announcement={(percent) => t('editor.image.progress', { name: upload.name, percent })}
              />
            ) : null}
            {upload.state === 'done' ? (
              <span role="status">{t('editor.image.done', { name: upload.name })}</span>
            ) : null}
            {upload.state === 'failed' ? (
              <>
                <span role="alert">{failureText(upload.failure)}</span>
                {lastFile ? (
                  <Button
                    variant="secondary"
                    id={retryId}
                    onPress={(event) => {
                      if (event.target === document.activeElement) {
                        document.getElementById(fileId)?.focus();
                        parkedRef.current = true;
                      }
                      start(lastFile);
                    }}
                  >
                    {t('editor.image.retry')}
                  </Button>
                ) : null}
              </>
            ) : null}
            {touched && upload.state === 'idle' ? <span role="alert">{t('editor.image.fileMissing')}</span> : null}
            {touched && upload.state === 'working' ? (
              <span role="alert">{t('editor.image.stillUploading')}</span>
            ) : null}
          </div>
        )}
        <TextField
          label={t('editor.image.alt')}
          description={t('editor.image.altHint')}
          value={alt}
          onChange={setAlt}
          onBlur={() => setTouched(true)}
          isRequired
          maxLength={1000}
          {...(touched && altMissing ? { isInvalid: true, errorMessage: t('editor.image.altMissing') } : {})}
        />
        <TextField label={t('editor.image.caption')} value={caption} onChange={setCaption} />
        <details open={creditOpen}>
          <summary>{t('common:origin.title')}</summary>
          <div className="mish-editor-dialog">
            <OriginFields value={credit} authorHint={t('editor.image.authorHint')} onChange={setCredit} />
          </div>
        </details>
      </div>
    </LazyDialog>
  );
}

/** Deleting a subchapter that has text (CH-060); "Zpět" brings it back. */
export function DeletePartDialog({
  name,
  onClose,
  onConfirm,
}: {
  name: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('chapters');
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('editor.parts.delete.title')}
      closeLabel={t('editor.parts.delete.cancel')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.parts.delete.cancel')}
          </Button>
          <Button
            onPress={() => {
              onConfirm();
              close();
            }}
          >
            {t('editor.parts.delete.confirm')}
          </Button>
        </>
      )}
    >
      <p>{t('editor.parts.delete.text', { name })}</p>
    </LazyDialog>
  );
}
