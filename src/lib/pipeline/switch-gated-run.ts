import {
  isChannelQbPostingEnabled,
  isMonthlySubscriptionQbPostingEnabled,
} from "@/lib/quickbooks/posting-switches";

export type PipelinePostingChannel = "temu" | "ebay" | "amazon" | "subscription";

export function isPipelineChannelPostingEnabled(
  channel: PipelinePostingChannel,
): boolean {
  if (channel === "subscription") return isMonthlySubscriptionQbPostingEnabled();
  return isChannelQbPostingEnabled(channel);
}

export async function runSwitchGatedChannel<T>(input: {
  channel: PipelinePostingChannel;
  enabled?: boolean;
  dryRun: () => Promise<T>;
  post: () => Promise<T>;
}): Promise<{ channel: PipelinePostingChannel; dryRun: boolean; result: T }> {
  const enabled = input.enabled ?? isPipelineChannelPostingEnabled(input.channel);
  if (!enabled) {
    return {
      channel: input.channel,
      dryRun: true,
      result: await input.dryRun(),
    };
  }
  return {
    channel: input.channel,
    dryRun: false,
    result: await input.post(),
  };
}
