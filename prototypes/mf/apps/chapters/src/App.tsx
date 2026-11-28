import { lazy, Suspense, useEffect } from 'react';
import { Link, Route, Routes, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, useUi } from '@mish/ui';
import { chaptersQuery, modelsQuery } from './api';
import { probe } from './probe';

const ModelViewer = lazy(() => import('@mish/3d-viewer'));

function ChapterList() {
  const { data, isPending } = useQuery(chaptersQuery);
  return (
    <>
      <h1>Kapitoly</h1>
      {isPending && <p role="status">Načítám kapitoly…</p>}
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 'var(--mish-space-3)' }}>
        {data?.map((c) => (
          <li key={c.id}>
            <Card title={c.title}>
              <Link to={c.id}>Číst kapitolu {c.title}</Link>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}

function ChapterDetail() {
  const { id } = useParams();
  const { t } = useUi();
  const chapter = useQuery({ ...chaptersQuery, select: (all) => all.find((c) => c.id === id) });
  const model = useQuery({
    ...modelsQuery,
    select: (all) => all.find((m) => m.id === chapter.data?.modelId),
    enabled: !!chapter.data,
  });
  if (chapter.isPending) return <p role="status">Načítám kapitolu…</p>;
  if (!chapter.data) return <h1>Kapitola nenalezena</h1>;
  return (
    <article>
      <p>
        <Link to="..">← Zpět na kapitoly</Link>
      </p>
      <h1>{chapter.data.title}</h1>
      {chapter.data.paragraphs.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
      {model.data && (
        <Suspense fallback={<p role="status">{t('viewer.loading')}</p>}>
          <ModelViewer
            source={model.data.source}
            label={`3D model: ${model.data.name}`}
            caption={model.data.name}
            loadingText={t('viewer.loading')}
            errorText={t('viewer.error')}
          />
        </Suspense>
      )}
    </article>
  );
}

export default function ChaptersApp() {
  const queryClient = useQueryClient();
  const ui = useUi();
  useEffect(() => probe('chapters', { queryClient, ui }), [queryClient, ui]);
  return (
    <Routes>
      <Route index element={<ChapterList />} />
      <Route path=":id" element={<ChapterDetail />} />
    </Routes>
  );
}
