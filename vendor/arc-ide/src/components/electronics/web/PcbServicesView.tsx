import React from 'react';
import { ArrowLeft, CheckCircle2, Truck } from 'lucide-react';
import { ShippingAddress, StoredOrder } from '../../../services/ecommerce';
import { PcbCheckoutCard } from './PcbCheckoutCard';
import { PcbConfiguratorCard } from './PcbConfiguratorCard';
import { PcbOrderTrackPanel } from './PcbOrderTrackPanel';
import { usePcbOrderFlow } from './usePcbOrderFlow';

interface PcbServicesViewProps {
  user: any;
  savedAddresses: ShippingAddress[];
  onSignIn: () => void;
  onOrderCreated: (order: StoredOrder) => void;
  onBack: () => void;
  initialTab?: 'order' | 'track';
  initialOrderId?: string;
}

export const PcbServicesView: React.FC<PcbServicesViewProps> = ({
  user,
  savedAddresses,
  onSignIn,
  onOrderCreated,
  onBack,
  initialTab = 'order',
  initialOrderId
}) => {
  const flow = usePcbOrderFlow({
    user,
    savedAddresses,
    onSignIn,
    onOrderCreated,
    initialTab,
    initialOrderId
  });

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-4 space-y-5 max-w-[1100px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-xl bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-2 border-0 cursor-pointer whitespace-nowrap shrink-0 shadow-card"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Store</span>
        </button>

        <div className="flex items-center gap-1.5 bg-card p-1 rounded-xl shadow-card">
          <button
            type="button"
            onClick={() => flow.setActiveTab('order')}
            className={`px-4 py-1.5 rounded-lg text-xs font-bold border-0 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              flow.activeTab === 'order'
                ? 'bg-[#2563EB] text-white'
                : 'bg-transparent text-text-secondary hover:text-text-primary'
            }`}
          >
            Order PCB
          </button>
          <button
            type="button"
            onClick={() => flow.setActiveTab('track')}
            className={`px-4 py-1.5 rounded-lg text-xs font-bold border-0 cursor-pointer whitespace-nowrap shrink-0 transition-colors flex items-center gap-1.5 ${
              flow.activeTab === 'track'
                ? 'bg-[#2563EB] text-white'
                : 'bg-transparent text-text-secondary hover:text-text-primary'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            <span>Track Orders</span>
          </button>
        </div>
      </div>

      <div className="relative rounded-2xl overflow-hidden bg-card shadow-card">
        <img
          src="/categories/pcb_services_hero.jpg"
          alt="Arc PCB Services"
          referrerPolicy="no-referrer"
          className="w-full h-32 sm:h-40 object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#090B0E]/95 via-[#090B0E]/75 to-transparent flex flex-col justify-center px-6 sm:px-8">
          <span className="text-[11px] font-bold uppercase tracking-widest text-sky-400">
            Arc Services
          </span>
          <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight mt-1">
            PCB Fabrication
          </h1>
          <p className="text-xs text-zinc-300 mt-1">
            Upload Gerber ZIP or KiCad PCB · Auto-verify production files · Place order
          </p>
        </div>
      </div>

      {flow.confirmedOrder ? (
        <div className="bg-card rounded-2xl p-6 sm:p-8 space-y-5 shadow-card max-w-2xl mx-auto">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-text-primary">PCB Order Placed</h2>
              <p className="text-xs text-text-secondary">Submitted to Arc Cloud for CAM review</p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-elevated rounded-xl p-4 text-xs">
            <div>
              <span className="text-text-secondary block text-[10px]">Order ID</span>
              <span className="font-mono font-bold text-text-primary">{flow.confirmedOrder.orderId}</span>
            </div>
            <div>
              <span className="text-text-secondary block text-[10px]">Total Paid</span>
              <span className="font-mono font-bold text-emerald-400 tabular-nums">
                ₹{flow.confirmedOrder.total}
              </span>
            </div>
            <div>
              <span className="text-text-secondary block text-[10px]">Package</span>
              <span className="text-text-primary truncate block">
                {flow.confirmedOrder.pcbFileName || flow.specs.fileName}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => {
                flow.setTrackedOrderId(flow.confirmedOrder!.orderId);
                flow.setActiveTab('track');
              }}
              className="px-5 py-2.5 rounded-xl bg-[#2563EB] hover:bg-blue-500 text-white text-xs font-bold border-0 cursor-pointer"
            >
              Track Order
            </button>
            <button
              type="button"
              onClick={flow.resetOrder}
              className="px-4 py-2.5 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold border-0 cursor-pointer"
            >
              Order Another PCB
            </button>
          </div>
        </div>
      ) : flow.activeTab === 'track' ? (
        <PcbOrderTrackPanel
          uid={user?.uid || ''}
          getToken={flow.getToken}
          initialOrderId={flow.trackedOrderId}
          onSignIn={onSignIn}
        />
      ) : (
        <div className="max-w-3xl mx-auto space-y-5">
          <PcbConfiguratorCard
            specs={flow.specs}
            inspection={flow.inspection}
            importedFromEcad={flow.importedFromEcad}
            uploadState={flow.uploadState}
            uploadError={flow.uploadError}
            isSignedIn={Boolean(user?.uid)}
            onFilePicked={flow.handleFilePicked}
            onRetryUpload={flow.handleRetryUpload}
          />

          {flow.inspection && (
            <PcbCheckoutCard
              user={user}
              specs={flow.specs}
              productionReady={flow.inspection.productionReady}
              uploadState={flow.uploadState}
              quote={flow.quote}
              quoteLoading={flow.quoteLoading}
              quoteError={flow.quoteError}
              onRetryQuote={flow.retryQuote}
              onQuantityChange={(qty) => flow.setSpecs((s) => ({ ...s, quantity: qty }))}
              savedAddresses={savedAddresses}
              selectedAddrId={flow.selectedAddrId}
              onSelectAddrId={flow.setSelectedAddrId}
              showAddrForm={flow.showAddrForm}
              onToggleAddrForm={() => flow.setShowAddrForm((v) => !v)}
              addrForm={flow.addrForm}
              onAddrFormChange={flow.setAddrForm}
              paymentMethod={flow.paymentMethod}
              onPaymentMethodChange={flow.setPaymentMethod}
              upiRef={flow.upiRef}
              onUpiRefChange={flow.setUpiRef}
              submitting={flow.submitting}
              submitStatus={flow.submitStatus}
              submitError={flow.submitError}
              onSubmitOrder={flow.handlePlacePcbOrder}
            />
          )}
        </div>
      )}
    </div>
  );
};
