import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

export type CreatePaymentIntentInput = {
  paymentId: string
  amount: string
  currency: string
  description?: string
}

export type CreatePaymentIntentResult = {
  provider: string
  providerRef: string
  checkoutUrl?: string
  raw?: Record<string, unknown>
}

export interface PaymentProvider {
  readonly name: string;
  createIntent(input: CreatePaymentIntentInput): Promise<CreatePaymentIntentResult>;
  verifyWebhook(
    headers: Record<string, string | undefined>,
    rawBody: string,
  ): { ok: boolean; providerRef?: string; paymentId?: string };
}

/** Local/dev provider: auto-approves via returned checkout URL hitting our webhook. */
@Injectable()
export class SandboxPaymentProvider implements PaymentProvider {
  readonly name = 'sandbox';

  constructor(private readonly config: ConfigService) {}

  async createIntent(
    input: CreatePaymentIntentInput,
  ): Promise<CreatePaymentIntentResult> {
    const base = this.config.get<string>(
      'PUBLIC_API_BASE',
      'http://localhost:3100/api/v1',
    );
    const providerRef = `sandbox_${input.paymentId}`;
    const checkoutUrl = `${base}/billing/webhooks/sandbox/complete?providerRef=${encodeURIComponent(providerRef)}&paymentId=${encodeURIComponent(input.paymentId)}`;
    return {
      provider: this.name,
      providerRef,
      checkoutUrl,
      raw: { autoComplete: true },
    };
  }

  verifyWebhook(
    _headers: Record<string, string | undefined>,
    rawBody: string,
  ) {
    try {
      const body = JSON.parse(rawBody || '{}') as {
        providerRef?: string;
        paymentId?: string;
      };
      if (!body.providerRef?.startsWith('sandbox_')) {
        return { ok: false };
      }
      return {
        ok: true,
        providerRef: body.providerRef,
        paymentId: body.paymentId,
      };
    } catch {
      return { ok: false };
    }
  }
}

/**
 * Placeholder for WeChat Pay / Alipay.
 * Set PAYMENT_PROVIDER=wechat and fill merchant secrets to enable later.
 * Signature verification is stubbed until credentials exist.
 */
@Injectable()
export class WechatPaymentProviderStub implements PaymentProvider {
  readonly name = 'wechat';

  constructor(private readonly config: ConfigService) {}

  async createIntent(
    input: CreatePaymentIntentInput,
  ): Promise<CreatePaymentIntentResult> {
    const mchId = this.config.get<string>('WECHAT_MCH_ID');
    if (!mchId) {
      throw new Error('WECHAT_MCH_ID not configured');
    }
    const providerRef = `wechat_pending_${input.paymentId}`;
    return {
      provider: this.name,
      providerRef,
      checkoutUrl: undefined,
      raw: {
        note: 'Integrate JSAPI/Native prepay here with official WeChat SDK',
        amount: input.amount,
        currency: input.currency,
      },
    };
  }

  verifyWebhook(
    headers: Record<string, string | undefined>,
    rawBody: string,
  ) {
    const secret = this.config.get<string>('WECHAT_WEBHOOK_SECRET', '');
    const sig = headers['x-wechat-signature'] || headers['wechatpay-signature'];
    if (!secret || !sig) return { ok: false };
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false };
    try {
      const body = JSON.parse(rawBody) as {
        providerRef?: string;
        paymentId?: string;
      };
      return {
        ok: true,
        providerRef: body.providerRef,
        paymentId: body.paymentId,
      };
    } catch {
      return { ok: false };
    }
  }
}

@Injectable()
export class PaymentProviderFactory {
  constructor(
    private readonly sandbox: SandboxPaymentProvider,
    private readonly wechat: WechatPaymentProviderStub,
    private readonly config: ConfigService,
  ) {}

  get(): PaymentProvider {
    const name = (
      this.config.get<string>('PAYMENT_PROVIDER') || 'sandbox'
    ).toLowerCase();
    if (name === 'wechat') return this.wechat;
    return this.sandbox;
  }
}
