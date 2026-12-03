/**
 * Arc Electronics Real Category Definitions & Cut Cards
 * 100% Mapped to Verified Parent Shopify & Boost Commerce Collections
 * (Audited live against quartz-components.myshopify.com /collections.json)
 */

export interface ArcCategoryItem {
  id: string;
  title: string;
  handle: string;
  /** Verified Shopify parent collection numeric ID for Boost collection_scope */
  collectionId?: number;
  /** Exact Shopify storefront collection handle for 130ms CDN fast-path (/collections/{handle}/products.json) */
  shopifyHandle?: string;
  /** Live catalog count hint used only before server response arrives */
  expectedCount?: number;
  query: string;
  image: string;
  icon: string;
}

export const ARC_REAL_CATEGORIES: ArcCategoryItem[] = [
  {
    id: "arc_products",
    title: "Arc Components",
    handle: "arc-products",
    query: "esp32",
    expectedCount: 163,
    image: "/categories/arc_components.jpg",
    icon: "/categories/arc_components.jpg",
  },
  {
    id: "development_boards",
    title: "Development Boards",
    handle: "development-boards",
    collectionId: 182579757191,
    shopifyHandle: "development-boards",
    expectedCount: 135,
    query: "development boards",
    image: "/categories/development_boards.png",
    icon: "/categories/icon_development_boards.png",
  },
  {
    id: "sensors",
    title: "Sensors",
    handle: "sensors",
    collectionId: 260493443256,
    shopifyHandle: "sensors",
    expectedCount: 296,
    query: "sensors",
    image: "/categories/sensors.png",
    icon: "/categories/icon_sensors.png",
  },
  {
    id: "displays_hmi",
    title: "Displays & HMI",
    handle: "displays",
    collectionId: 260493279416,
    shopifyHandle: "displays",
    expectedCount: 64,
    query: "displays oled tft lcd",
    image: "/categories/displays_hmi.png",
    icon: "/categories/icon_displays_hmi.png",
  },
  {
    id: "batteries_bms",
    title: "Batteries & BMS",
    handle: "batteries-power-supplies-and-accessories-1",
    collectionId: 447886655722,
    shopifyHandle: "batteries-power-supplies-and-accessories-1",
    expectedCount: 675,
    query: "batteries bms tp4056",
    image: "/categories/batteries_bms.png",
    icon: "/categories/icon_batteries_bms.png",
  },
  {
    id: "wireless_iot",
    title: "Wireless & IoT",
    handle: "wireless-iot",
    collectionId: 260493607096,
    shopifyHandle: "wireless",
    expectedCount: 194,
    query: "wireless lora wifi bluetooth",
    image: "/categories/wireless_iot.png",
    icon: "/categories/icon_wireless_iot.png",
  },
  {
    id: "motors_drivers",
    title: "Motors & Drivers",
    handle: "motors-drivers-pumps",
    collectionId: 447918014698,
    shopifyHandle: "motors-drivers-pumps",
    expectedCount: 176,
    query: "motor driver stepper servo bldc",
    image: "/categories/motors_drivers.png",
    icon: "/categories/icon_motors_drivers.png",
  },
  {
    id: "robotics",
    title: "Robotics",
    handle: "robotics",
    collectionId: 260584669368,
    shopifyHandle: "robotics",
    expectedCount: 117,
    query: "robotics robot chassis",
    image: "/categories/robotics.png",
    icon: "/categories/icon_robotics.png",
  },
  {
    id: "workbench_tools",
    title: "Workbench Tools",
    handle: "hardware-workbench-tools",
    collectionId: 447886819562,
    shopifyHandle: "hardware-workbench-tools",
    expectedCount: 501,
    query: "tools soldering iron multimeter",
    image: "/categories/workbench_tools.png",
    icon: "/categories/icon_workbench_tools.png",
  },
  {
    id: "3d_printers",
    title: "3D Printers",
    handle: "3d-printer-parts",
    collectionId: 260583129272,
    shopifyHandle: "3d-printer-parts",
    expectedCount: 56,
    query: "3d printer parts nozzle",
    image: "/categories/3d_printers.png",
    icon: "/categories/icon_3d_printers.png",
  },
  {
    id: "semiconductors_ics",
    title: "Semiconductors & ICs",
    handle: "semiconductors-prototyping-components-2",
    collectionId: 447920734442,
    shopifyHandle: "semiconductors-prototyping-components-2",
    expectedCount: 1696,
    query: "ics semiconductor transistor",
    image: "/categories/semiconductors_ics.png",
    icon: "/categories/icon_semiconductors_ics.png",
  },
  {
    id: "wires_connectors",
    title: "Wires & Connectors",
    handle: "wires-cables-connectors",
    collectionId: 447898222826,
    shopifyHandle: "wires-cables-connectors",
    expectedCount: 350,
    query: "wires cables connectors",
    image: "/categories/wires_connectors.png",
    icon: "/categories/icon_wires_connectors.png",
  },
  {
    id: "passives",
    title: "Passives",
    handle: "passive-components",
    collectionId: 162893889671,
    shopifyHandle: "passive-components",
    expectedCount: 1264,
    query: "resistor capacitor inductor",
    image: "/categories/passives.png",
    icon: "/categories/icon_passives.png",
  },
  {
    id: "leds",
    title: "LEDs & Lighting",
    handle: "leds",
    collectionId: 447908774122,
    shopifyHandle: "lighting-leds",
    expectedCount: 186,
    query: "led rgb diode",
    image: "/categories/leds.png",
    icon: "/categories/icon_leds.png",
  },
];

