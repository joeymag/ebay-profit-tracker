import { DashboardHeader } from "@/components/layout/dashboard-header";
import { MultiListPanel } from "@/components/multi-list/multi-list-panel";

export default function MultiListPage() {
  return (
    <>
      <DashboardHeader
        title="Multi-list"
        description="Start from a blank product or add a supplier JSON file, then push to Amazon, eBay, or Temu"
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <MultiListPanel />
      </div>
    </>
  );
}
