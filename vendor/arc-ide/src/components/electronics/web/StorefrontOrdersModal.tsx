import React from 'react';
import { Truck, ArrowLeft, LogIn, Package, Clock, RefreshCw } from 'lucide-react';
import { StoredOrder, LiveTrackingResult } from '../../../services/ecommerce';
import { User } from './storefrontTypes';

interface StorefrontOrdersModalProps {
  isOrdersOpen: boolean;
  onClose: () => void;
  user: User | null;
  userOrders: StoredOrder[];
  handleGoogleSignIn: () => void;
  handleTrackOrder: (order: StoredOrder) => void;
  isTrackingLoading: boolean;
  activeTracking: LiveTrackingResult | null;
}

export const StorefrontOrdersModal: React.FC<StorefrontOrdersModalProps> = ({
  isOrdersOpen,
  onClose,
  user,
  userOrders,
  handleGoogleSignIn,
  handleTrackOrder,
  isTrackingLoading,
  activeTracking,
}) => {
  if (!isOrdersOpen) return null;

  return (
    <div className="w-full min-h-screen bg-app text-text-primary font-sans flex flex-col">
      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-panel px-4 sm:px-8 py-3.5 flex items-center justify-between shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <Truck className="w-4 h-4 text-text-primary" />
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
              Orders & Live Tracking
            </h1>
            <span className="px-2 py-0.5 rounded-md bg-card text-text-secondary text-xs font-mono">
              {userOrders.length}
            </span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-4">
        {!user ? (
          <div className="p-10 rounded-[12px] bg-card shadow-card text-center space-y-4 my-6">
            <div className="w-12 h-12 rounded-xl bg-elevated text-text-primary flex items-center justify-center mx-auto">
              <Truck className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-text-primary">Sign In to View Orders</h4>
              <p className="text-xs text-text-secondary max-w-sm mx-auto">
                Sign in with your account to track shipments and view order history.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-semibold text-xs inline-flex items-center justify-center gap-2 border-0 cursor-pointer transition-colors shadow-card"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In with Google</span>
            </button>
          </div>
        ) : userOrders.length === 0 ? (
          <div className="p-10 rounded-[12px] bg-card shadow-card text-center text-text-secondary space-y-3 my-6">
            <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center mx-auto text-text-tertiary">
              <Package className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-text-primary">No orders placed yet</p>
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold transition-colors border-0 cursor-pointer shadow-card"
            >
              Browse Components
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {userOrders.map((ord) => (
              <div key={ord.orderId} className="p-4 rounded-[12px] bg-card shadow-card space-y-2.5 border-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono font-bold text-text-primary">#{ord.shopifyOrderNumber}</span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-500/15 text-emerald-400">
                    {ord.status}
                  </span>
                </div>
                {ord.pcbSpecs && (
                  <div className="text-[11px] text-sky-400 font-medium">
                    PCB Fab · {ord.pcbSpecs.boardName} ({ord.pcbSpecs.layers}L · {ord.pcbSpecs.widthMm}×{ord.pcbSpecs.heightMm}mm · Qty {ord.pcbSpecs.quantity})
                  </div>
                )}
                <div className="flex items-center justify-between text-xs text-text-secondary">
                  <span>{new Date(ord.date || Date.now()).toLocaleDateString()} • {(ord.items || []).length} items</span>
                  <span className="text-text-primary font-mono font-bold">₹{ord.total}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleTrackOrder(ord)}
                  className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-xs text-text-primary font-semibold inline-flex items-center gap-1.5 border-0 cursor-pointer transition-colors"
                >
                  <Clock className="w-3.5 h-3.5" /> Check Real-Time Checkpoints
                </button>
              </div>
            ))}
          </div>
        )}

        {isTrackingLoading && (
          <div className="p-4 rounded-[12px] bg-card shadow-card text-text-primary text-xs flex items-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-text-secondary" />
            <span>Contacting Courier Tracking Gateway...</span>
          </div>
        )}

        {activeTracking && (
          <div className="p-5 rounded-[12px] bg-card shadow-card space-y-3 text-xs">
            <div className="flex items-center justify-between font-bold text-text-primary">
              <span>Courier: {activeTracking.courier || 'Express Air'}</span>
              <span className="font-mono text-text-secondary">AWB: {activeTracking.awb || 'QC-EXP'}</span>
            </div>
            <div className="space-y-2 pl-3">
              {activeTracking.scans && activeTracking.scans.length > 0 ? (
                activeTracking.scans.map((scan, i) => (
                  <div key={i} className="p-2.5 rounded-lg bg-elevated space-y-0.5">
                    <p className="text-text-primary font-semibold">{scan.details}</p>
                    <p className="text-[10px] text-text-secondary">{scan.location} • {scan.timestamp}</p>
                  </div>
                ))
              ) : (
                <p className="text-text-secondary">Order handed over to hub. Live scans updating.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
