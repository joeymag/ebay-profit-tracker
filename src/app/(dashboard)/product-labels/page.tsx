import { ProductLabelPanel } from "@/components/labels/product-label-panel";
import { DashboardHeader } from "@/components/layout/dashboard-header";

export default function ProductLabelsPage() {
  return (
    <>
      <DashboardHeader
        title="Product labels"
        description="Print 4×6 labels with company branding and free-typed product text"
      />
      <div className="flex flex-1 flex-col gap-6 p-5 md:p-10">
        <ProductLabelPanel />
      </div>
    </>
  );
}
