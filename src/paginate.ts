type PageInit = { limit?: number; offset?: bigint; token?: string };

type ListRequest = { query?: { page?: PageInit } };

type ListResponse<I> = {
  items: I[];
  result?: { page?: { total?: bigint; nextToken?: string } };
};

const MAX_OFFSET = 10000n;

/**
 * Iterates over every item of a list. Offset lists (the response has page.total) advance by offset;
 * keyset lists (audit, ledger, delivery logs) follow page.nextToken.
 */
export async function* paginate<Q extends ListRequest, I>(
  list: (request: Q) => Promise<ListResponse<I>>,
  request: Q,
): AsyncGenerator<I, void, undefined> {
  let page: PageInit = { ...request.query?.page };
  for (;;) {
    const response = await list({ ...request, query: { ...request.query, page } } as Q);
    for (const item of response.items) {
      yield item;
    }
    const info = response.result?.page;
    if (info?.total !== undefined) {
      const next = (page.offset ?? 0n) + BigInt(response.items.length);
      if (response.items.length === 0 || next >= info.total || next > MAX_OFFSET) {
        return;
      }
      page = { ...page, offset: next };
    } else {
      if (!info?.nextToken) {
        return;
      }
      page = { ...page, token: info.nextToken };
    }
  }
}
