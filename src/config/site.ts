export const siteConfig = {
  name: "Store Profit Tracker",
  description: "Track revenue, costs, and profit from your Shopify store.",
} as const;

export const navItems = [
  { title: "Dashboard", href: "/", icon: "layout-dashboard" as const, group: "main" as const },
  { title: "Daily sales", href: "/daily-sales", icon: "line-chart" as const, group: "main" as const },
  { title: "Orders", href: "/orders", icon: "shopping-bag" as const, group: "main" as const },
  { title: "Late deliveries", href: "/late-deliveries", icon: "clock-alert" as const, group: "main" as const },
  { title: "Customers", href: "/customers", icon: "users" as const, group: "main" as const },
  { title: "Top products", href: "/top-products", icon: "trophy" as const, group: "main" as const },
  { title: "eBay analytics", href: "/ebay-analytics", icon: "bar-chart" as const, group: "main" as const },
  { title: "eBay listings", href: "/ebay-listings", icon: "tags" as const, group: "main" as const },
  { title: "Amazon listings", href: "/amazon-listings", icon: "store" as const, group: "main" as const },
  { title: "Temu listings", href: "/temu-listings", icon: "package-plus" as const, group: "main" as const },
  { title: "Multi-list", href: "/multi-list", icon: "layers" as const, group: "main" as const },
  { title: "Amazon repricer", href: "/amazon-repricer", icon: "percent" as const, group: "main" as const },
  { title: "eBay messages", href: "/ebay-messages", icon: "mail" as const, group: "main" as const },
  { title: "Order map", href: "/map", icon: "map" as const, group: "main" as const },
  { title: "Inventory map", href: "/inventory-map", icon: "layout-grid" as const, group: "main" as const },
  { title: "Products", href: "/products", icon: "package" as const, group: "main" as const },
  { title: "Create invoice", href: "/create-invoice", icon: "file-text" as const, group: "main" as const },
  { title: "Bag labels", href: "/bag-labels", icon: "printer" as const, group: "main" as const },
  { title: "Product labels", href: "/product-labels", icon: "tag" as const, group: "main" as const },
  { title: "Stock labels", href: "/stock-labels", icon: "barcode" as const, group: "main" as const },

  { title: "Stock control", href: "/stock", icon: "scan-barcode" as const, group: "main" as const },
  { title: "Accounting", href: "/accounting", icon: "landmark" as const, group: "main" as const },
  { title: "eBay calculator", href: "/ebay-calculator", icon: "calculator" as const, group: "tools" as const },
  { title: "Amazon calculator", href: "/amazon-calculator", icon: "store" as const, group: "tools" as const },
  { title: "Settings", href: "/settings", icon: "settings" as const, group: "tools" as const },
] as const;

export const navGroups = [
  { key: "main" as const, label: "Menu" },
  { key: "tools" as const, label: "Tools" },
] as const;