/**
 * Additional full-catalog and banner/department Shopify parent collections so
 * 100% of all 6,069+ indexed components remain reachable without losing items.
 */
export const ARC_EXTRA_COLLECTIONS: ArcCategoryItem[] = [
  {
    id: "all",
    title: "All Components",
    handle: "all",
    collectionId: 167006535815,
    shopifyHandle: "all",
    expectedCount: 6069,
    query: "",
    image: "/categories/semiconductors_ics.png",
    icon: "/categories/icon_semiconductors_ics.png",
  },
  {
    id: "top_brands",
    title: "Top Hardware Brands",
    handle: "top-brands",
    collectionId: 447896551658,
    shopifyHandle: "shop-by-brand",
    expectedCount: 1420,
    query: "",
    image: "/categories/top_brands.png",
    icon: "/categories/icon_top_brands.png",
  },
  {
    id: "electronic_modules",
    title: "Electronic Modules",
    handle: "electronic-modules",
    collectionId: 260493770936,
    shopifyHandle: "modules",
    expectedCount: 481,
    query: "module",
    image: "/categories/prototyping.png",
    icon: "/categories/prototyping.png",
  },
  {
    id: "switches_relays",
    title: "Switches & Relays",
    handle: "switches-relays-protection",
    collectionId: 447920472298,
    shopifyHandle: "switches-relays-protection",
    expectedCount: 237,
    query: "switch relay",
    image: "/categories/power.png",
    icon: "/categories/power.png",
  },
];

const CATEGORY_HANDLE_ALIASES: Record<string, string> = {
  "all-products": "all",
  "catalog": "all",
  "shop-by-brand": "top-brands",
  "wireless": "wireless-iot",
  "lighting-leds": "leds",
  "tools-testing": "hardware-workbench-tools",
  "tools": "hardware-workbench-tools",
  "ics": "semiconductors-prototyping-components-2",
  "modules": "electronic-modules",
  "motor-drivers": "motors-drivers-pumps",
  "wires-cables": "wires-cables-connectors",
};

/**
 * Resolves any category handle, alias, or ID across primary & extended collections.
 * Guarantees `/electronics/category/all`, banners, and footer links never misroute.
 */
export function resolveArcCategory(handleOrId?: string | null): ArcCategoryItem {
  const raw = String(handleOrId || "all").trim().toLowerCase();
  const normalized = CATEGORY_HANDLE_ALIASES[raw] || raw;
  const allKnown = [...ARC_EXTRA_COLLECTIONS, ...ARC_REAL_CATEGORIES];
  return (
    allKnown.find(
      (c) =>
        c.handle.toLowerCase() === normalized ||
        c.id.toLowerCase() === normalized ||
        (c.shopifyHandle && c.shopifyHandle.toLowerCase() === normalized)
    ) || ARC_EXTRA_COLLECTIONS[0]
  );
}

export interface ArcServiceItem {
  id: string;
  title: string;
  subtitle: string;
  handle: string;
  image: string;
  icon: string;
}

/**
 * Dedicated Arc Services shelf (kept separate from hardware component categories
 * so future engineering services like 3D Printing, CNC, or Assembly plug in cleanly).
 */
export const ARC_SERVICES: ArcServiceItem[] = [
  {
    id: "pcb_services",
    title: "PCB Services",
    subtitle: "Fabrication & Order",
    handle: "pcb-services",
    image: "/categories/pcb_services.jpg",
    icon: "/categories/icon_pcb_services.jpg",
  },
];
