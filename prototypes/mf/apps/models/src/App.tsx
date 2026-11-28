import { lazy, Suspense, useEffect } from 'react';
import { Link, Route, Routes, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, useUi } from '@mish/ui';
import { modelsQuery } from './api';
import { probe } from './probe';

// VO-02: the viewer (and three) load only on the detail route.
const ModelViewer = lazy(() => import('@mish/3d-viewer'));

function ModelList() {
  const { data, isPending, isError } = useQuery(modelsQuery);
  return (
    <>
      <h1>Modely</h1>
      {isPending && <p role="status">Načítám modely…</p>}
      {isError && <p role="alert">Modely se nepodařilo načíst.</p>}
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 'var(--mish-space-3)' }}>
        {data?.map((m) => (
          <li key={m.id}>
            <Card title={m.name}>
              <p>{m.description}</p>
              <Link to={m.id}>Otevřít model {m.name}</Link>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}

function ModelDetail() {
  const { id } = useParams();
  const { t } = useUi();
  const { data: model, isPending } = useQuery({ ...modelsQuery, select: (all) => all.find((m) => m.id === id) });
  if (isPending) return <p role="status">Načítám model…</p>;
  if (!model) return <h1>Model nenalezen</h1>;
  return (
    <>
      <p>
        <Link to="..">← Zpět na modely</Link>
      </p>
      <h1>{model.name}</h1>
      <p>{model.description}</p>
      <Suspense fallback={<p role="status">{t('viewer.loading')}</p>}>
        <ModelViewer
          source={model.source}
          label={`3D model: ${model.name}`}
          caption="Tažením otočíte, kolečkem přiblížíte."
          loadingText={t('viewer.loading')}
          errorText={t('viewer.error')}
        />
      </Suspense>
    </>
  );
}

export default function ModelsApp() {
  const queryClient = useQueryClient();
  const ui = useUi();
  useEffect(() => probe('models', { queryClient, ui }), [queryClient, ui]);
  return (
    <Routes>
      <Route index element={<ModelList />} />
      <Route path=":id" element={<ModelDetail />} />
    </Routes>
  );
}
