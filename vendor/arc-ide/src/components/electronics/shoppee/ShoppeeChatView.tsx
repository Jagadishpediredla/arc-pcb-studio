import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  ArrowUp, 
  Plus, 
  ChevronDown, 
  X, 
  ShoppingCart, 
  Package, 
  Scale, 
  Layers, 
  Cpu, 
  Check, 
  Loader2, 
  Zap, 
  Trash2, 
  Minimize2, 
  Maximize2, 
  Search, 
  Sparkles, 
  ChevronRight,
  ShoppingBag
} from 'lucide-react';
import { ShoppeeTagIcon } from '../ShoppeeTagIcon';
import { ShoppeeAgentService, AgentMessage } from './shoppeeAgentService';
import { NormalizedProduct, isArcIDE } from '../../../services/ecommerce';
import { arcCloudSync } from '../../../services/ecommerce/arcCloudSync';
import { ShoppeeMarkdownRenderer, ShoppeeProductCard, ShoppeeBasketCard } from './ShoppeeMarkdownRenderer';
import { ShoppeeAgentRunningState, AgentRunningItem } from './ShoppeeAgentRunningBar';

export interface ShoppeeSlashCommand {
  cmd: string;
  label: string;
  icon: any;
  color: string;
}

export const ALL_SLASH_COMMANDS: ShoppeeSlashCommand[] = [
  { cmd: '/search', label: 'Search', icon: Search, color: '#38BDF8' },
  { cmd: '/bom', label: 'Parse BOM', icon: Layers, color: '#818CF8' },
  { cmd: '/compare', label: 'Compare', icon: Scale, color: '#FBBF24' },
  { cmd: '/cart', label: 'Cart', icon: ShoppingCart, color: '#34D399' },
  { cmd: '/orders', label: 'Orders', icon: Package, color: '#A78BFA' },
  { cmd: '/track', label: 'Track Orders', icon: Zap, color: '#F472B6' },
  { cmd: '/intel', label: 'Pinouts', icon: Cpu, color: '#06B6D4' },
];

export const STARTER_PROMPTS = [
  {
    id: '1',
    title: 'Find Components',
    query: 'Find the best ESP32-S3 microcontrollers with Wi-Fi and Bluetooth in stock.',
    icon: Search,
    color: '#059669',
    bgColor: '#ECFDF5',
  },
  {
    id: '2',
    title: 'Parse BOM Manifest',
    query: 'Parse my bill of materials and calculate an instant price quote.',
    icon: Layers,
    color: '#7C3AED',
    bgColor: '#F5F3FF',
  },
  {
    id: '3',
    title: 'Compare Hardware',
    query: 'Compare L298N vs DRV8833 motor drivers for a 2-wheel robotics chassis.',
    icon: Scale,
    color: '#E11D48',
    bgColor: '#FFF1F2',
  },
  {
    id: '4',
    title: 'Track Live Orders',
    query: 'Check the tracking and delivery status of my recent components orders.',
    icon: Zap,
    color: '#0284C7',
    bgColor: '#F0F9FF',
  },
];

const STORAGE_KEY = 'arc_shoppee_web_session_chat_v1';

export interface ShoppeeChatViewProps {
  embedded?: boolean;
  cart?: any[];
  onUpdateCart?: (nextCart: any[]) => void;
  onOpenCartModal?: () => void;
  onOpenCheckoutModal?: () => void;
  onSelectProduct?: (product: NormalizedProduct) => void;
  onAgentStateChange?: (state: ShoppeeAgentRunningState) => void;
  attachedProduct?: NormalizedProduct | null;
  onClearAttachedProduct?: () => void;
  onClose?: () => void;
  onToggleMaximize?: () => void;
  isExpandedFull?: boolean;
}

