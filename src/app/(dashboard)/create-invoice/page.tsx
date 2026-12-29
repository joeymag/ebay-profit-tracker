import { CreateInvoicePanel } from "@/components/invoices/create-invoice-panel";
import { DashboardHeader } from "@/components/layout/dashboard-header";

export default function CreateInvoicePage() {
  return (
    <>
      <DashboardHeader
        title="Create invoice"
        description="Build a branded A4 invoice with product names and prices, then print or download"
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <CreateInvoicePanel />
      </div>
    </>
  );
}
