import { getTwilioConfig } from "@/lib/twilio/config";
import { sendSms } from "@/lib/twilio/sms";
import { recordPipelineFailure } from "@/lib/pipeline/failure-store";

export type PipelineFailureAlert = {
  channel: string;
  orderNumber: string | null;
  marketplaceOrderId: string | null;
  docNumber: string | null;
  error: string;
  attempts: number;
};

export type FailureAlertResult = {
  recorded: boolean;
  notified: boolean;
  method: "twilio_sms" | "in_app_only";
  ukTime: string;
  message: string;
};

function ukTimeNow(now = new Date()): string {
  return now.toLocaleString("en-GB", { timeZone: "Europe/London" });
}

function redactSecrets(text: string): string {
  return text
    .replace(/(access[_-]?token|refresh[_-]?token|api[_-]?key|secret|password)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
}

export function buildFailureAlertMessage(alert: PipelineFailureAlert, ukTime: string): string {
  const order = alert.orderNumber?.trim() || "unknown order";
  const marketplaceId = alert.marketplaceOrderId?.trim() || "no marketplace id";
  return [
    `QuickBooks post failed for ${alert.channel} ${order} (${marketplaceId}).`,
    `Reason: ${redactSecrets(alert.error)}`,
    `UK time: ${ukTime}.`,
  ].join(" ");
}

export function isPipelineAlertsEnabled(): boolean {
  return process.env.PIPELINE_ALERTS_ENABLED?.trim().toLowerCase() === "true";
}

export async function notifyPipelineFailure(
  alert: PipelineFailureAlert,
  options?: {
    sendSms?: boolean;
    sendSmsFn?: typeof sendSms;
    persist?: boolean;
  },
): Promise<FailureAlertResult> {
  const ukTime = ukTimeNow();
  const message = buildFailureAlertMessage(alert, ukTime);
  const recorded =
    options?.persist === false
      ? false
      : await recordPipelineFailure({
          ...alert,
          error: redactSecrets(alert.error),
          ukTime,
          notified: false,
        });

  const twilio = getTwilioConfig();
  const allowSend = options?.sendSms ?? isPipelineAlertsEnabled();
  if (!allowSend || !twilio.isConfigured || !twilio.testToNumber) {
    return {
      recorded,
      notified: false,
      method: twilio.isConfigured ? "twilio_sms" : "in_app_only",
      ukTime,
      message,
    };
  }

  try {
    const send = options?.sendSmsFn ?? sendSms;
    await send({ to: twilio.testToNumber, body: message.slice(0, 320) });
    return {
      recorded,
      notified: true,
      method: "twilio_sms",
      ukTime,
      message,
    };
  } catch {
    return {
      recorded,
      notified: false,
      method: "twilio_sms",
      ukTime,
      message,
    };
  }
}
