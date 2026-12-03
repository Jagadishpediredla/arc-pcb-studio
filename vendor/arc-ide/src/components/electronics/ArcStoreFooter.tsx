import React from 'react';
import { 
  MapPin, 
  Phone, 
  Mail, 
  ExternalLink,
  ChevronRight,
  ShieldCheck,
  Truck,
  RotateCcw,
  Headphones,
  Cpu,
  Layers,
  Radio,
  Zap,
  Sparkles
} from 'lucide-react';

interface ArcStoreFooterProps {
  onSelectCategory?: (categoryHandle: string) => void;
  onOpenTracking?: () => void;
  onOpenActivation?: () => void;
}

export const ArcStoreFooter: React.FC<ArcStoreFooterProps> = ({ 
  onSelectCategory,
  onOpenTracking,
  onOpenActivation
}) => {
  const arcDepartments = [
    { name: 'Browse All 6,000+ Components', handle: 'all' },
    { name: 'Sovereign Arc Controllers', handle: 'arc-products' },
    { name: 'Microcontrollers & Dev Boards', handle: 'development-boards' },
    { name: 'Semiconductors & ICs', handle: 'semiconductors-prototyping-components-2' },
    { name: 'Passive Components', handle: 'passive-components' },
    { name: 'Sensors & Detectors', handle: 'sensors' },
    { name: 'Wireless & IoT Telemetry', handle: 'wireless-iot' },
    { name: 'Motors, Drivers & Robotics', handle: 'motors-drivers-pumps' },
    { name: 'Batteries, Power & BMS', handle: 'batteries-power-supplies-and-accessories-1' },
    { name: 'Displays & HMI Systems', handle: 'displays' },
    { name: 'Electronic Modules & Relays', handle: 'electronic-modules' },
    { name: 'Workbench Tools & Lab Gear', handle: 'hardware-workbench-tools' }
  ];

  const ecosystemLinks = [
    { name: 'ARC IDE for Desktop (USB / JTAG)', href: '/#arc-ide-showcase' },
    { name: 'ARC Mobile for iOS & Android (BLE)', href: '/#arc-mobile-showcase' },
    { name: 'Arc Controller Activation Studio', href: '/electronics/activate' },
    { name: 'ADK AI Firmware Agent', href: '/#office' },
    { name: 'Datasheet & Schematics Vault', href: '/#docs' },
    { name: 'Live Hardware BLE Radar', href: '/#control' }
  ];

  const policyLinks = [
    { name: 'Order Tracking & Courier AWB', action: 'tracking' },
    { name: 'Sovereign Dispatch Guarantee', href: '#' },
    { name: '0% UPI Payment Infrastructure', href: '#' },
    { name: 'Warranty & Replacement Policy', href: '#' },
    { name: 'Hardware Security & Sovereignty', href: '#' },
    { name: 'Terms of Service', href: '#' }
  ];

  return (
    <footer className="w-full bg-app text-text-secondary font-sans border-none pt-12 pb-10 mt-16 select-none shadow-[0_-12px_40px_rgba(0,0,0,0.8)]">
      {/* ── 1. ARC SOVEREIGN VALUE ASSURANCE RIBBON ── */}
      <div className="w-full px-4 sm:px-8 lg:px-12 pb-12">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="flex items-center gap-3.5 p-4 rounded-2xl bg-panel border-none shadow-card">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/10 flex items-center justify-center text-primary-bright shrink-0">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-text-primary tracking-wide">
                ARC CERTIFIED SILICON
              </h4>
              <p className="text-[11px] text-text-secondary mt-0.5">
                Bench-tested bootloaders & BLE bridge
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 p-4 rounded-2xl bg-panel border-none shadow-card">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-accent-emerald shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-text-primary tracking-wide">
                EXPRESS DISPATCH
              </h4>
              <p className="text-[11px] text-text-secondary mt-0.5">
                Direct automated fulfillment hub
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 p-4 rounded-2xl bg-panel border-none shadow-card">
            <div className="w-10 h-10 rounded-xl bg-purple-500/10 flex items-center justify-center text-purple-400 shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-text-primary tracking-wide">
                0% UPI INFRASTRUCTURE
              </h4>
              <p className="text-[11px] text-text-secondary mt-0.5">
                Direct merchant settlement, 0% fees
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 p-4 rounded-2xl bg-panel border-none shadow-card">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center text-accent-amber shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-bold text-text-primary tracking-wide">
                IDE & MOBILE SYNC
              </h4>
              <p className="text-[11px] text-text-secondary mt-0.5">
                1-click pinout mapping & RAG docs
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* ── 2. DIRECTORY COLUMNS ── */}
      <div className="w-full px-4 sm:px-8 lg:px-12 border-t border-border-dim pt-10 pb-8">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-8">
          {/* COL 1: HARDWARE DEPARTMENTS */}
          <div className="space-y-3.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">
              Hardware Departments
            </h4>
            <ul className="space-y-2 text-xs text-text-secondary">
              {arcDepartments.map((dept) => (
                <li key={dept.handle}>
                  <button
                    type="button"
                    onClick={() => onSelectCategory?.(dept.handle)}
                    className="hover:text-primary-bright transition-colors text-left border-none bg-transparent cursor-pointer p-0 text-text-secondary"
                  >
                    {dept.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* COL 2: ARC ECOSYSTEM */}
          <div className="space-y-3.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">
              Arc Ecosystem
            </h4>
            <ul className="space-y-2 text-xs text-text-secondary">
              {ecosystemLinks.map((item) => (
                <li key={item.name}>
                  {item.href === '/electronics/activate' && onOpenActivation ? (
                    <button
                      type="button"
                      onClick={onOpenActivation}
                      className="hover:text-primary-bright transition-colors text-text-secondary no-underline block bg-transparent border-none cursor-pointer p-0 text-left text-xs"
                    >
                      {item.name}
                    </button>
                  ) : (
                    <a
                      href={item.href}
                      className="hover:text-primary-bright transition-colors text-text-secondary no-underline block"
                    >
                      {item.name}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* COL 3: ASSISTANCE & POLICIES */}
          <div className="space-y-3.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">
              Assistance & Policies
            </h4>
            <ul className="space-y-2 text-xs text-text-secondary">
              {policyLinks.map((item) => (
                <li key={item.name}>
                  {item.action === 'tracking' ? (
                    <button
                      type="button"
                      onClick={() => onOpenTracking?.()}
                      className="hover:text-primary-bright transition-colors text-left border-none bg-transparent cursor-pointer p-0 text-text-secondary"
                    >
                      {item.name}
                    </button>
                  ) : (
                    <a
                      href={item.href}
                      className="hover:text-primary-bright transition-colors text-text-secondary no-underline block"
                    >
                      {item.name}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* COL 4: ARC ENGINEERING HQ & SUPPORT */}
          <div className="space-y-3.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">
              Arc Engineering Support
            </h4>
            <div className="space-y-3 text-xs text-text-secondary">
              <div className="flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-primary-bright shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  Arc Electronics Sovereign Hardware Division, Technology Corridor, Bengaluru, Karnataka - 560100
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Mail className="w-4 h-4 text-primary-bright shrink-0" />
                <a href="mailto:support@arc-ide.com" className="text-text-secondary hover:text-text-primary transition-colors no-underline">
                  support@arc-ide.com
                </a>
              </div>
              <div className="pt-2">
                <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-panel text-[11px] text-accent-emerald font-semibold border-none">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Central Dispatch: Live & Operational</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── 3. BOTTOM SOVEREIGN COPYRIGHT ── */}
      <div className="w-full px-4 sm:px-8 lg:px-12 border-t border-border-dim pt-6 flex flex-col sm:flex-row items-center justify-between text-xs text-text-secondary gap-3">
        <p>© 2026 Arc Electronics • Sovereign Embedded Systems Architecture. All Rights Reserved.</p>
        <div className="flex items-center gap-4 text-[11px]">
          <span className="hover:text-text-secondary cursor-pointer">Security & Sovereignty</span>
          <span>•</span>
          <span className="hover:text-text-secondary cursor-pointer">Terms of Service</span>
          <span>•</span>
          <span className="hover:text-text-secondary cursor-pointer">Fulfillment Protocol</span>
        </div>
      </div>
    </footer>
  );
};
