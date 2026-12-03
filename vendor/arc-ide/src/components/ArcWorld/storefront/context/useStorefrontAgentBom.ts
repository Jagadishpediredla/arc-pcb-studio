import React, { useState, useCallback, useRef, useEffect } from "react";
import { safeFetch } from "../services/api";
import { adkClient } from "../../../../services/adk/adkClient";
import { useFileZustandStore } from "../../../../store/FileStore";

interface UseStorefrontAgentBomProps {
  cartId: string | null;
  cartItems: any[];
  wishlist: any[];
  searchQuery: string;
  fetchCart: (basketName?: string) => Promise<void>;
  showToast: (message: string, type?: "success" | "info") => void;
  closeAllModals: () => void;
  VENDORS: { id: string; name: string }[];
  setSearchResults: React.Dispatch<React.SetStateAction<any[]>>;
  setCurrentQuery: (q: string) => void;
  setIsLoading: (l: boolean) => void;
}

export function useStorefrontAgentBom({
  cartId,
  cartItems,
  wishlist,
  searchQuery,
  fetchCart,
  showToast,
  closeAllModals,
  VENDORS,
  setSearchResults,
  setCurrentQuery,
  setIsLoading,
}: UseStorefrontAgentBomProps) {
  // BOM States
  const [isBomOpen, setIsBomOpen] = useState(false);
  const [bomText, setBomText] = useState("");
  const [isProcessingBom, setIsProcessingBom] = useState(false);
  const [bomResult, setBomResult] = useState<any | null>(null);
  const [selectedBomItems, setSelectedBomItems] = useState<Set<string>>(new Set());

  // Agent States
  const [isAgentOpen, setIsAgentOpen] = useState(false);
  const [agentInput, setAgentInput] = useState("");
  const [agentMessages, setAgentMessages] = useState<any[]>([]);
  const [isAgentLoading, setIsAgentLoading] = useState(false);

  const isInternalUpdate = useRef(false);

  const fetchBom = useCallback(async () => {
    try {
      const data = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "manage_bom",
          input: { action: "get" },
        }),
      });
      if (data.status === "success") {
        isInternalUpdate.current = true;
        const payload = data.output || data;
        const items = Array.isArray(payload.items) ? payload.items : [];
        setBomResult({
          items,
          source_file: payload.source_file || null,
          bom_file_path: payload.bom_file_path || null,
        });
        if (payload.raw_text !== undefined) setBomText(payload.raw_text);
      }
    } catch (err) {
      console.error("Failed to fetch BOM", err);
    }
  }, []);

  // Debounced Autosave: Only write to disk after user stops typing (3s delay)
  useEffect(() => {
    if (!isBomOpen) return;
    if (isInternalUpdate.current) {
      isInternalUpdate.current = false;
      return;
    }
    
    const timeout = setTimeout(async () => {
      try {
        await safeFetch("/ucp/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "manage_bom",
            input: { raw_text: bomText, silent: true },
          }),
        });
      } catch (err) {
        console.error("Failed to sync BOM text", err);
      }
    }, 3000);

    return () => clearTimeout(timeout);
  }, [bomText, isBomOpen]);

  const handleUpdateBomText = useCallback(async (text: string) => {
    setBomText(text);
  }, []);

  useEffect(() => {
    fetchBom();
  }, [fetchBom]);

  // Reactive Sync: Listen for updates from background tool calls
  useEffect(() => {
    const handleUpdate = (e: any) => {
      const { key } = e.detail;
      if (key === 'ucp_baskets') fetchCart();
      if (key === 'ucp_bom_manifest') fetchBom();
    };
    window.addEventListener('ucp-state-updated', handleUpdate);
    return () => window.removeEventListener('ucp-state-updated', handleUpdate);
  }, [fetchCart, fetchBom]);

  const handleAgentParseBom = useCallback(async (text: string) => {
    setIsProcessingBom(true);
    setBomResult(null);

    try {
      const parseData = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "agent_parse_bom",
          input: { bom_text: text },
        }),
      });

      if (parseData.status !== "success") {
        throw new Error(parseData.message || "Failed to parse BOM");
      }

      const items = parseData.output.items;
      if (!items || items.length === 0) {
        throw new Error("No items found in BOM");
      }

      const processData = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "process_bom",
          input: { items, silent: true },
        }),
      });

      if (processData.status === "success") {
        setBomResult(processData.output);
        const allIds = new Set<string>();
        processData.output.vendor_orders?.forEach((vendor: any) => {
          vendor.items.forEach((item: any) => {
            allIds.add(
              item.product_id || item.id || item.link || item.part_name,
            );
          });
        });
        setSelectedBomItems(allIds);
      } else {
        throw new Error(processData.message || "Failed to process BOM");
      }
    } catch (err: any) {
      console.error("Agent BOM parse failed", err);
      showToast(
        `Failed to autonomously source the BOM: ${err.message}`,
        "info",
      );
    } finally {
      setIsProcessingBom(false);
    }
  }, [showToast]);

  const handleProcessBom = useCallback(async () => {
    if (!bomText.trim()) return;
    handleAgentParseBom(bomText);
  }, [bomText, handleAgentParseBom]);

  const handleClearBom = useCallback(async () => {
    setBomResult(null);
    setBomText("");
    try {
      await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "manage_bom",
          input: { action: "clear" },
        }),
      });
      showToast("BOM manifest cleared", "info");
    } catch (err) {
      console.error("Failed to clear BOM", err);
    }
  }, [showToast]);

  const handleAgentChat = useCallback(async (
    e?: React.FormEvent,
    overrideInput?: string,
  ) => {
    if (e) e.preventDefault();
    const input = (overrideInput || agentInput).trim();
    if (!input || isAgentLoading) return;

    const userMessage = { role: "user", content: input };
    const assistantId = `assistant_${Date.now()}`;
    
    setAgentMessages((prev) => [
      ...prev, 
      userMessage,
      { role: "assistant", content: "", id: assistantId, isStreaming: true }
    ]);
    
    if (!overrideInput) setAgentInput("");
    setIsAgentLoading(true);

    let accumulatedResponse = "";

    try {
      await adkClient.streamChat({
        message: input,
        sessionId: cartId || undefined,
        mode: "shoppee",
        history: agentMessages.map(m => ({
          role: m.role === "user" ? "user" : "model",
          text: m.content
        })),
        blocks: [
          { type: "cart", content: JSON.stringify(cartItems) },
          { type: "wishlist", content: JSON.stringify(wishlist) },
          { type: "bom", content: JSON.stringify(bomResult?.items || []) }
        ],
        context: `Current search: ${searchQuery}\nBOM: ${bomText}`,
        systemInstruction: `You are the Arc Shoppee Agent, an expert in industrial electronics procurement and component discovery.
        
        Your primary goal is to help users autonomously source components, analyze datasheets, and optimize their Bill of Materials (BOM).
        
        POWERFUL TOOLS AT YOUR DISPOSAL:
        1. shoppee_search_products: Search global electronics vendors.
        2. shoppee_get_product_details: Retrieve deep specs and inventory.
        3. shoppee_process_bom: Autonomously source BOM items.
        4. shoppee_get_related_products: Get alternatives/complementary parts.
        5. shoppee_compare_products: Compare product IDs side-by-side.
        6. manage_web: Search the web (Tavily).
        
        RENDERING DIRECTIVES:
        - To suggest a product, use: <suggest>{"id":"...", "title":"...", "price":"...", "image":"...", "source":"...", "link":"..."}</suggest>
        - To mention a component by ID, use: [[ITEM:id]]
        - When an item is added to the cart, use: <added>{"id":"...", "title":"...", "price":"...", "image":"...", "source":"...", "link":"..."}</added>
        - To suggest a standalone action, use exactly: [PROPOSAL:{"action":"clear_cart","label":"Empty Basket"}] or [PROPOSAL:{"action":"add_to_bom","label":"Add to BOM","items":[{"product_id":"mb-123","part_name":"ESP32","qty":1}]}]
        - IMPORTANT: DO NOT bold or format [PROPOSAL:] tags. Use the raw text format only.
        
        CONCISE & TOKEN-EFFICIENT DIRECTIVES (CRITICAL):
        - Speak like a clinical, high-density industrial systems engineer.
        - Minimize output tokens. Never include introductory filler, polite greetings, or conversational summaries.
        - Respond immediately with tool calls or high-density technical lists.
        - Complete user requests in the absolute minimum number of turns.`
      }, {
        onToken: (token) => {
          accumulatedResponse += token;
          setAgentMessages((prev) => prev.map(m => 
            (m as any).id === assistantId ? { ...m, content: accumulatedResponse } : m
          ));
        },
        onComplete: (payload) => {
          setIsAgentLoading(false);
          setAgentMessages((prev) => prev.map(m => 
            (m as any).id === assistantId ? { ...m, content: payload.response, isStreaming: false } : m
          ));
          fetchCart();
        },
        onError: (err) => {
          setIsAgentLoading(false);
          setAgentMessages((prev) => prev.map(m => 
            (m as any).id === assistantId 
              ? { ...m, content: (m.content || "") + `\n\n⚠️ **Error**: ${err}`, isStreaming: false } 
              : m
          ));
        }
      } as any);
    } catch (err: any) {
      console.error("Agent chat failed", err);
      setIsAgentLoading(false);
      setAgentMessages((prev) => prev.map(m => 
        (m as any).id === assistantId 
          ? { ...m, content: (m.content || "") + `\n\n⚠️ **Network Error**: ${err.message}`, isStreaming: false } 
          : m
      ));
    } finally {
      setIsAgentLoading(false);
    }
  }, [agentInput, isAgentLoading, agentMessages, cartId, cartItems, wishlist, searchQuery, bomText, fetchCart]);

  const handleMentionToAgent = useCallback((product: any) => {
    try {
      const imgUrl = product.image || product.image_url || product.thumbnail || product.img || "";
      const cleanTitle = (product.title || "Electronic Component").trim();
      showToast(`Added ${cleanTitle.slice(0, 24)}... to chat`, "info");
      
      const simplifiedProduct = {
          id: product.id || product.product_id,
          title: cleanTitle,
          price: product.price,
          image: imgUrl
      };
      
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('mention-to-ai', { 
          detail: { 
              type: 'shoppee-product', 
              content: JSON.stringify(simplifiedProduct, null, 2), 
              label: cleanTitle, 
              source: 'shoppee',
              image: imgUrl,
              thumbnail: imgUrl,
              metadata: {
                source: 'shoppee',
                product: simplifiedProduct,
                image: imgUrl,
                thumbnail: imgUrl
              }
          } 
        }));
      }, 100);
    } catch (err) {
      console.error("Failed to mention to agent", err);
      showToast("Discovery link failed", "info");
    }
  }, [showToast]);

  const handleFindDatasheet = useCallback((productName: string) => {
    try {
      useFileZustandStore.getState().setActiveFile('__datasheet_search__');
    } catch (e) {
      console.warn("Failed to open Datasheet Vault via FileStore", e);
    }
    
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('trigger-datasheet-search', { detail: { query: productName } }));
    }, 200);

    showToast("Opening Datasheet Vault for: " + productName, "info");
  }, [showToast]);

  const handleViewPinout = useCallback((productName: string) => {
    try {
      useFileZustandStore.getState().setActiveFile('__datasheet_search__');
    } catch (e) {
      console.warn("Failed to open Datasheet Vault via FileStore", e);
    }
    
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('trigger-datasheet-search', { detail: { query: productName + " pinout" } }));
    }, 200);

    showToast("Opening Pinout Diagram for: " + productName, "info");
  }, [showToast]);

  const handleAddToBom = useCallback(async (product: any) => {
    const newItemText = `1x ${product.title}`;
    const newText = bomText ? `${bomText}\n${newItemText}` : newItemText;
    setBomText(newText);
    
    setBomResult((prev: any) => {
      const existing = prev?.items || [];
      const newBomItem = {
        part_name: product.title,
        qty: 1,
        status: 'found',
        product_id: product.id,
        matches: [product]
      };
      return { ...prev, items: [...existing, newBomItem] };
    });

    showToast(`Added ${product.title} to BOM`, "success");

    try {
      await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "manage_bom",
          input: { 
            action: "add", 
            items: [{ part_name: product.title, qty: 1, product_id: product.id, status: 'found', matches: [product] }],
            raw_text: newText,
            silent: true 
          },
        }),
      });
    } catch (err) {
      console.error("Failed to persist BOM item", err);
    }
  }, [bomText, showToast]);

  const handleGenerateCode = useCallback(async (productName: string) => {
    setIsAgentOpen(true);
    setAgentInput(`Generate Arduino/C++ driver code snippet for: ${productName}`);
    showToast("Shoppee Agent generating test driver code...", "info");
    setTimeout(() => {
      handleAgentChat(undefined, `Generate a clean, working Arduino/C++ driver code snippet to initialize and test the component: ${productName}. Include pin wiring guide in comments.`);
    }, 300);
  }, [handleAgentChat, showToast]);

  const handleCompareAcrossVendors = useCallback(async (product: any) => {
    setIsLoading(true);
    setCurrentQuery(product.title);
    const otherVendors = VENDORS.filter(v => v.id !== product.source).map(v => v.id);
    
    try {
      const data = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "search_products",
          input: { query: product.title, vendors: otherVendors, page: 1 }
        }),
      });
      if (data.status === "success") {
        setSearchResults(prev => {
          const newProducts = (data.output.products as any[]) || [];
          const existingLinks = new Set(prev.map(p => p.link));
          const uniqueNew = newProducts.filter(p => !existingLinks.has(p.link));
          return [...prev, ...uniqueNew];
        });
        showToast("Comparison search complete", "success");
      }
    } catch (err) {
      console.error("Comparison failed", err);
    } finally {
      setIsLoading(false);
    }
  }, [VENDORS, showToast, setIsLoading, setCurrentQuery, setSearchResults]);

  return {
    isBomOpen,
    setIsBomOpen: (val: boolean) => { if (val) closeAllModals(); setIsBomOpen(val); },
    bomText,
    setBomText,
    handleUpdateBomText,
    isProcessingBom,
    bomResult,
    setBomResult,
    selectedBomItems,
    setSelectedBomItems,
    handleProcessBom,
    handleAgentParseBom,
    handleClearBom,
    handleAddToBom,
    isAgentOpen,
    setIsAgentOpen: (val: boolean) => { if (val) closeAllModals(); setIsAgentOpen(val); },
    agentInput,
    setAgentInput,
    agentMessages,
    isAgentLoading,
    handleAgentChat,
    handleMentionToAgent,
    handleFindDatasheet,
    handleViewPinout,
    handleGenerateCode,
    handleCompareAcrossVendors,
  };
}
