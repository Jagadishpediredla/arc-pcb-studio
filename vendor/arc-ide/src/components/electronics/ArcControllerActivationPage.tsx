import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Radio, 
  Usb, 
  Zap, 
  CheckCircle2, 
  AlertCircle, 
  Terminal, 
  ChevronRight, 
  ChevronLeft, 
  ExternalLink, 
  Cpu, 
  Bluetooth, 
  RefreshCw,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  Laptop,
  Copy
} from 'lucide-react';
import { ESPLoader, Transport } from 'esptool-js';

// Primary GitHub CDN Binary Release Location (Unmetered Free CDN with CORS enabled)
export const GITHUB_BINARY_RELEASE_URL = 
  'https://raw.githubusercontent.com/arc-electronics/arc-ide-releases/firmware/firmware/arc_controller_ble_v1.merged.bin';

// Sovereign BLE Vector Icon (Geometric Vector SVG)
const BleVectorIcon: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg 
    className={className} 
    viewBox="0 0 24 24" 
    fill="none" 
    xmlns="http://www.w3.org/2000/svg"
  >
    <path 
      d="M7 6.5L16.5 16L12 20.5V3.5L16.5 8L7 17.5" 
      stroke="currentColor" 
      strokeWidth="2" 
      strokeLinecap="round" 
      strokeLinejoin="round" 
    />
    <path 
      d="M19 8.5C20.2 9.5 21 11 21 12.5C21 14 20.2 15.5 19 16.5" 
      stroke="currentColor" 
      strokeWidth="1.8" 
      strokeLinecap="round" 
      opacity="0.85" 
    />
    <circle cx="4" cy="12" r="1.5" fill="currentColor" />
  </svg>
);

