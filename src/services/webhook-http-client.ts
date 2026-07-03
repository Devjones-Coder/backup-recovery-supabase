export interface WebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface WebhookResponse {
  status: number;
  body: string;
}

export interface WebhookHttpClient {
  post(request: WebhookRequest): Promise<WebhookResponse>;
}

export class FetchWebhookHttpClient implements WebhookHttpClient {
  public async post(request: WebhookRequest): Promise<WebhookResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);

    try {
      const response = await fetch(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: controller.signal
      });

      return {
        status: response.status,
        body: await response.text()
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
