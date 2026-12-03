import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PCB_SPECS,
  PcbInspectionResult,
  PcbQuoteBreakdown,
  PcbSpecs,
  ShippingAddress,
  StoredOrder,
  consumePendingArcPcbHandoff,
  createPcbRazorpayOrder,
  createPcbUpiOrder,
  ensureRazorpaySdkLoaded,
  fetchPcbQuote,
  inspectPcbBytesAsync,
  inspectPcbFile,
  uploadPcbArtifact,
  verifyPcbRazorpayOrder
} from '../../../services/ecommerce';
import { getStoredAuthToken } from '../../../services/ecommerce/rtdbCommon';
import type { PcbCloudUploadState } from './PcbConfiguratorCard';

interface UsePcbOrderFlowParams {
  user: any;
  savedAddresses: ShippingAddress[];
  onSignIn: () => void;
  onOrderCreated: (order: StoredOrder) => void;
  initialTab?: 'order' | 'track';
  initialOrderId?: string;
}

export function usePcbOrderFlow({
  user,
  savedAddresses,
  onSignIn,
  onOrderCreated,
  initialTab = 'order',
  initialOrderId
}: UsePcbOrderFlowParams) {
  const [activeTab, setActiveTab] = useState<'order' | 'track'>(initialTab);
  const [specs, setSpecs] = useState<PcbSpecs>({ ...DEFAULT_PCB_SPECS });
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pendingBytes, setPendingBytes] = useState<Uint8Array | null>(null);
  const [inspection, setInspection] = useState<PcbInspectionResult | null>(null);
  const [importedFromEcad, setImportedFromEcad] = useState(false);

  const [uploadState, setUploadState] = useState<PcbCloudUploadState>('idle');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadSeqRef = useRef(0);

  const [quote, setQuote] = useState<PcbQuoteBreakdown | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteNonce, setQuoteNonce] = useState(0);

  const [selectedAddrId, setSelectedAddrId] = useState<string>('');
  const [showAddrForm, setShowAddrForm] = useState(savedAddresses.length === 0);
  const [addrForm, setAddrForm] = useState<Partial<ShippingAddress>>({ country: 'India' });

  const [paymentMethod, setPaymentMethod] = useState<'razorpay' | 'upi'>('razorpay');
  const [upiRef, setUpiRef] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<StoredOrder | null>(null);
  const [trackedOrderId, setTrackedOrderId] = useState<string | undefined>(initialOrderId);

  const getToken = useCallback(async (): Promise<string> => {
    try {
      if (user?.getIdToken) return await user.getIdToken();
    } catch {}
    return getStoredAuthToken();
  }, [user]);

  const runCloudUpload = useCallback(
    async (params: {
      file?: File | null;
      bytes?: Uint8Array | null;
      fileName: string;
      info: PcbInspectionResult;
    }) => {
      if (!user?.uid || !params.info.productionReady) return;
      if (!params.file && !params.bytes) return;
      const seq = ++uploadSeqRef.current;
      setUploadState('uploading');
      setUploadError(null);
      try {
        const token = await getToken();
        const meta = await uploadPcbArtifact({
          file: params.file || undefined,
          fileName: params.fileName,
          bytes: params.bytes || undefined,
          inspection: params.info,
          uid: user.uid,
          token,
          email: user.email || undefined
        });
        if (uploadSeqRef.current !== seq) return;
        setSpecs((prev) => ({
          ...prev,
          fileId: meta.fileId,
          fileName: meta.fileName,
          fileSizeBytes: meta.sizeBytes,
          fileSha256: meta.sha256,
          r2Bucket: meta.r2Bucket,
          r2ObjectKey: meta.r2ObjectKey,
          storageLocation: meta.storageLocation
        }));
        setUploadState('uploaded');
      } catch (err: any) {
        if (uploadSeqRef.current !== seq) return;
        setUploadState('error');
        setUploadError(err?.message || 'Unable to upload PCB package to Arc Cloud');
      }
    },
    [user, getToken]
  );

  const applyPendingHandoff = useCallback(async () => {
    const handoff = consumePendingArcPcbHandoff();
    if (!handoff) return;
    const inspected = await inspectPcbBytesAsync(handoff.fileName, handoff.bytes);
    if (!inspected.widthMm && handoff.widthMm > 0) inspected.widthMm = handoff.widthMm;
    if (!inspected.heightMm && handoff.heightMm > 0) inspected.heightMm = handoff.heightMm;
    if (handoff.layers > 0) inspected.detectedLayers = handoff.layers;

    const cleanBoardName =
      handoff.boardName ||
      handoff.fileName.replace(/\.(zip|kicad_pcb|gbr|ger|drl)$/i, '') ||
      'PCB Board';

    setSelectedFile(null);
    setPendingBytes(handoff.bytes);
    setInspection(inspected);
    setImportedFromEcad(true);
    setConfirmedOrder(null);
    setSubmitError(null);
    setUploadState('idle');
    setUploadError(null);
    setActiveTab('order');
    setSpecs({
      ...DEFAULT_PCB_SPECS,
      boardName: cleanBoardName,
      widthMm: inspected.widthMm || 80,
      heightMm: inspected.heightMm || 60,
      layers: inspected.detectedLayers || 2,
      thicknessMm: inspected.detectedThicknessMm || 1.6,
      smtComponentCount: handoff.componentCount || inspected.componentCount || 0,
      fileId: undefined,
      fileName: handoff.fileName,
      fileSizeBytes: handoff.fileSizeBytes,
      detectedFiles: handoff.includedFiles.length > 0 ? handoff.includedFiles : inspected.includedFiles,
      source: 'ecad_direct'
    });
  }, []);

  useEffect(() => {
    void applyPendingHandoff();
    const handler = () => void applyPendingHandoff();
    window.addEventListener('arc-open-pcb-services', handler);
    return () => window.removeEventListener('arc-open-pcb-services', handler);
  }, [applyPendingHandoff]);

  useEffect(() => {
    if (!inspection?.productionReady || !user?.uid) return;
    if (specs.fileId || uploadState === 'uploading' || uploadState === 'uploaded') return;
    if (!selectedFile && !pendingBytes) return;
    void runCloudUpload({
      file: selectedFile,
      bytes: pendingBytes,
      fileName: specs.fileName || inspection.fileName,
      info: inspection
    });
  }, [inspection, user?.uid, specs.fileId, specs.fileName, uploadState, selectedFile, pendingBytes, runCloudUpload]);

  useEffect(() => {
    if (savedAddresses.length > 0 && !selectedAddrId) {
      const def = savedAddresses.find((a) => a.isDefault) || savedAddresses[0];
      setSelectedAddrId(def.id);
      setShowAddrForm(false);
    } else if (savedAddresses.length === 0) {
      setShowAddrForm(true);
    }
  }, [savedAddresses, selectedAddrId]);

  useEffect(() => {
    if (!inspection || !inspection.productionReady) {
      setQuote(null);
      setQuoteError(null);
      setQuoteLoading(false);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      setQuoteError(null);
      try {
        const q = await fetchPcbQuote(specs);
        if (active) setQuote(q);
      } catch (e: any) {
        if (active) {
          setQuote(null);
          setQuoteError(e?.message || 'Unable to fetch PCB quote from Arc Cloud');
        }
      } finally {
        if (active) setQuoteLoading(false);
      }
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [inspection, specs.widthMm, specs.heightMm, specs.layers, specs.quantity, specs.thicknessMm, quoteNonce]);

  const handleFilePicked = async (file: File) => {
    setSubmitError(null);
    setUploadState('idle');
    setUploadError(null);
    const info = await inspectPcbFile(file);
    const cleanName = file.name.replace(/\.(zip|kicad_pcb|gbr|ger|drl)$/i, '') || file.name;
    setSelectedFile(file);
    setPendingBytes(null);
    setInspection(info);
    setImportedFromEcad(false);
    setSpecs({
      ...DEFAULT_PCB_SPECS,
      boardName: cleanName,
      fileName: file.name,
      fileSizeBytes: file.size,
      fileId: undefined,
      detectedFiles: info.includedFiles.slice(0, 32),
      layers: info.detectedLayers || 2,
      widthMm: info.widthMm || 80,
      heightMm: info.heightMm || 60,
      thicknessMm: info.detectedThicknessMm || 1.6,
      smtComponentCount: info.componentCount || 0,
      source: 'web_upload'
    });
  };

  const handleRetryUpload = () => {
    if (!inspection) return;
    void runCloudUpload({
      file: selectedFile,
      bytes: pendingBytes,
      fileName: specs.fileName || inspection.fileName,
      info: inspection
    });
  };

  const resetOrder = () => {
    setConfirmedOrder(null);
    setSelectedFile(null);
    setPendingBytes(null);
    setInspection(null);
    setImportedFromEcad(false);
    setUploadState('idle');
    setUploadError(null);
    setQuote(null);
    setQuoteError(null);
    setSpecs({ ...DEFAULT_PCB_SPECS });
  };

  const resolveCheckoutAddress = (): ShippingAddress | null => {
    if (!showAddrForm && savedAddresses.length > 0) {
      return savedAddresses.find((a) => a.id === selectedAddrId) || savedAddresses[0];
    }
    const fullName = (addrForm.fullName || '').trim();
    const phone = (addrForm.phone || '').trim();
    const addressLine1 = (addrForm.addressLine1 || '').trim();
    const pincode = (addrForm.pincode || '').trim();
    if (!fullName || !phone || !addressLine1 || !pincode) {
      setSubmitError('Complete delivery name, phone, street address, and pincode.');
      return null;
    }
    return {
      id: `addr_${Date.now()}`,
      country: addrForm.country || 'India',
      fullName,
      phone,
      addressLine1,
      addressLine2: addrForm.addressLine2 || '',
      city: (addrForm.city || 'Bengaluru').trim(),
      state: (addrForm.state || 'KA').trim(),
      pincode
    };
  };

  const handlePlacePcbOrder = async () => {
    setSubmitError(null);
    if (!user?.uid) {
      onSignIn();
      return;
    }
    if (!inspection?.productionReady || (!selectedFile && !pendingBytes)) {
      setSubmitError('Upload a complete Gerber ZIP or .kicad_pcb file first.');
      return;
    }
    if (!quote) {
      setSubmitError('Waiting for live quote from Arc Cloud.');
      return;
    }
    const address = resolveCheckoutAddress();
    if (!address) return;

    setSubmitting(true);
    try {
      const token = await getToken();
      let finalSpecs = { ...specs };

      if (!finalSpecs.fileId) {
        setSubmitStatus('Uploading PCB package to Arc Cloud...');
        const meta = await uploadPcbArtifact({
          file: selectedFile || undefined,
          fileName: specs.fileName || selectedFile?.name || inspection.fileName,
          bytes: pendingBytes || undefined,
          inspection,
          uid: user.uid,
          token,
          email: user.email || undefined
        });
        finalSpecs = {
          ...finalSpecs,
          fileId: meta.fileId,
          fileName: meta.fileName,
          fileSizeBytes: meta.sizeBytes,
          fileSha256: meta.sha256,
          r2Bucket: meta.r2Bucket,
          r2ObjectKey: meta.r2ObjectKey,
          storageLocation: meta.storageLocation
        };
        setSpecs(finalSpecs);
        setUploadState('uploaded');
      }

      if (paymentMethod === 'upi') {
        const refClean = upiRef.trim() || `UPI-${Date.now().toString().slice(-6)}`;
        setSubmitStatus('Creating fabrication order...');
        const created = await createPcbUpiOrder({
          specs: finalSpecs,
          address,
          paymentRef: refClean,
          uid: user.uid,
          email: user.email || undefined,
          token
        });
        setConfirmedOrder(created);
        setTrackedOrderId(created.orderId);
        onOrderCreated(created);
        setSubmitting(false);
        setSubmitStatus(null);
        return;
      }

      setSubmitStatus('Loading Razorpay checkout...');
      await ensureRazorpaySdkLoaded();
      const rzpOrder = await createPcbRazorpayOrder({
        specs: finalSpecs,
        address,
        amountPaise: Math.round(quote.totalInr * 100),
        uid: user.uid,
        email: user.email || undefined,
        token
      });

      if (typeof (window as any).Razorpay === 'undefined') {
        throw new Error('Razorpay SDK could not be loaded. Switch to UPI QR Direct.');
      }

      const razorpayKey =
        rzpOrder.key_id || (import.meta as any).env?.VITE_RAZORPAY_KEY_ID || 'rzp_test_TvDYNhDuwZfqhj';
      const rzp = new (window as any).Razorpay({
        key: razorpayKey,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency || 'INR',
        name: 'Arc Electronics · PCB Services',
        description: `${finalSpecs.boardName} (${finalSpecs.layers}L · Qty ${finalSpecs.quantity})`,
        image: '/shoppee_app_icon.png',
        order_id: rzpOrder.order_id,
        prefill: { name: address.fullName, email: user.email || '', contact: address.phone || '' },
        theme: { color: '#2563EB' },
        modal: {
          ondismiss: () => {
            setSubmitting(false);
            setSubmitStatus(null);
          }
        },
        handler: async (resp: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) => {
          try {
            setSubmitStatus('Verifying payment...');
            const confirmed = await verifyPcbRazorpayOrder({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
              specs: finalSpecs,
              quote,
              address,
              uid: user.uid,
              email: user.email || undefined,
              token
            });
            setConfirmedOrder(confirmed);
            setTrackedOrderId(confirmed.orderId);
            onOrderCreated(confirmed);
          } catch (err: any) {
            setSubmitError(err?.message || 'Payment verification failed');
          } finally {
            setSubmitting(false);
            setSubmitStatus(null);
          }
        }
      });
      rzp.on('payment.failed', (resp: any) => {
        setSubmitting(false);
        setSubmitStatus(null);
        setSubmitError(resp?.error?.description || 'Payment failed');
      });
      rzp.open();
    } catch (e: any) {
      setSubmitError(e?.message || 'Unable to process PCB order');
      setSubmitting(false);
      setSubmitStatus(null);
    }
  };

  return {
    activeTab, setActiveTab,
    specs, setSpecs,
    inspection, importedFromEcad,
    uploadState, uploadError,
    quote, quoteLoading, quoteError,
    retryQuote: () => setQuoteNonce((n) => n + 1),
    selectedAddrId, setSelectedAddrId,
    showAddrForm, setShowAddrForm,
    addrForm, setAddrForm,
    paymentMethod, setPaymentMethod,
    upiRef, setUpiRef,
    submitting, submitStatus, submitError,
    confirmedOrder, trackedOrderId, setTrackedOrderId,
    getToken, handleFilePicked, handleRetryUpload, handlePlacePcbOrder, resetOrder
  };
}
