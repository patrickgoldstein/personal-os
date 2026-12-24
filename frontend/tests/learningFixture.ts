import type { APIRequestContext } from '@playwright/test';

export async function ensureLearningFixture(request: APIRequestContext): Promise<number> {
  const paths = await (await request.get('/api/learning/paths')).json();
  const existing = paths.find((p: { title: string }) => p.title === 'Synthetic learning fixtures');
  if (existing) return existing.id;
  const created = await (await request.post('/api/learning/paths', { data: { title: 'Synthetic learning fixtures', daily_minutes: 60 } })).json();
  let prerequisite = 0;
  for (const task of [
    { title: 'Makemore synthetic introduction', kind: 'Video', url: 'https://www.youtube.com/watch?v=VMj-3S1tku0' },
    { title: 'Build GPT from scratch', kind: 'Video', url: 'https://www.youtube.com/watch?v=kCc8FmEb1nY' },
    { title: 'Build the GPT Tokenizer', kind: 'Video', url: 'https://www.youtube.com/watch?v=zduSFxRajkE' },
    { title: 'Understanding Deep Learning', kind: 'Book', url: 'https://example.com/book' },
  ]) {
    const result = await request.post(`/api/learning/paths/${created.id}/tasks`, { data: { ...task, estimate: 60, dependencies: task.title === 'Build the GPT Tokenizer' ? [prerequisite] : [] } });
    if (!result.ok()) throw new Error(await result.text());
    const item = await result.json();
    if (task.title === 'Build GPT from scratch') prerequisite = item.id;
  }
  return created.id;
}