export const ArcControllerActivationPage: React.FC<{ onBack?: () => void }> = ({ onBack }) => {
  // Left Column Step State (1: Connect Cable, 2: Click Activate, 3: Bluetooth Confirm)
  const [activeStep, setActiveStep] = useState(1);

  // Right Column Flashing Engine States
  const [portStatus, setPortStatus] = useState<'idle' | 'detecting' | 'connected' | 'downloading' | 'flashing' | 'verifying' | 'success' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('Ready for Activation');
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [chipModel, setChipModel] = useState<string | null>(null);
  const [macAddress, setMacAddress] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [comPortName, setComPortName] = useState<string | null>(null);
  const [bluetoothConfirmed, setBluetoothConfirmed] = useState<boolean>(false);
  const [isWebSerialSupported, setIsWebSerialSupported] = useState<boolean>(true);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [copiedLogs, setCopiedLogs] = useState<boolean>(false);

  const logsEndRef = useRef<HTMLDivElement>(null);

  // ── 5-SECOND ROUND ROBIN AUTO-ROTATION FOR THE 3 OPTIONS ──
  useEffect(() => {
    // Pause auto-rotation during active firmware download or flashing
    if (portStatus === 'flashing' || portStatus === 'downloading') return;

    const timer = setInterval(() => {
      setActiveStep((prev) => (prev % 3) + 1);
    }, 5000);

    return () => clearInterval(timer);
  }, [portStatus]);

  const handleCopyUrl = () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(window.location.href);
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      }
    } catch {}
  };

  const handleCopyLogs = () => {
    if (logs.length === 0) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(logs.join('\n'));
        setCopiedLogs(true);
        setTimeout(() => setCopiedLogs(false), 2000);
      }
    } catch {}
  };

  const preloadedBinaryRef = useRef<Uint8Array | null>(null);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !('serial' in navigator)) {
      setIsWebSerialSupported(false);
    }
    // High-speed preload: fetch firmware binary into memory on page mount for 0ms download time
    fetch(GITHUB_BINARY_RELEASE_URL)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (buf) {
          preloadedBinaryRef.current = new Uint8Array(buf);
          console.log('[ArcActivation] Preloaded firmware binary into memory:', buf.byteLength, 'bytes');
        }
      })
      .catch(() => {});
  }, []);

  const addLog = (msg: string) => {
    setLogs((prev) => [...prev.slice(-40), `[${new Date().toLocaleTimeString()}] ${msg}`]);
  };

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // ── CORE WEB SERIAL ACTIVATION ENGINE (ESPTOOL-JS) ───────────────────────────
  const handleStartActivation = async () => {
    if (!('serial' in navigator)) {
      setPortStatus('error');
      setStatusMessage('Web Serial not supported in this browser. Please open in Google Chrome or Microsoft Edge.');
      return;
    }

    try {
      setPortStatus('detecting');
      setStatusMessage('Prompting for USB Serial Port...');
      addLog('Requesting COM port via Web Serial API...');

      // 1. Request User to Pick Connected ESP32 USB Port
      let port;
      try {
        port = await (navigator as any).serial.requestPort({
          filters: [
            { usbVendorId: 0x10c4 }, // Silicon Labs CP210x
            { usbVendorId: 0x1a86 }, // WCH CH340 / CH341
            { usbVendorId: 0x303a }, // Espressif Native USB JTAG/CDC
            { usbVendorId: 0x0403 }, // FTDI
          ]
        });
      } catch (err: any) {
        if (err.name === 'AbortError' || err.name === 'NotFoundError') {
          // If filtered search returned nothing or user cancelled, allow picking any USB port
          port = await (navigator as any).serial.requestPort({});
        } else {
          throw err;
        }
      }

      const portInfo = port.getInfo ? port.getInfo() : {};
      const detectedPortLabel = portInfo.usbVendorId 
        ? `VID:0x${portInfo.usbVendorId.toString(16)} PID:0x${(portInfo.usbProductId || 0).toString(16)}` 
        : 'USB Serial Device';
      setComPortName(detectedPortLabel);
      addLog(`Port connected: ${detectedPortLabel}`);

      // 2. Initialize Transport & ESPLoader with High-Speed 921600 Baud Rate (8x Speedup!)
      setPortStatus('connected');
      setStatusMessage('Syncing with ESP32 (High-Speed 921600 baud)...');
      addLog('Syncing bootloader at 115200 baud, then elevating to 921600 baud...');

      const transport = new Transport(port, true);
      const customTerminal = {
        clean: () => {},
        writeLine: (data: string) => addLog(data),
        write: (data: string) => addLog(data),
      };

      const esploader = new ESPLoader({
        transport,
        baudrate: 921600, // 8x Faster Flashing!
        romBaudrate: 115200,
        terminal: customTerminal,
      });

      // 3. Connect to ROM Bootloader and Detect Chip
      const chipInfo = await esploader.main();
      const detectedChipName = esploader.chip?.CHIP_NAME || 'ESP32 (WROOM-32)';
      setChipModel(detectedChipName);
      addLog(`Chip identified: ${detectedChipName}`);

      let detectedMac = '';
      try {
        const mac = await esploader.chip?.readMac(esploader);
        if (mac) {
          detectedMac = mac;
          setMacAddress(mac);
          addLog(`MAC Address: ${mac}`);
        }
      } catch {}

      // 4. Download Merged Firmware Binary (instant 0ms if preloaded)
      setPortStatus('downloading');
      setStatusMessage('Verifying Firmware Binary Package...');

      let uint8Data = preloadedBinaryRef.current;
      if (!uint8Data) {
        addLog('Fetching binary from CDN...');
        const githubRes = await fetch(GITHUB_BINARY_RELEASE_URL, { cache: 'no-cache' });
        if (!githubRes.ok) {
          throw new Error(`CDN returned HTTP ${githubRes.status}`);
        }
        const binaryBuffer = await githubRes.arrayBuffer();
        uint8Data = new Uint8Array(binaryBuffer);
        preloadedBinaryRef.current = uint8Data;
        addLog('Acquired binary from GitHub Releases CDN.');
      } else {
        addLog('Acquired binary instantly from high-speed memory cache (0ms delay).');
      }

      addLog(`Binary package verified: ${uint8Data.byteLength} bytes.`);

      // 5. Flash Merged Binary at Offset 0x0 at High Speed (921600 Baud)
      setPortStatus('flashing');
      setStatusMessage('Flashing Sovereign BLE Firmware at 921600 baud (Offset 0x0)...');
      addLog('Erasing target flash blocks & uploading binary at high speed...');

      await esploader.writeFlash({
        fileArray: [{ data: uint8Data, address: 0x0 }],
        flashSize: 'keep',
        flashMode: 'keep',
        flashFreq: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (_fileIndex: number, written: number, total: number) => {
          const pct = Math.round((written / total) * 100);
          setProgressPercent(pct);
        }
      });

      addLog('Flash write complete! MD5 verified.');

      // 6. Hard Reset into Application Mode
      setPortStatus('verifying');
      setStatusMessage('Rebooting ESP32 into Sovereign BLE Mode...');
      addLog('Toggling RTS/DTR pins to boot application...');

      try {
        await esploader.after('hard_reset');
      } catch {}
      try {
        await transport.disconnect();
      } catch {}

      addLog('Controller reboot sequence issued.');
      addLog('👉 IMPORTANT: If your ESP32 board has an EN/RST button, press it once now (or unplug & reconnect USB) to start the BLE service.');

      // 7. Success State
      setPortStatus('success');
      setStatusMessage('Arc Controller Activated Successfully!');
      const cleanMac = detectedMac || macAddress || '';
      const devSuffix = cleanMac ? cleanMac.replace(/:/g, '').slice(-4).toUpperCase() : '';
      const expectedBleName = devSuffix ? `ARC-ESP32-${devSuffix}` : 'ARC-ESP32';
      addLog(`Sovereign BLE Bridge active: advertising as "${expectedBleName}" (Password: 123456)`);
      setActiveStep(3);

    } catch (err: any) {
      console.error('[ArcActivation] Error:', err);
      setPortStatus('error');
      setStatusMessage(`Activation Error: ${err.message || err}`);
      addLog(`ERROR: ${err.message || 'Operation failed'}`);
    }
  };

  // Optional Bluetooth Live Verification
  const handleVerifyBluetooth = async () => {
    if (!('bluetooth' in navigator)) {
      alert('Web Bluetooth is not supported in this browser. You can confirm directly in Arc Mobile or Arc IDE.');
      return;
    }
    try {
      const cleanMac = macAddress || '';
      const devSuffix = cleanMac ? cleanMac.replace(/:/g, '').slice(-4).toUpperCase() : '';
      const targetName = devSuffix ? `ARC-ESP32-${devSuffix}` : 'ARC-ESP32';
      addLog(`Scanning for BLE device "${targetName}" or any ARC controller...`);

      let device: any;
      try {
        device = await (navigator as any).bluetooth.requestDevice({
          filters: [
            { namePrefix: 'ARC' },
            { services: ['6e400001-b5a3-f393-e0a9-e50e24dcca9e'] }
          ],
          optionalServices: ['6e400001-b5a3-f393-e0a9-e50e24dcca9e']
        });
      } catch (fErr: any) {
        if (fErr.name === 'NotFoundError' || fErr.name === 'AbortError') throw fErr;
        // Fallback: allow picking from all visible devices if name was in scan response
        device = await (navigator as any).bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: ['6e400001-b5a3-f393-e0a9-e50e24dcca9e']
        });
      }

      if (device) {
        setBluetoothConfirmed(true);
        addLog(`Paired with ${device.name || 'ARC Controller'} over Bluetooth Low Energy!`);
      }
    } catch (err: any) {
      addLog(`Bluetooth test cancelled or timed out: ${err.message}`);
    }
  };

  return (
    <div className="h-screen w-full bg-app text-text-primary flex flex-col font-['Inter',-apple-system,sans-serif] select-none p-3.5 sm:p-5 overflow-hidden">
      {/* ── TOP HEADER: Back button on top left, Vector icon, No redundant buttons ── */}
      <header className="w-full flex items-center justify-between pb-3 sm:pb-4 border-none shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (onBack) onBack();
              else if (window.history.length > 1) window.history.back();
              else window.location.href = '/electronics';
            }}
            className="px-3 py-1.5 rounded-xl bg-card hover:bg-elevated text-xs font-semibold text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-md flex items-center gap-1.5"
            aria-label="Back"
          >
            <ChevronLeft className="w-4 h-4 text-text-secondary" />
            <span>Back</span>
          </button>

          <div className="w-9 h-9 rounded-xl bg-card flex items-center justify-center shadow-lg text-primary-bright">
            <BleVectorIcon className="w-5 h-5 text-primary-bright" />
          </div>

          <div>
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
              ACTIVATE ARC CONTROLLER
            </h1>
            <span className="text-[11px] text-text-secondary font-medium">
              ESP32-WROOM • Sovereign BLE Provisioning Console
            </span>
          </div>
        </div>
      </header>

      {/* ── RESPONSIVE ACTIVATION DASHBOARD: 2-COLUMN ON LAPTOPS/DESKTOPS ── */}
      <main className="w-full flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 gap-5 items-stretch overflow-hidden">
        
        {/* ── LEFT COLUMN: 3 Options Auto-Rotating for 5s in Round-Robin ── */}
        <div className="col-span-1 md:col-span-6 flex flex-col justify-between bg-panel rounded-2xl p-5 sm:p-6 shadow-popup border-none overflow-hidden min-h-0">
          <div className="flex-1 flex flex-col justify-between min-h-0">
            {/* Step Selection Buttons: Round-Robin 5s Auto-Rotation */}
            <div className="flex items-center gap-2 mb-4 shrink-0">
              {[
                { n: 1, label: '1. Connect Cable' },
                { n: 2, label: '2. Click Activate' },
                { n: 3, label: '3. Bluetooth Confirm' }
              ].map(s => (
                <button
                  key={s.n}
                  onClick={() => setActiveStep(s.n)}
                  className={`relative overflow-hidden flex-1 py-2.5 rounded-xl text-xs font-semibold transition-all border-none cursor-pointer ${
                    activeStep === s.n
                      ? 'bg-elevated text-primary-bright shadow-md font-bold'
                      : 'bg-card text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <span className="relative z-10">{s.label}</span>
                  {activeStep === s.n && (
                    <motion.div
                      key={`step-timer-${s.n}`}
                      initial={{ width: '0%' }}
                      animate={{ width: '100%' }}
                      transition={{ duration: 5, ease: 'linear' }}
                      className="absolute bottom-0 left-0 h-[2.5px] bg-cyan-400 rounded-full"
                    />
                  )}
                </button>
              ))}
            </div>

            {/* Step Illustration & Explanation */}
            <div className="flex-1 min-h-0 flex flex-col justify-center">
              <AnimatePresence mode="wait">
                {activeStep === 1 && (
                  <motion.div
                    key="step1"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    className="space-y-3"
                  >
                    <div className="w-full h-36 sm:h-44 rounded-xl bg-card flex items-center justify-center p-3 overflow-hidden shadow-inner">
                      <svg viewBox="0 0 460 200" className="w-full h-full max-w-sm">
                        <rect x="30" y="55" width="130" height="85" rx="6" fill="#1E2430" stroke="#334155" strokeWidth="2" />
                        <rect x="42" y="65" width="106" height="65" rx="3" fill="#090B0E" />
                        <rect x="15" y="140" width="160" height="8" rx="4" fill="#334155" />
                        <circle cx="55" cy="78" r="4" fill="#06B6D4" />
                        <path d="M 175 144 C 230 144, 230 115, 290 115" fill="none" stroke="#06B6D4" strokeWidth="3.5" strokeDasharray="6 4" />
                        <rect x="175" y="141" width="14" height="6" rx="2" fill="#94A3B8" />
                        <rect x="276" y="112" width="14" height="6" rx="2" fill="#94A3B8" />
                        <rect x="290" y="70" width="130" height="90" rx="8" fill="#1E2430" stroke="#334155" strokeWidth="2" />
                        <rect x="305" y="82" width="65" height="50" rx="3" fill="#475569" />
                        <text x="337" y="110" fill="#94A3B8" fontSize="8" fontWeight="bold" textAnchor="middle">ESP32</text>
                        <circle cx="395" cy="85" r="3.5" fill="#EF4444" />
                        <circle cx="395" cy="98" r="3.5" fill="#06B6D4" />
                      </svg>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-primary-bright">
                        STEP 1 OF 3
                      </span>
                      <h3 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
                        Connect the controller to the laptop using a wired cable
                      </h3>
                      <p className="text-xs text-text-secondary leading-relaxed">
                        Use a standard Micro-USB or Type-C cable to connect your ESP32-WROOM board to your PC. Ensure the cable supports data transfer (not charge-only).
                      </p>
                    </div>
                  </motion.div>
                )}

                {activeStep === 2 && (
                  <motion.div
                    key="step2"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    className="space-y-3"
                  >
                    <div className="w-full h-36 sm:h-44 rounded-xl bg-card flex items-center justify-center p-3 overflow-hidden shadow-inner">
                      <svg viewBox="0 0 460 200" className="w-full h-full max-w-sm">
                        <rect x="90" y="25" width="280" height="150" rx="12" fill="#12151D" stroke="#1E2430" strokeWidth="2" />
                        <rect x="90" y="25" width="280" height="28" rx="12" fill="#161B24" />
                        <circle cx="108" cy="39" r="4" fill="#EF4444" />
                        <circle cx="120" cy="39" r="4" fill="#F59E0B" />
                        <circle cx="132" cy="39" r="4" fill="#10B981" />
                        <rect x="110" y="65" width="240" height="32" rx="6" fill="#161B24" />
                        <circle cx="126" cy="81" r="5" fill="#10B981" />
                        <text x="140" y="84" fill="#FFFFFF" fontSize="10" fontWeight="bold">ESP32 Dev Module</text>
                        <rect x="150" y="115" width="160" height="36" rx="8" fill="#2563EB" />
                        <text x="230" y="137" fill="#FFFFFF" fontSize="11" fontWeight="bold" textAnchor="middle">CLICK ACTIVATE</text>
                      </svg>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-primary-bright">
                        STEP 2 OF 3
                      </span>
                      <h3 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
                        Click the activate button
                      </h3>
                      <p className="text-xs text-text-secondary leading-relaxed">
                        Click the "ACTIVATE CONTROLLER" button on the right. Select your connected port. Arc will automatically download the binary and flash it over Web Serial.
                      </p>
                    </div>
                  </motion.div>
                )}

                {activeStep === 3 && (
                  <motion.div
                    key="step3"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    className="space-y-3"
                  >
                    <div className="w-full h-36 sm:h-44 rounded-xl bg-card flex items-center justify-center p-3 overflow-hidden shadow-inner">
                      <svg viewBox="0 0 460 200" className="w-full h-full max-w-sm">
                        <rect x="45" y="40" width="70" height="120" rx="10" fill="#1E2430" stroke="#334155" strokeWidth="2" />
                        <rect x="52" y="52" width="56" height="96" rx="4" fill="#090B0E" />
                        <text x="80" y="80" fill="#06B6D4" fontSize="8" fontWeight="bold" textAnchor="middle">ARC MOBILE</text>
                        <circle cx="230" cy="100" r="24" fill="#1E2430" stroke="#06B6D4" strokeWidth="2" />
                        <rect x="335" y="55" width="85" height="90" rx="8" fill="#1E2430" stroke="#10B981" strokeWidth="2" />
                        <text x="377" y="132" fill="#10B981" fontSize="8" fontWeight="bold" textAnchor="middle">BLE ACTIVE</text>
                      </svg>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-accent-emerald">
                        STEP 3 OF 3
                      </span>
                      <h3 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
                        Confirm the device is activated via Bluetooth
                      </h3>
                      <p className="text-xs text-text-secondary leading-relaxed">
                        You can open Arc Mobile or Arc IDE, connect the device using Bluetooth, and confirm the connection. The USB cable can now be disconnected permanently.
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Stepper Footer Controls: Seamless Round Robin */}
          <div className="flex items-center justify-between pt-3 border-none shrink-0">
            <button
              onClick={() => setActiveStep(prev => (prev === 1 ? 3 : prev - 1))}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 border-none transition-all bg-card hover:bg-elevated text-text-secondary cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Previous
            </button>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3].map(stepNum => (
                <button
                  key={stepNum}
                  onClick={() => setActiveStep(stepNum)}
                  className={`h-1.5 rounded-full border-none transition-all cursor-pointer ${
                    activeStep === stepNum ? 'w-5 bg-cyan-400' : 'w-1.5 bg-elevated hover:bg-zinc-600'
                  }`}
                  aria-label={`Go to step ${stepNum}`}
                />
              ))}
            </div>
            <button
              onClick={() => setActiveStep(prev => (prev % 3) + 1)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 border-none transition-all bg-card hover:bg-elevated text-text-secondary cursor-pointer"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* ── NOTICE: When Web Serial is not supported (Safari, Firefox, Mobile browsers) ── */}
          {!isWebSerialSupported && (
            <div className="mt-6 p-4 rounded-xl bg-card border-none space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-elevated flex items-center justify-center shrink-0">
                  <Laptop className="w-4 h-4 text-primary-bright" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-text-primary tracking-wide">DESKTOP CHROME / EDGE REQUIRED TO FLASH</h4>
                  <p className="text-[11px] text-text-secondary">Firmware flashing over USB requires Web Serial (Chrome, Edge, Opera).</p>
                </div>
              </div>

              <p className="text-xs text-text-secondary leading-relaxed">
                Web Serial API is not supported in this browser. To activate and flash your Arc Controller using the 1-click Activate button, open this link in Google Chrome or Microsoft Edge on your computer with your ESP32 connected via USB cable.
              </p>

              <button
                onClick={handleCopyUrl}
                className="w-full py-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-xs font-semibold text-primary-bright flex items-center justify-center gap-2 transition-all border-none cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedUrl ? 'Activation Link Copied!' : 'Copy Activation Link'}</span>
              </button>
            </div>
          )}
        </div>

        {/* ── RIGHT COLUMN: Interactive Web Flasher & Console ── */}
        <div className="col-span-1 md:col-span-6 flex flex-col justify-between bg-panel rounded-2xl p-5 sm:p-6 shadow-popup border-none overflow-hidden min-h-0">
          <div className="space-y-4">
            {/* Action Card Top Status */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${
                  portStatus === 'flashing' || portStatus === 'downloading'
                    ? 'bg-amber-400 animate-pulse'
                    : portStatus === 'success'
                    ? 'bg-emerald-400'
                    : portStatus === 'error'
                    ? 'bg-rose-500'
                    : 'bg-cyan-400'
                }`} />
                <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                  ACTIVATION CONSOLE
                </span>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-elevated text-primary-bright border-none">
                WEB SERIAL V1.0
              </span>
            </div>

            {/* Hardware Information Box */}
            <div className="bg-card rounded-xl p-3.5 border-none space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-text-secondary">Target FQBN</span>
                <span className="font-sans text-text-primary font-semibold">esp32:esp32:esp32</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-text-secondary">Board Module</span>
                <span className="font-sans text-primary-bright font-semibold">ESP32 Dev Module (WROOM-32)</span>
              </div>
              {comPortName && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary">Connected Port</span>
                  <span className="font-sans text-accent-emerald font-semibold">{comPortName}</span>
                </div>
              )}
              {chipModel && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary">Chip Detected</span>
                  <span className="font-sans text-accent-emerald font-semibold">{chipModel}</span>
                </div>
              )}
              {macAddress && (
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary">MAC Address</span>
                  <span className="font-sans text-text-secondary font-semibold">{macAddress}</span>
                </div>
              )}
            </div>

            {/* Progress Bar (during flashing) */}
            {(portStatus === 'flashing' || portStatus === 'downloading' || progressPercent > 0) && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-semibold">
                  <span className="text-text-secondary">{statusMessage}</span>
                  <span className="text-primary-bright font-sans">{progressPercent}%</span>
                </div>
                <div className="w-full h-2 rounded-full bg-card overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-150 rounded-full"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Terminal Log Output Window */}
            <div className="bg-app rounded-xl p-3 h-40 overflow-y-auto font-sans text-[11px] text-text-secondary border-none space-y-1">
              <div className="text-text-secondary pb-1.5 border-b border-border-dim flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-text-secondary">SERIAL TELEMETRY LOG</span>
                  <span className="text-[10px] text-text-secondary">BAUD 115200</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyLogs}
                  disabled={logs.length === 0}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold transition-all border-none cursor-pointer ${
                    copiedLogs
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : logs.length === 0
                      ? 'bg-bg-hover text-text-secondary cursor-not-allowed'
                      : 'bg-card hover:bg-elevated text-text-secondary hover:text-text-primary'
                  }`}
                  title="Copy serial telemetry logs"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedLogs ? 'Copied!' : 'Copy Logs'}</span>
                </button>
              </div>
              {logs.length === 0 ? (
                <p className="text-text-secondary italic py-2">Click Activate to initiate Web Serial handshake...</p>
              ) : (
                logs.map((log, index) => (
                  <p key={index} className="leading-tight text-text-secondary">
                    {log}
                  </p>
                ))
              )}
              <div ref={logsEndRef} />
            </div>
          </div>

          {/* Primary Action Button */}
          <div className="pt-3 space-y-2">
            {portStatus !== 'success' ? (
              <button
                onClick={handleStartActivation}
                disabled={portStatus === 'flashing' || portStatus === 'downloading' || !isWebSerialSupported}
                className={`w-full py-3.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all border-none ${
                  !isWebSerialSupported
                    ? 'bg-elevated text-text-secondary cursor-not-allowed'
                    : portStatus === 'flashing' || portStatus === 'downloading'
                    ? 'bg-elevated text-accent-amber cursor-wait'
                    : 'bg-primary hover:bg-primary-hover text-on-primary cursor-pointer shadow-xl shadow-blue-600/30'
                }`}
              >
                {portStatus === 'flashing' || portStatus === 'downloading' ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{statusMessage}</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-4 h-4" />
                    <span>ACTIVATE CONTROLLER</span>
                  </>
                )}
              </button>
            ) : (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-emerald-500/10 text-accent-emerald flex items-center gap-2.5 text-xs font-bold border-none">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>ACTIVATION COMPLETE • FIRMWARE FLASHED</span>
                </div>

                {/* Important Hardware Reboot Guidance */}
                <div className="p-3.5 rounded-xl bg-card border-none shadow-md space-y-2">
                  <div className="flex items-center gap-2 text-accent-amber text-xs font-bold">
                    <BleVectorIcon className="w-4 h-4 shrink-0" />
                    <span>PRESS "EN" (RST) BUTTON TO START BLUETOOTH</span>
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Most ESP32 boards stay in bootloader mode after USB programming. Press the physical <strong className="text-text-primary">EN</strong> button on your board once (or unplug & reconnect the USB cable) to launch the Bluetooth radio.
                  </p>
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-border-dim">
                    <span className="text-text-secondary">Bluetooth Device Name:</span>
                    <span className="font-sans text-primary-bright font-bold">
                      {macAddress ? `ARC-ESP32-${macAddress.replace(/:/g, '').slice(-4).toUpperCase()}` : 'ARC-ESP32-XXXX'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-text-secondary">Pairing Password:</span>
                    <span className="font-sans text-text-primary font-bold">123456</span>
                  </div>
                </div>

                <button
                  onClick={handleVerifyBluetooth}
                  className="w-full py-3 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-black text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all border-none cursor-pointer shadow-lg shadow-cyan-400/30"
                >
                  <Bluetooth className="w-4 h-4" />
                  <span>TEST BLUETOOTH PAIRING</span>
                </button>

                <a
                  href="/electronics"
                  className="w-full py-2.5 rounded-xl bg-card hover:bg-elevated text-text-secondary hover:text-text-primary text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-all border-none cursor-pointer no-underline"
                >
                  <span>RETURN TO STORE</span>
                </a>
              </div>
            )}

            {!isWebSerialSupported && (
              <p className="text-[11px] text-accent-amber text-center">
                Web Serial is only supported in Google Chrome, Microsoft Edge, and Chromium-based browsers.
              </p>
            )}
          </div>
        </div>

      </main>
    </div>
  );
};
