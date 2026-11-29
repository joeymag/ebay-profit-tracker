import { DashboardHeader } from "@/components/layout/dashboard-header";
import { TemuListingsPanel } from "@/components/temu/temu-listings-panel";

export default function TemuListingsPage() {
  return (
    <>
      <DashboardHeader
        title="Temu listings"
        description="Create Temu local-mall listings by entering product details yourself"
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <TemuListingsPanel />
      </div>
    </>
  );
}
