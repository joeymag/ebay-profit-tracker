import { temuCallFlat, temuCallValues, TemuApiError } from "@/lib/temu/client";
import { getStoredTemuCredentials } from "@/lib/temu/token-store";
import { signTemuRequest } from "@/lib/temu/sign";
import { loadTemuSettlementReport } from "@/lib/temu/load-settlement-report";
import { linkTemuSettlementLabels } from "@/lib/temu/link-settlement-labels";

export type TemuSettlementApiProbe = {
  label: string;
  ok: boolean;
  error?: string;
};

export type TemuSettlementSyncResult = {
  attempted: boolean;
  csvImported: boolean;
  fallback: string;
  probes: TemuSettlementApiProbe[];
  paymentReport: {
    created: boolean;
    status: string | null;
    fileName: string | null;
    hasFileUrl: boolean;
    downloadStatus: number | null;
    downloadBlocked: boolean;
    error: string | null;
  };
  notes: string[];
};

function fail(error: unknown): string {
  if (error instanceof TemuApiError || error instanceof Error) return error.message;
  return "Temu settlement request failed.";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probe(
  label: string,
  run: () => Promise<unknown>,
): Promise<TemuSettlementApiProbe> {
  try {
    await run();
    return { label, ok: true };
  } catch (error) {
    return { label, ok: false, error: fail(error) };
  }
}

async function downloadBillFile(
  fileUrl: string,
  credentials: NonNullable<Awaited<ReturnType<typeof getStoredTemuCredentials>>>,
): Promise<{ status: number; csvText: string | null; blocked: boolean }> {
  const proxy =
    process.env.TEMU_PROXY_URL?.trim() || "https://145.241.234.131.sslip.io";
  const token = process.env.TEMU_PROXY_SECRET?.trim() ?? "";
  let signOM = "";
  try {
    signOM = new URL(fileUrl).searchParams.get("signOM") ?? "";
  } catch {
    signOM = "";
  }
  const fields: Record<string, string> = {
    app_key: credentials.appKey,
    access_token: credentials.accessToken,
    data_type: "JSON",
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...(signOM ? { signOM } : {}),
    ...(credentials.mallId ? { mallid: credentials.mallId } : {}),
  };
  const response = await fetch(`${proxy}/temu-file`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      url: fileUrl,
      headerSets: [{ ...fields, sign: signTemuRequest(fields, credentials.appSecret) }],
    }),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  const preview = buffer.subarray(0, 240).toString("utf8");
  const blocked =
    response.status === 403 ||
    /40003|3000000|BAD_PARAMS|error_code/i.test(preview);
  const looksLikeCsv = /date\/time|transaction type|order id/i.test(preview);
  return {
    status: response.status,
    csvText: looksLikeCsv ? buffer.toString("utf8") : null,
    blocked,
  };
}

export async function syncTemuSettlementFromApi(options?: {
  days?: number;
}): Promise<TemuSettlementSyncResult> {
  const notes: string[] = [];
  const credentials = await getStoredTemuCredentials();
  if (!credentials) {
    return {
      attempted: false,
      csvImported: false,
      fallback:
        "Temu is not connected. Settled orders stay on the Finance CSV already loaded into temu_settlement_transactions.",
      probes: [],
      paymentReport: {
        created: false,
        status: null,
        fileName: null,
        hasFileUrl: false,
        downloadStatus: null,
        downloadBlocked: false,
        error: "Temu is not connected.",
      },
      notes,
    };
  }

  const sampleSn = "PO-210-08143329280631284";
  const probes = [
    await probe("bg.order.amount.query", () =>
      temuCallFlat(credentials, "bg.order.amount.query", { parentOrderSn: sampleSn }),
    ),
    await probe("temu.order.amount.v2.query", () =>
      temuCallFlat(credentials, "temu.order.amount.v2.query", {
        parentOrderSn: sampleSn,
      }),
    ),
    await probe("temu.finance.settlement.list.get", () =>
      temuCallValues(credentials, "temu.finance.settlement.list.get", {
        pageNumber: 1,
        pageSize: 5,
      }),
    ),
    await probe("bg.finance.settlement.list.get", () =>
      temuCallValues(credentials, "bg.finance.settlement.list.get", {
        pageNumber: 1,
        pageSize: 5,
      }),
    ),
  ];

  const days = Math.min(Math.max(options?.days ?? 6, 1), 6);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  // Temu rejects payment-report windows that end too close to today.
  end.setUTCDate(end.getUTCDate() - 3);
  const endTime = end.getTime();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  const paymentReport: TemuSettlementSyncResult["paymentReport"] = {
    created: false,
    status: null,
    fileName: null,
    hasFileUrl: false,
    downloadStatus: null,
    downloadBlocked: false,
    error: null,
  };

  try {
    const created = await temuCallValues<{ taskId?: string; status?: string }>(
      credentials,
      "temu.finance.mall.bill.task.create",
      { fileType: "PAYMENT_REPORT", startTime, endTime },
    );
    paymentReport.created = true;
    const taskId = created.taskId?.trim() ?? "";
    let task: {
      status?: string;
      fileUrl?: string;
      fileName?: string;
      errorMessage?: string;
    } = {};
    if (taskId) {
      for (let i = 0; i < 12; i += 1) {
        task = await temuCallValues(credentials, "temu.finance.mall.bill.task.get", {
          taskId,
        });
        if (task.fileUrl || /fail|error|success|done|complete/i.test(task.status ?? "")) {
          break;
        }
        await wait(1500);
      }
    }
    paymentReport.status = task.status ?? created.status ?? null;
    paymentReport.fileName = task.fileName ?? null;
    paymentReport.hasFileUrl = Boolean(task.fileUrl);
    paymentReport.error = task.errorMessage ?? null;

    if (task.fileUrl) {
      const download = await downloadBillFile(task.fileUrl, credentials);
      paymentReport.downloadStatus = download.status;
      paymentReport.downloadBlocked = download.blocked || !download.csvText;
      if (download.csvText) {
        await loadTemuSettlementReport({
          csvText: download.csvText,
          sourceFile: task.fileName || "temu-payment-report.csv",
        });
        await linkTemuSettlementLabels();
        notes.push("Temu payment report CSV downloaded and loaded.");
        return {
          attempted: true,
          csvImported: true,
          fallback: "none",
          probes,
          paymentReport,
          notes,
        };
      }
      notes.push(
        "Temu created the payment report, but the OpenAPI file download is blocked. Settled figures stay on the Finance CSV already stored in the app.",
      );
    }
  } catch (error) {
    paymentReport.error = fail(error);
    notes.push(`Temu payment report task failed: ${paymentReport.error}`);
  }

  notes.push(
    "bg.order.amount.query returns proceeds, tax, shipping and refunds, but no service-fee field, so it is not used as settled data.",
  );
  notes.push(
    "No Temu settlement list API is available on this UK store. Unsettled orders stay held until a Finance CSV is loaded.",
  );

  return {
    attempted: true,
    csvImported: false,
    fallback:
      "Keep uploading the Temu Finance Reports CSV (the same source as UK-tstrade-Reports). The pipeline posts only from temu_settlement_transactions loaded from that CSV. Estimated order-amount figures and buyerTotalRefund are never posted.",
    probes,
    paymentReport,
    notes,
  };
}