export const ShoppeeChatView: React.FC<ShoppeeChatViewProps> = ({
  embedded = false,
  cart: propCart,
  onUpdateCart: propOnUpdateCart,
  onOpenCartModal: propOnOpenCartModal,
  onOpenCheckoutModal: propOnOpenCheckoutModal,
  onSelectProduct: propOnSelectProduct,
  onAgentStateChange,
  attachedProduct,
  onClearAttachedProduct,
  onClose,
  onToggleMaximize,
  isExpandedFull = false,
}) => {
  // ── CART SYNC ──
  const [localCart, setLocalCart] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('arc_web_cart');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const cart = propCart !== undefined ? propCart : localCart;

  const onUpdateCart = useCallback((nextCart: any[]) => {
    if (propOnUpdateCart) {
      propOnUpdateCart(nextCart);
    } else {
      setLocalCart(nextCart);
      try {
        localStorage.setItem('arc_web_cart', JSON.stringify(nextCart));
        window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: nextCart }));
      } catch {}
    }
  }, [propOnUpdateCart]);

  useEffect(() => {
    const handleCartSync = () => {
      try {
        const saved = localStorage.getItem('arc_web_cart');
        if (saved) setLocalCart(JSON.parse(saved));
      } catch {}
    };
    window.addEventListener('arc-cart-updated', handleCartSync);
    return () => window.removeEventListener('arc-cart-updated', handleCartSync);
  }, []);

  const onOpenCartModal = useCallback(() => {
    if (propOnOpenCartModal) propOnOpenCartModal();
    else window.dispatchEvent(new CustomEvent('arc-open-cart'));
  }, [propOnOpenCartModal]);

  const onSelectProduct = useCallback((product: NormalizedProduct) => {
    if (propOnSelectProduct) propOnSelectProduct(product);
    else window.dispatchEvent(new CustomEvent('arc-open-product', { detail: { product } }));
  }, [propOnSelectProduct]);

  // ── ATTACHED PRODUCT & MENUS ──
  const [internalAttachedProduct, setInternalAttachedProduct] = useState<NormalizedProduct | null>(null);
  const activeAttachedProduct = attachedProduct !== undefined ? attachedProduct : internalAttachedProduct;
  const setAttachedProduct = (p: NormalizedProduct | null) => {
    setInternalAttachedProduct(p);
    if (!p && onClearAttachedProduct) onClearAttachedProduct();
  };

  useEffect(() => {
    if (attachedProduct) setInternalAttachedProduct(attachedProduct);
  }, [attachedProduct]);

  useEffect(() => {
    const handleTagProduct = (e: any) => {
      const p = e.detail?.product || e.detail;
      if (p && (p.title || p.id)) {
        const norm: NormalizedProduct = {
          id: p.id || '',
          variantId: p.variantId || p.id || '',
          sku: p.sku || '',
          title: p.title || '',
          handle: p.handle || '',
          price: p.price || '',
          numericPrice: p.numericPrice || 0,
          basePrice: p.basePrice || p.price || '',
          baseNumericPrice: p.baseNumericPrice || p.numericPrice || 0,
          profitNumeric: p.profitNumeric || 0,
          image: p.image || p.thumbnail || '',
          images: p.images || (p.image ? [p.image] : []),
          vendor: p.vendor || '',
          inStock: p.inStock ?? true,
          link: p.link || `/electronics/product/${p.handle || p.id || ''}`,
          ...p
        };
        setInternalAttachedProduct(norm);
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);
      }
    };

    window.addEventListener('shoppee-tag-product', handleTagProduct);
    window.addEventListener('mention-to-ai', handleTagProduct);
    return () => {
      window.removeEventListener('shoppee-tag-product', handleTagProduct);
      window.removeEventListener('mention-to-ai', handleTagProduct);
    };
  }, []);

  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [isSlashMenuOpen, setIsSlashMenuOpen] = useState(false);
  const [isPlusMenuOpen, setIsPlusMenuOpen] = useState(false);
  const [slashFilter, setSlashFilter] = useState('');
  const [activeSlashCommand, setActiveSlashCommand] = useState<ShoppeeSlashCommand | null>(null);

  // ── MESSAGES & STATE ──
  const [inputValue, setInputValue] = useState('');
  const [selectedModel, setSelectedModel] = useState<'Balanced' | 'Speed' | 'Pro'>('Balanced');
  const [isThinking, setIsThinking] = useState(false);
  const [activeToolPill, setActiveToolPill] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const runningItemsRef = useRef<AgentRunningItem[]>([]);

  const broadcastRunningStatus = (
    isRunning: boolean, 
    actionName: string, 
    newProduct?: { id: string; title: string; image?: string }
  ) => {
    if (newProduct && newProduct.title) {
      const exists = runningItemsRef.current.some(it => it.id === newProduct.id || it.title === newProduct.title);
      if (!exists) {
        runningItemsRef.current = [newProduct, ...runningItemsRef.current].slice(0, 5);
      }
    }
    if (onAgentStateChange) {
      onAgentStateChange({
        isRunning,
        actionName,
        items: [...runningItemsRef.current],
        activeItemIndex: 0
      });
    }
  };

  // Load chat history & sync seamlessly across Web, IDE, and Mobile
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem('arc_shoppee_chat_cache');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) setMessages(parsed);
      }
    } catch {}

    const handleCloudChatSync = (e: any) => {
      const msgs = e.detail;
      if (Array.isArray(msgs) && msgs.length > 0) {
        setMessages(msgs);
      }
    };
    window.addEventListener('arc-shoppee-chat-synced', handleCloudChatSync);

    // Initial discrete conditional check
    arcCloudSync.syncFromCloud();

    return () => {
      window.removeEventListener('arc-shoppee-chat-synced', handleCloudChatSync);
    };
  }, []);

  const persistSessionMessages = (msgs: AgentMessage[]) => {
    setMessages(msgs);
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(msgs));
      localStorage.setItem('arc_shoppee_chat_cache', JSON.stringify(msgs));
    } catch {}
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const slashMatch = val.match(/^\/([a-zA-Z0-9_-]+)\s*(.*)/s);
    if (slashMatch && val.includes(' ')) {
      const typedWord = slashMatch[1].toLowerCase();
      const matched = ALL_SLASH_COMMANDS.find(c => 
        c.cmd.toLowerCase() === `/${typedWord}` || c.label.toLowerCase() === typedWord
      );
      if (matched) {
        setActiveSlashCommand(matched);
        setInputValue(slashMatch[2] || '');
        setIsSlashMenuOpen(false);
        if (inputRef.current) inputRef.current.style.height = 'auto';
        return;
      }
    }

    setInputValue(val);
    if (val.startsWith('/')) {
      setIsSlashMenuOpen(true);
      setSlashFilter(val.slice(1).trim());
    } else {
      if (isSlashMenuOpen) setIsSlashMenuOpen(false);
    }
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) {
      // Modern CSS field-sizing: content handles vertical expansion without layout thrashing
    } else if (inputRef.current) {
      inputRef.current.style.height = 'auto';
      const scrollHeight = inputRef.current.scrollHeight;
      inputRef.current.style.height = `${Math.min(scrollHeight, 120)}px`;
      inputRef.current.style.overflowY = scrollHeight > 120 ? 'auto' : 'hidden';
    }
  };

  const handleSendMessage = async (textToSend?: string) => {
    const rawText = (textToSend !== undefined ? textToSend : inputValue).trim();
    const command = activeSlashCommand;
    if (textToSend === undefined) setActiveSlashCommand(null);

    if ((!rawText && !activeAttachedProduct && !command) || isThinking) return;

    const currentAttached = activeAttachedProduct;
    setAttachedProduct(null);

    let userText = rawText;
    if (command && textToSend === undefined) {
      userText = rawText ? `${command.label}: ${rawText}` : `${command.label}`;
    } else if (!userText && currentAttached) {
      userText = `Inquire about ${currentAttached.title}`;
    }

    const userTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const userMsg: AgentMessage = {
      id: `usr_${Date.now()}`,
      sender: 'user',
      text: userText,
      timestamp: userTimestamp
    };

    const asstMsgId = `asst_${Date.now()}`;
    const initialAsstMsg: AgentMessage = {
      id: asstMsgId,
      sender: 'shoppee',
      text: '',
      timestamp: userTimestamp
    };

    const nextMessages = [...messages, userMsg, initialAsstMsg];
    persistSessionMessages(nextMessages);
    setInputValue('');
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
      inputRef.current.style.overflowY = 'hidden';
    }
    setIsSlashMenuOpen(false);
    setIsPlusMenuOpen(false);
    setIsThinking(true);
    setActiveToolPill(null);
    broadcastRunningStatus(true, 'Analyzing request...');

    const commandPrefix = command ? `${command.cmd} ` : '';
    const baseText = rawText || (command ? command.cmd : '');
    const combinedPrompt = commandPrefix && !baseText.startsWith('/') ? `${commandPrefix}${baseText}` : baseText;

    const finalPrompt = currentAttached
      ? (combinedPrompt
          ? `[Component Attached: ${currentAttached.title} | Price: ${currentAttached.price} | ID: ${currentAttached.id}]: ${combinedPrompt}`
          : `Provide detailed technical specifications, pinouts, voltage ratings, and application notes for ${currentAttached.title} (${currentAttached.price}).`)
      : combinedPrompt;

    try {
      const response = await ShoppeeAgentService.executeAgentTurn({
        prompt: finalPrompt,
        model: selectedModel,
        cart,
        onUpdateCart,
        onSelectProduct,
        onOpenCartModal,
        onLogStep: (step) => {
          if (step.status === 'running') {
            setActiveToolPill(step.title);
            let actionLabel = step.title;
            if (step.tool === 'search_products') actionLabel = 'Searching catalog...';
            else if (step.tool === 'add_to_cart') actionLabel = 'Adding to cart...';
            else if (step.tool === 'compare_products') actionLabel = 'Comparing components...';
            else if (step.tool === 'calculate_bom_quote') actionLabel = 'Auditing BOM manifest...';
            else if (step.tool === 'get_datasheet_pinout') actionLabel = 'Reading pinouts...';
            else if (step.tool === 'manage_cart') actionLabel = 'Inspecting cart...';
            broadcastRunningStatus(true, actionLabel);
          } else {
            setActiveToolPill(null);
            if (step.details?.product) {
              broadcastRunningStatus(true, `Adding ${step.details.product.title.slice(0, 16)}...`, {
                id: step.details.product.id,
                title: step.details.product.title,
                image: step.details.product.image
              });
            }
          }
        },
        onStreamChunk: (accumulated) => {
          setMessages(prev => prev.map(m => m.id === asstMsgId ? { ...m, text: accumulated } : m));
        }
      });

      broadcastRunningStatus(true, 'Action completed');
      setTimeout(() => broadcastRunningStatus(false, 'Ready'), 3000);

      setMessages(prev => {
        const finalMsgs = prev.map(m => m.id === asstMsgId ? response : m);
        try { 
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(finalMsgs)); 
          localStorage.setItem('arc_shoppee_chat_cache', JSON.stringify(finalMsgs));
        } catch {}
        // Cloud sync triggered ONLY once AI completes its complete response (infrequent, single call)
        arcCloudSync.pushPatch({ shoppee_chat: finalMsgs });
        return finalMsgs;
      });
    } catch (err: any) {
      broadcastRunningStatus(false, 'Ready');
      setMessages(prev => {
        const finalMsgs = prev.map(m => m.id === asstMsgId ? {
          id: asstMsgId,
          sender: 'shoppee' as const,
          text: `⚠️ Error executing command: ${err.message || 'Please check connection'}`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        } : m);
        try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(finalMsgs)); } catch {}
        return finalMsgs;
      });
    } finally {
      setIsThinking(false);
      setActiveToolPill(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent?.isComposing || e.isComposing || (e as any).keyCode === 229) {
      return;
    }
    if (isSlashMenuOpen && (e.key === 'Tab' || e.key === 'Enter') && filteredSlashCommands.length > 0) {
      e.preventDefault();
      setActiveSlashCommand(filteredSlashCommands[0]);
      setInputValue('');
      setIsSlashMenuOpen(false);
      return;
    }
    if (e.key === 'Backspace' && !inputValue && activeSlashCommand) {
      setActiveSlashCommand(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleAddProductToCart = (product: NormalizedProduct) => {
    const existing = cart.find(it => it.id === product.id);
    let updated;
    if (existing) {
      updated = cart.map(it => it.id === product.id ? { ...it, qty: it.qty + 1 } : it);
    } else {
      updated = [...cart, {
        id: product.id,
        variantId: product.variantId,
        sku: product.sku,
        title: product.title,
        price: product.price,
        numericPrice: product.numericPrice,
        baseNumericPrice: product.baseNumericPrice,
        qty: 1,
        image: product.image,
        link: product.link,
        inStock: product.inStock
      }];
    }
    onUpdateCart(updated);
  };

  const filteredSlashCommands = ALL_SLASH_COMMANDS.filter(c => 
    !slashFilter || 
    c.cmd.toLowerCase().includes(slashFilter.toLowerCase()) || 
    c.label.toLowerCase().includes(slashFilter.toLowerCase())
  );

  return (
    <div className={`flex flex-col ${!isArcIDE ? 'bg-[#F8FAFC]' : 'bg-panel'} border-none select-none overflow-hidden relative w-full h-full`}>
      {/* Header */}
      <div className={`px-4 py-2.5 ${!isArcIDE ? 'bg-white' : 'bg-panel'} flex items-center justify-between border-none shrink-0 select-none z-20 ${embedded ? 'h-14' : ''}`}>
        <div className="flex items-center gap-2.5">
          <ShoppeeTagIcon size={22} />
          <div>
            <h3 className="text-sm font-bold text-text-primary tracking-tight leading-none">
              Shoppee Agent
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-1 text-text-secondary">
          <button
            type="button"
            onClick={() => {
              arcCloudSync.clearShoppeeChat();
              setMessages([]);
            }}
            className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer border-none bg-transparent"
            title="Clear chat"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          {!embedded && onToggleMaximize && (
            <button
              type="button"
              onClick={onToggleMaximize}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer border-none bg-transparent"
              title={isExpandedFull ? "Restore size" : "Maximize view"}
            >
              {isExpandedFull ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}

          {!embedded && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer border-none bg-transparent"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Smooth Fade Gradient Mask */}
      <div className="pointer-events-none absolute top-[52px] left-0 right-0 h-6 bg-gradient-to-b from-[var(--bg-panel)] to-transparent z-10" />

      {/* Messages Scroll Area */}
      <div 
        className="flex-1 overflow-y-auto px-4 py-2 space-y-4 overscroll-contain no-scrollbar shoppee-scroll"
        style={{ overscrollBehavior: 'contain', scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-4 py-8 space-y-6">
            <div className="w-14 h-14 rounded-full bg-card p-2 flex items-center justify-center shadow-lg">
              <ShoppeeTagIcon size={36} />
            </div>
            <h3 className="text-base font-bold text-text-primary tracking-tight">
              Electronics Procurement Agent
            </h3>

            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-lg">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt.id}
                  type="button"
                  onClick={() => handleSendMessage(prompt.query)}
                  className="flex items-center gap-3 p-3 rounded-2xl bg-card hover:bg-elevated text-left transition-all border-none cursor-pointer shadow-sm group"
                >
                  <div 
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-inner"
                    style={{ backgroundColor: prompt.bgColor }}
                  >
                    <prompt.icon className="w-4 h-4" style={{ color: prompt.color }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-text-primary truncate">
                      {prompt.title}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className="space-y-2">
              {msg.sender === 'user' ? (
                <div className="flex flex-col items-end group/user-shoppee">
                  <div className={`max-w-[85%] rounded-2xl rounded-br-sm px-4 py-2.5 text-[13.5px] shadow-sm ${isArcIDE ? 'bg-[#1C1E26] text-text-primary' : 'bg-[#2563EB] text-white'}`}>
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.text}</p>
                  </div>
                  <div className="text-[10px] text-text-secondary mt-1 pr-1 font-sans opacity-0 group-hover/user-shoppee:opacity-100 transition-opacity">
                    {msg.timestamp}
                  </div>
                </div>
              ) : (
                <div className="flex gap-2.5 max-w-full">
                  <div className="w-7 h-7 rounded-full bg-card flex items-center justify-center shrink-0 mt-0.5 overflow-hidden p-1">
                    <ShoppeeTagIcon size={20} />
                  </div>
                  <div className="flex-1 min-w-0 bg-card rounded-2xl p-3.5 shadow-md">
                    <ShoppeeMarkdownRenderer content={msg.text} />

                    {msg.products && msg.products.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {msg.products.map(p => (
                          <ShoppeeProductCard
                            key={p.id}
                            dataString={p.id}
                            titleHint={p.title}
                            priceHint={p.price}
                            imageHint={p.image}
                            vendorHint={p.vendor}
                            onSelectProduct={onSelectProduct}
                            onAddToCart={handleAddProductToCart}
                          />
                        ))}
                      </div>
                    )}

                    {msg.bomQuote && msg.products && msg.products.length > 0 && (
                      <ShoppeeBasketCard
                        name="Project Hardware BOM"
                        items={msg.products.map(p => p.id)}
                        onSelectProduct={onSelectProduct}
                        onAddToCart={handleAddProductToCart}
                      />
                    )}

                    <div className="text-[9.5px] text-text-secondary font-sans mt-1.5 opacity-70">
                      {msg.timestamp}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))
        )}

        {isThinking && (
          <div className="flex items-center gap-2.5 text-xs text-accent-amber bg-card rounded-2xl px-4 py-3 max-w-[90%] border-none shadow-md">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-amber shrink-0" />
            <span className="truncate">{activeToolPill || 'Searching Shopify catalog & checking stock...'}</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input Capsule Area */}
      <div className="p-3 bg-panel border-none shrink-0 relative z-20">
        <div className="pointer-events-none absolute -top-6 left-0 right-0 h-6 bg-gradient-to-t from-[var(--bg-panel)] to-transparent z-10" />

        {(isSlashMenuOpen || isPlusMenuOpen || isModelDropdownOpen) && (
          <div
            className="fixed inset-0 z-40 bg-transparent"
            onClick={() => {
              setIsSlashMenuOpen(false);
              setIsPlusMenuOpen(false);
              setIsModelDropdownOpen(false);
            }}
          />
        )}
        
        {/* Slash Menu */}
        <AnimatePresence>
          {isSlashMenuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              className="absolute bottom-full left-3 right-3 mb-2 max-h-72 bg-card rounded-2xl shadow-popup p-2 z-50 border-none overflow-y-auto no-scrollbar"
            >
              <div className="py-1 space-y-0.5">
                {filteredSlashCommands.map((item) => (
                  <button
                    key={item.cmd}
                    type="button"
                    onClick={() => {
                      setActiveSlashCommand(item);
                      setInputValue('');
                      setIsSlashMenuOpen(false);
                      inputRef.current?.focus();
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-bg-hover text-left transition-colors cursor-pointer bg-transparent border-none text-text-primary"
                  >
                    <div className="w-7 h-7 rounded-lg bg-elevated flex items-center justify-center shrink-0">
                      <item.icon className="w-4 h-4" style={{ color: item.color }} />
                    </div>
                    <span className="text-xs font-semibold text-text-primary flex-1">
                      {item.label}
                    </span>
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Input Capsule */}
        <div className={`p-2.5 sm:p-3 rounded-[24px] ${!isArcIDE ? 'bg-[#F1F5F9]' : 'bg-card'} shadow-sm border-none flex flex-col gap-1.5 transition-all`}>
          {(activeAttachedProduct || activeSlashCommand) && (
            <div className="flex items-center gap-2 flex-wrap">
              {activeAttachedProduct && (
                <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-panel border-none shadow-sm max-w-full self-start">
                  <div className="w-7 h-7 rounded-lg bg-app p-0.5 overflow-hidden flex items-center justify-center shrink-0">
                    <img src={activeAttachedProduct.image} alt="" className="w-full h-full object-contain" />
                  </div>
                  <span className="text-xs font-semibold text-text-primary truncate max-w-[180px]">
                    {activeAttachedProduct.title}
                  </span>
                  <button type="button" onClick={() => setAttachedProduct(null)} className="p-0.5 text-text-secondary hover:text-text-primary border-none bg-transparent cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {activeSlashCommand && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-panel border-none shadow-sm">
                  <activeSlashCommand.icon className="w-3.5 h-3.5" style={{ color: activeSlashCommand.color }} />
                  <span className="text-xs font-bold text-text-primary">{activeSlashCommand.label}</span>
                  <button type="button" onClick={() => setActiveSlashCommand(null)} className="p-0.5 text-text-secondary hover:text-text-primary border-none bg-transparent cursor-pointer">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
          )}

          <textarea
            ref={inputRef}
            rows={1}
            value={inputValue}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            style={{ fieldSizing: 'content', minHeight: '26px', maxHeight: '120px', resize: 'none', border: 'none', outline: 'none' } as any}
            placeholder={
              activeAttachedProduct 
                ? `Ask about ${activeAttachedProduct.title.slice(0, 24)}...` 
                : activeSlashCommand
                  ? `Message for ${activeSlashCommand.label}...`
                  : "Search parts, compare, manage BOM..."
            }
            disabled={isThinking}
            className="w-full bg-transparent border-none outline-none ring-0 shadow-none resize-none font-sans text-xs sm:text-sm text-text-primary placeholder:text-text-secondary px-1 py-1 leading-relaxed overflow-hidden no-scrollbar"
          />

          <div className="flex items-center justify-between pt-1 border-none">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => { setIsSlashMenuOpen(!isSlashMenuOpen); setIsPlusMenuOpen(false); }}
                className="w-7 h-7 rounded-full text-xs font-sans font-bold flex items-center justify-center transition-colors border-none cursor-pointer bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary"
                title="Slash commands"
              >
                /
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
                className="px-2.5 py-1 rounded-full bg-elevated hover:bg-elevated-hover text-text-secondary text-[11px] font-medium flex items-center gap-1 cursor-pointer border-none transition-colors"
              >
                <span>{selectedModel}</span>
                <ChevronDown className="w-3 h-3 text-text-secondary" />
              </button>

              <button
                type="button"
                onClick={() => handleSendMessage()}
                disabled={(!inputValue.trim() && !activeAttachedProduct && !activeSlashCommand) || isThinking}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all border-none cursor-pointer shadow-md ${
                  (inputValue.trim() || activeAttachedProduct || activeSlashCommand) && !isThinking
                    ? 'bg-primary hover:bg-primary-hover text-on-primary shadow-[0_2px_12px_rgba(37,99,235,0.4)]'
                    : 'bg-elevated text-text-secondary cursor-not-allowed'
                }`}
                title="Send message"
              >
                <ArrowUp className="w-4 h-4 stroke-[2.5]" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
