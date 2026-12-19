export interface BrowserSession {
  open(): Promise<void>;
  close(): Promise<void>;
  navigate(url: string, ready: (html: string) => boolean): Promise<string>;
  asset(url: string): Promise<Uint8Array>;
}
