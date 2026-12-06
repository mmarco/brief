/** Test helpers for the decision clients: a fake `fetch` that records each request. */
export interface RecordedRequest {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  redirect: RequestInit['redirect'];
}

export function fakeDecisionApi(respond: () => Response): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    requests.push({
      url,
      method: init?.method,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
      redirect: init?.redirect,
    });
    return respond();
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

/** An error response that records whether its body was read as text, JSON or bytes. */
export function unreadErrorResponse(
  status: number,
  headers: Record<string, string> = {},
): { response: Response; wasRead: () => boolean } {
  let read = false;
  const response = new Response('{"error":{"message":"echo"}}', { status, headers });
  for (const method of ['text', 'json', 'arrayBuffer', 'blob'] as const) {
    const original = response[method].bind(response);
    Object.defineProperty(response, method, {
      value: () => {
        read = true;
        return original();
      },
    });
  }
  return { response, wasRead: () => read };
}
