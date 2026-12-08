declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    INBOX_EVENTS?: {
      idFromName(name: string): DurableObjectId;
      get(id: DurableObjectId): {fetch(request: Request): Promise<Response>};
    };
    YELP_REPLY_MODE?: string;
    YELP_INBOUND_CONNECTED?: string;
    APP_ORIGIN?: string;
  }
}
