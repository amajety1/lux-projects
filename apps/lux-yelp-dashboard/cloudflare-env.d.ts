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
    GOOGLE_ADS_CLIENT_ID?: string;
    GOOGLE_ADS_CLIENT_SECRET?: string;
    GOOGLE_ADS_REFRESH_TOKEN?: string;
    GOOGLE_ADS_CUSTOMER_ID?: string;
  }
}
