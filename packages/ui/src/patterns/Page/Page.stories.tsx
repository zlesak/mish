import type { Meta, StoryObj } from '@storybook/react';
import { footerProps, headerProps, paginationLabels } from '../../../.storybook/fixtures';
import { pseudoProps } from '../../../.storybook/pseudo';
import { Button } from '../../primitives/Button/Button';
import { EmptyState } from '../../primitives/EmptyState/EmptyState';
import { Notification } from '../../primitives/Notification/Notification';
import { Pagination } from '../../primitives/Pagination/Pagination';
import { Skeleton } from '../../primitives/Skeleton/Skeleton';
import { StatusBadge } from '../../primitives/StatusBadge/StatusBadge';
import { TextField } from '../../primitives/TextField/TextField';
import { AppFooter } from '../AppFooter/AppFooter';
import { AppHeader } from '../AppHeader/AppHeader';
import { Page } from './Page';
import styles from './Page.stories.module.css';

interface PageStoryArgs {
  state: 'list' | 'loading' | 'empty' | 'error';
  texts: typeof texts;
}

const texts = {
  siteName: 'MISH',
  title: 'Kapitoly',
  newChapter: 'Nová kapitola',
  search: 'Hledat výraz',
  searchPlaceholder: 'např. femur',
  rows: [
    {
      id: '1',
      title: 'Osteologie dolní končetiny',
      meta: 'Autor: alice · Upraveno 26. 11. 2026',
      status: 'Publikováno',
    },
    { id: '2', title: 'Kloubní spojení pánve', meta: 'Autor: alice · Upraveno 24. 11. 2026', status: 'Koncept' },
    { id: '3', title: 'Svaly stehna', meta: 'Autor: bob · Upraveno 2. 11. 2026', status: 'Publikováno' },
  ],
  loading: 'Načítání kapitol',
  emptyTitle: 'Zatím tu nejsou žádné kapitoly',
  emptyDescription: 'Vytvořte první kapitolu; po publikování ji uvidí studenti.',
  errorTitle: 'Kapitoly se nepodařilo načíst',
  errorBody: 'Zkuste stránku načíst znovu.',
  header: headerProps,
  footer: footerProps,
  pagination: paginationLabels,
};

const meta = {
  title: 'Patterns/Page',
  args: { state: 'list', texts },
  argTypes: { state: { control: 'inline-radio', options: ['list', 'loading', 'empty', 'error'] } },
  parameters: { layout: 'fullscreen' },
  render: ({ state, texts: t }) => (
    <Page
      title={t.title}
      siteName={t.siteName}
      header={<AppHeader {...t.header} />}
      footer={<AppFooter {...t.footer} />}
      headerActions={<Button variant="accent">{t.newChapter}</Button>}
    >
      <div className={styles.toolbar}>
        <TextField label={t.search} placeholder={t.searchPlaceholder} type="search" />
      </div>
      {state === 'loading' ? <Skeleton label={t.loading} /> : null}
      {state === 'empty' ? <EmptyState title={t.emptyTitle} description={t.emptyDescription} /> : null}
      {state === 'error' ? (
        <Notification tone="danger" title={t.errorTitle}>
          {t.errorBody}
        </Notification>
      ) : null}
      {state === 'list' ? (
        <>
          <ul className={styles.list}>
            {t.rows.map((row) => (
              <li key={row.id} className={styles.row}>
                <h2 className={styles.rowTitle}>
                  <a href={`#chapter-${row.id}`}>{row.title}</a>
                </h2>
                <p className={styles.rowMeta}>{row.meta}</p>
                <StatusBadge tone={row.id === '2' ? 'neutral' : 'success'} label={row.status} />
              </li>
            ))}
          </ul>
          <Pagination page={2} pageCount={8} labels={t.pagination} hrefForPage={(p) => `?page=${p}`} />
        </>
      ) : null}
    </Page>
  ),
} satisfies Meta<PageStoryArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {};
export const Loading: Story = { args: { state: 'loading' } };
export const Empty: Story = { args: { state: 'empty' } };
export const LoadError: Story = { args: { state: 'error' } };

/** While the code of a page loads (#667): the header stays, the h1 is read only and the content is a skeleton. */
export const Pending: Story = {
  render: ({ texts: t }) => (
    <Page
      title={t.loading}
      siteName={t.siteName}
      header={<AppHeader {...t.header} />}
      footer={<AppFooter {...t.footer} />}
      titleHidden
    >
      <Skeleton label={t.loading} />
    </Page>
  ),
};

/**
 * A screen with a scene (#659): the content runs from edge to edge; from 64rem the header stays at the top. The block
 * stands in for the scene.
 */
export const Scene: Story = {
  render: ({ texts: t }) => (
    <Page
      title={t.title}
      siteName={t.siteName}
      header={<AppHeader {...t.header} />}
      footer={<AppFooter {...t.footer} />}
      scene
    >
      <div className={styles.scene}>
        <p className={styles.sceneText}>{t.emptyDescription}</p>
      </div>
    </Page>
  ),
};

/** Pseudo-locale (FE-06, #109): every text from props is accented and ~40 % longer; nothing may stay Czech. */
export const PseudoLocale: Story = { args: { texts: pseudoProps(texts) }, globals: { locale: 'pseudo' } };

/** 320 CSS px (WCAG 1.4.10 reflow): no horizontal scrolling. The visual test renders it at 320 px. */
export const Mobile320: Story = { tags: ['viewport-320'] };
export const PseudoLocaleMobile320: Story = { ...PseudoLocale, tags: ['viewport-320'] };
