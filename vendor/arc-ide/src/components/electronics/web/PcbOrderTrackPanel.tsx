import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Package, RefreshCw, Search, Truck } from 'lucide-react';
import {
  PcbTrackResponse,
  StoredOrder,
  fetchUserPcbOrders,
  trackPcbOrder
} from '../../../services/ecommerce';

interface PcbOrderTrackPanelProps {
  uid: string;
  getToken: () => Promise<string>;
  initialOrderId?: string;
  onSignIn: () => void;
}

export const PcbOrderTrackPanel: React.FC<PcbOrderTrackPanelProps> = ({
  uid,
  getToken,
  initialOrderId,
  onSignIn
}) => {
  const [orderQuery, setOrderQuery] = useState(initialOrderId || '');
  const [orders, setOrders] = useState<StoredOrder[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [tracking, setTracking] = useState<PcbTrackResponse | null>(null);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLookup = async (idOverride?: string) => {
    const id = (idOverride ?? orderQuery).trim();
    if (!id || !uid) return;
    setLoadingTrack(true);
    setError(null);
    try {
      const tok = await getToken();
      const res = await trackPcbOrder(id, uid, tok);
      setTracking(res);
    } catch (e: any) {
      setError(e?.message || 'Unable to find PCB order');
      setTracking(null);
    } finally {
      setLoadingTrack(false);
    }
  };

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    setLoadingList(true);
    getToken()
      .then((tok) => fetchUserPcbOrders(uid, tok))
      .then((list) => {
        if (cancelled) return;
        setOrders(list);
        const firstId = initialOrderId || list[0]?.orderId;
        if (firstId) {
          setOrderQuery(firstId);
          void handleLookup(firstId);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [uid, initialOrderId]);

  if (!uid) {
    return (
      <div className="bg-card rounded-2xl p-8 text-center space-y-4 shadow-card">
        <Truck className="w-8 h-8 text-sky-400 mx-auto" />
        <div className="space-y-1">
          <h3 className="text-base font-bold text-text-primary">Sign in to track PCB orders</h3>
          <p className="text-xs text-text-secondary">View CAM review, fabrication milestones, and courier tracking.</p>
        </div>
        <button
          type="button"
          onClick={onSignIn}
          className="px-5 py-2.5 rounded-xl bg-[#2563EB] hover:bg-blue-500 text-white text-xs font-bold border-0 cursor-pointer"
        >
          Sign In with Google
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-4 space-y-4">
        <div className="bg-card rounded-2xl p-4 space-y-3 shadow-card">
          <label className="text-[11px] font-bold uppercase tracking-wider text-text-secondary block">
            Order ID
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={orderQuery}
              onChange={(e) => setOrderQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleLookup()}
              placeholder="PCB-ARC-123456"
              className="flex-1 bg-elevated text-text-primary text-xs px-3 py-2 rounded-xl border-0 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono"
            />
            <button
              type="button"
              onClick={() => void handleLookup()}
              disabled={loadingTrack || !orderQuery.trim()}
              className="px-3.5 py-2 rounded-xl bg-[#2563EB] hover:bg-blue-500 text-white text-xs font-bold border-0 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Track</span>
            </button>
          </div>
          {error && <p className="text-xs text-red-400">{error}</p>}
        </div>

        <div className="bg-card rounded-2xl p-4 space-y-2.5 shadow-card">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-text-primary">Your PCB Orders</span>
            {loadingList && <RefreshCw className="w-3.5 h-3.5 animate-spin text-text-secondary" />}
          </div>
          {orders.length === 0 ? (
            <div className="py-6 text-center text-xs text-text-secondary">
              <Package className="w-6 h-6 mx-auto mb-1.5 opacity-60" />
              No custom PCB orders yet
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto custom-scrollbar">
              {orders.map((ord) => {
                const active = tracking?.orderId === ord.orderId;
                return (
                  <button
                    key={ord.orderId}
                    type="button"
                    onClick={() => {
                      setOrderQuery(ord.orderId);
                      void handleLookup(ord.orderId);
                    }}
                    className={`w-full text-left p-3 rounded-xl border-0 cursor-pointer transition-colors ${
                      active ? 'bg-[#222834]' : 'bg-elevated hover:bg-elevated-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-bold text-text-primary truncate">{ord.orderId}</span>
                      <span className="text-xs font-mono font-bold text-emerald-400 tabular-nums shrink-0">
                        ₹{Math.round(ord.total || 0)}
                      </span>
                    </div>
                    <div className="text-[11px] text-text-secondary mt-1 truncate">
                      {ord.pcbSpecs?.boardName || ord.pcbFileName || 'Custom PCB'} · {ord.pcbSpecs?.layers || 2}L
                    </div>
                    <div className="text-[10px] text-sky-400 mt-1 truncate">{ord.status}</div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-8">
        {loadingTrack ? (
          <div className="bg-card rounded-2xl p-10 flex items-center justify-center gap-3 text-xs text-text-secondary shadow-card">
            <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
            <span>Loading fabrication timeline...</span>
          </div>
        ) : tracking ? (
          <div className="bg-card rounded-2xl p-6 space-y-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.06]">
              <div>
                <div className="text-[11px] text-text-secondary font-semibold uppercase tracking-wider">Fabrication Order</div>
                <div className="text-lg font-mono font-bold text-text-primary mt-0.5">{tracking.orderId}</div>
              </div>
              <div className="text-right">
                <div className="text-xs font-bold text-emerald-400">{tracking.status}</div>
                <div className="text-[11px] text-text-secondary mt-0.5">{tracking.paymentStatus}</div>
              </div>
            </div>

            {tracking.pcbSpecs && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-elevated rounded-xl p-3.5 text-xs">
                <div>
                  <span className="text-text-secondary block text-[10px]">Board</span>
                  <span className="text-text-primary font-semibold truncate block">{tracking.pcbSpecs.boardName}</span>
                </div>
                <div>
                  <span className="text-text-secondary block text-[10px]">Spec</span>
                  <span className="text-text-primary font-semibold tabular-nums">
                    {tracking.pcbSpecs.layers}L · {tracking.pcbSpecs.widthMm}×{tracking.pcbSpecs.heightMm}mm
                  </span>
                </div>
                <div>
                  <span className="text-text-secondary block text-[10px]">Qty / Finish</span>
                  <span className="text-text-primary font-semibold tabular-nums">
                    {tracking.pcbSpecs.quantity} pcs · {tracking.pcbSpecs.surfaceFinish}
                  </span>
                </div>
                <div>
                  <span className="text-text-secondary block text-[10px]">Package</span>
                  <span className="text-text-secondary font-mono truncate block">{tracking.pcbSpecs.fileName || 'Verified Gerber'}</span>
                </div>
              </div>
            )}

            {(tracking.courier || tracking.awb) && (
              <div className="flex flex-wrap items-center justify-between gap-3 bg-elevated rounded-xl px-4 py-3 text-xs">
                <span className="text-text-primary font-semibold">Courier: {tracking.courier || 'Express Air'}</span>
                <span className="font-mono text-sky-400 font-bold">AWB: {tracking.awb}</span>
              </div>
            )}

            <div className="space-y-3 pt-1">
              {(tracking.pcbStages || []).map((st, idx) => {
                const isDone = st.status === 'completed';
                const isActive = st.status === 'active';
                return (
                  <div key={st.key || idx} className="flex items-start gap-3.5">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                        isDone
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : isActive
                            ? 'bg-blue-500/20 text-blue-400'
                            : 'bg-elevated text-zinc-600'
                      }`}
                    >
                      {isDone ? <CheckCircle2 className="w-4 h-4" /> : <Clock className="w-3.5 h-3.5" />}
                    </div>
                    <div className="flex-1 bg-elevated rounded-xl px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`text-xs font-bold ${isDone || isActive ? 'text-text-primary' : 'text-text-secondary'}`}>
                          {st.label}
                        </span>
                        <span className="text-[10px] font-mono text-text-secondary">
                          {st.timestamp ? new Date(st.timestamp).toLocaleString() : st.status.toUpperCase()}
                        </span>
                      </div>
                      {st.details && <p className="text-[11px] text-text-secondary mt-1">{st.details}</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="bg-card rounded-2xl p-10 text-center space-y-2 text-xs text-text-secondary shadow-card">
            <Truck className="w-7 h-7 opacity-60 mx-auto" />
            <p>Select an order or enter a PCB Order ID to inspect manufacturing progress.</p>
          </div>
        )}
      </div>
    </div>
  );
};
