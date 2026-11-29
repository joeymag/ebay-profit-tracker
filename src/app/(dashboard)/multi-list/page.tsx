import { DashboardHeader } from "@/components/layout/dashboard-header";
import { MultiListPanel } from "@/components/multi-list/multi-list-panel";

export default function MultiListPage() {
  return (
    <>
      <DashboardHeader
        title="Multi-list"
        description="Import a supplier JSON feed, fill Amazon / eBay / Temu details, then push listings"
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <MultiListPanel />
      </div>
    </>
  );
}
