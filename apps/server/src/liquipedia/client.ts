const API = 'https://liquipedia.net/dota2/api.php';
// Liquipedia's API terms: one request per 2 s, one action=parse per 30 s. We stay a little under.
const MIN_GAP = 2_200;
const MIN_PARSE_GAP = 31_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface WikiPage {
  /** Canonical title with underscores. */
  page: string;
  wikitext: string;
}

export class LiquipediaClient {
  private chain: Promise<unknown> = Promise.resolve();
  private lastRequest = 0;
  private lastParse = 0;

  constructor(
    private userAgent: string,
    private fetchImpl: typeof fetch = fetch,
    private gaps = { any: MIN_GAP, parse: MIN_PARSE_GAP },
  ) {}

  /** Requests run one at a time, in order, with the required gaps between them. */
  private schedule<T>(parse: boolean, run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const wait = Math.max(this.lastRequest + this.gaps.any, parse ? this.lastParse + this.gaps.parse : 0) - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await run();
      } finally {
        this.lastRequest = Date.now();
        if (parse) this.lastParse = this.lastRequest;
      }
    });
    this.chain = next.catch(() => {});
    return next;
  }

  private async call(params: Record<string, string>): Promise<unknown> {
    const url = `${API}?${new URLSearchParams({ ...params, format: 'json', formatversion: '2' })}`;
    const res = await this.fetchImpl(url, {
      // fetch negotiates gzip itself, which the terms also require.
      headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`Liquipedia answered ${res.status}`);
    const body = (await res.json()) as { error?: { info?: string } };
    if (body.error) throw new Error(`Liquipedia: ${body.error.info ?? 'error'}`);
    return body;
  }

  /** Rendered HTML of one page through action=parse. */
  async html(page: string): Promise<string> {
    const body = (await this.schedule(true, () => this.call({ action: 'parse', page, prop: 'text' }))) as { parse?: { text?: string } };
    if (typeof body.parse?.text !== 'string') throw new Error('Liquipedia: unexpected parse response');
    return body.parse.text;
  }

  /** Wikitext of up to 50 pages in one request. Returns found pages keyed by the requested title. */
  async wikitext(pages: string[]): Promise<Map<string, WikiPage>> {
    const out = new Map<string, WikiPage>();
    if (!pages.length) return out;
    const body = (await this.schedule(false, () =>
      this.call({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', redirects: '1', titles: pages.slice(0, 50).join('|') }),
    )) as {
      query?: {
        normalized?: { from: string; to: string }[];
        redirects?: { from: string; to: string }[];
        pages?: { title: string; missing?: boolean; revisions?: { slots?: { main?: { content?: string } } }[] }[];
      };
    };
    const byTitle = new Map<string, WikiPage>();
    for (const p of body.query?.pages ?? []) {
      const wikitext = p.revisions?.[0]?.slots?.main?.content;
      if (!p.missing && typeof wikitext === 'string') byTitle.set(p.title, { page: p.title.replace(/ /g, '_'), wikitext });
    }
    const step = (list: { from: string; to: string }[] | undefined, title: string) => list?.find((x) => x.from === title)?.to ?? title;
    for (const requested of pages) {
      const found = byTitle.get(step(body.query?.redirects, step(body.query?.normalized, requested)));
      if (found) out.set(requested, found);
    }
    return out;
  }
}
