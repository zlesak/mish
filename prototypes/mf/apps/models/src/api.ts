// Mock API (static JSON in the release). Stand-in for @mish/api-client; the backend module is out of scope.
import type { ModelSource } from '@mish/3d-viewer';

export interface ModelDto {
  id: string;
  name: string;
  description: string;
  source: ModelSource;
}
export interface ChapterDto {
  id: string;
  title: string;
  modelId: string;
  paragraphs: string[];
}
const get = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json() as Promise<T>;
};
// Same query keys in every remote: with one shared QueryClient the second remote reads the first one's cache.
export const modelsQuery = { queryKey: ['models'], queryFn: () => get<ModelDto[]>('/mock-api/models.json') };
export const chaptersQuery = { queryKey: ['chapters'], queryFn: () => get<ChapterDto[]>('/mock-api/chapters.json') };
