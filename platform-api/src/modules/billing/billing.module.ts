import { Module } from '@nestjs/common';
import { OutboxService } from '../../common/outbox/outbox.service';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import {
  PaymentProviderFactory,
  SandboxPaymentProvider,
  WechatPaymentProviderStub,
} from './payment.provider';

@Module({
  controllers: [BillingController],
  providers: [
    BillingService,
    OutboxService,
    SandboxPaymentProvider,
    WechatPaymentProviderStub,
    PaymentProviderFactory,
  ],
  exports: [BillingService, PaymentProviderFactory],
})
export class BillingModule {}
