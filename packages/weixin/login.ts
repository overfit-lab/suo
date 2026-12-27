import QRCode from "qrcode";
import type { WeixinLoginStatus } from "../contracts/weixin.ts";
import {
  fetchQrCode,
  pollQrStatus,
  WEIXIN_API_BASE,
  type WeixinCredentials,
} from "./ilink.ts";

const MAX_QR_REFRESHES = 3;

export interface WeixinLoginControllerOptions {
  fetchImpl?: typeof fetch;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  renderQr?: (content: string) => Promise<string>;
  onChange: (status: WeixinLoginStatus) => void;
  onConfirmed: (creds: WeixinCredentials) => Promise<void> | void;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class WeixinLoginController {
  private abort?: AbortController;
  private state: WeixinLoginStatus = { state: "idle" };
  private fetchImpl?: typeof fetch;
  private sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private renderQr: (content: string) => Promise<string>;
  private onChange: (status: WeixinLoginStatus) => void;
  private onConfirmed: (creds: WeixinCredentials) => Promise<void> | void;

  constructor(options: WeixinLoginControllerOptions) {
    this.fetchImpl = options.fetchImpl;
    this.sleep = options.sleep;
    this.onChange = options.onChange;
    this.onConfirmed = options.onConfirmed;
    this.renderQr =
      options.renderQr ??
      ((content) =>
        QRCode.toDataURL(content, {
          width: 240,
          margin: 2,
          color: { dark: "#111111", light: "#ffffff" },
        }));
  }

  status(): WeixinLoginStatus {
    return { ...this.state };
  }

  reset(): void {
    this.abort?.abort();
    this.abort = undefined;
    this.state = { state: "idle" };
  }

  cancel(): void {
    this.abort?.abort();
    this.abort = undefined;
    if (this.state.state === "waiting" || this.state.state === "scanned") {
      this.state = { state: "idle" };
      this.onChange(this.status());
    }
  }

  async start(): Promise<void> {
    this.cancel();
    const abort = new AbortController();
    this.abort = abort;
    try {
      const qr = await fetchQrCode(this.fetchImpl, abort.signal);
      const qrDataUrl = await this.renderQr(qr.qrcode_img_content);
      this.state = {
        state: "waiting",
        qrUrl: qr.qrcode_img_content,
        qrDataUrl,
      };
      this.onChange(this.status());
      void this.poll(qr.qrcode, abort);
    } catch (error) {
      this.state = { state: "error", error: errorText(error) };
      this.onChange(this.status());
    }
  }

  private async poll(
    initialQrToken: string,
    abort: AbortController,
  ): Promise<void> {
    let qrToken = initialQrToken;
    let refreshes = 0;

    while (!abort.signal.aborted && this.abort === abort) {
      try {
        const resp = await pollQrStatus(qrToken, this.fetchImpl, abort.signal);
        if (abort.signal.aborted || this.abort !== abort) return;

        if (resp.status === "scaned") {
          if (this.state.state !== "scanned") {
            this.state = { ...this.state, state: "scanned" };
            this.onChange(this.status());
          }
          continue;
        }

        if (resp.status === "confirmed") {
          const creds: WeixinCredentials = {
            botToken: resp.bot_token || "",
            baseUrl: resp.baseurl || WEIXIN_API_BASE,
            botId: resp.ilink_bot_id || "",
            userId: resp.ilink_user_id || "",
          };
          this.state = { state: "confirmed" };
          this.abort = undefined;
          await this.onConfirmed(creds);
          return;
        }

        if (resp.status === "expired") {
          if (refreshes >= MAX_QR_REFRESHES) {
            this.state = {
              state: "expired",
              error: "二维码已过期，请重新获取",
            };
            this.abort = undefined;
            this.onChange(this.status());
            return;
          }
          refreshes++;
          const next = await fetchQrCode(this.fetchImpl, abort.signal);
          qrToken = next.qrcode;
          const qrDataUrl = await this.renderQr(next.qrcode_img_content);
          this.state = {
            state: "waiting",
            qrUrl: next.qrcode_img_content,
            qrDataUrl,
          };
          this.onChange(this.status());
          continue;
        }

        await this.sleep(600, abort.signal);
      } catch (error) {
        if (abort.signal.aborted || this.abort !== abort) return;
        this.state = { state: "error", error: errorText(error) };
        this.abort = undefined;
        this.onChange(this.status());
        return;
      }
    }
  }
}
