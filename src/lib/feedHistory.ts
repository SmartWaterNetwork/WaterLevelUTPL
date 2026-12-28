import { ThingSpeakFeed } from '../types';
import { thingSpeakDateTime } from '../utils/format';

/** ThingSpeak's ceiling per call. Past it, it silently keeps only the newest. */
export const PAGE_LIMIT = 8000;
/** 5760 readings at one every 30 s: comfortably under PAGE_LIMIT. */
const CHUNK_MS = 2 * 24 * 3_600_000;
const CONCURRENCY = 5;

export type FetchPage = (query: {
  start: string;
  end: string;
  results: number;
}) => Promise<ThingSpeakFeed[]>;

/** One chunk, paging backwards for as long as ThingSpeak returns a full page. */
async function fetchChunk(fetchPage: FetchPage, startMs: number, endMs: number) {
  const pages: ThingSpeakFeed[][] = [];
  let end = endMs;
  for (;;) {
    const page = await fetchPage({
      start: thingSpeakDateTime(new Date(startMs)),
      end: thingSpeakDateTime(new Date(end)),
      results: PAGE_LIMIT,
    });
    pages.unshift(page);
    if (page.length < PAGE_LIMIT) break;
    const oldest = Date.parse(page[0].created_at);
    if (!(oldest < end) || oldest <= startMs) break;
    end = oldest;
  }
  return pages.flat();
}

/**
 * Every reading between two instants, however many calls that takes.
 *
 * Chunks go out a few at a time; their shared edges come back twice, so
 * entries are deduplicated by id.
 */
export async function fetchFeedRange(
  fetchPage: FetchPage,
  startMs: number,
  endMs: number
): Promise<ThingSpeakFeed[]> {
  const chunks: [number, number][] = [];
  for (let s = startMs; s < endMs; s += CHUNK_MS) chunks.push([s, Math.min(s + CHUNK_MS, endMs)]);

  const results: ThingSpeakFeed[][] = new Array(chunks.length);
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const i = next++;
      results[i] = await fetchChunk(fetchPage, chunks[i][0], chunks[i][1]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));

  const byId = new Map<number, ThingSpeakFeed>();
  results.forEach((feeds) => feeds.forEach((f) => byId.set(f.entry_id, f)));
  return [...byId.values()];
}
