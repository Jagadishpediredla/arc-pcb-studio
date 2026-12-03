import { useState, useEffect, useCallback, useMemo } from "react";
import { NormalizedProduct } from "../../../services/ecommerce";
import { executeUcpAction } from "../../ArcWorld/storefront/services/api";
import { writeProjectUploadFile, getProjectFilePath } from "../../ArcWorld/storefront/services/ucpStorage";
import { parseBomFile, parseRawBomText } from "./bomFileParser";

export interface StorefrontBomItem {
  part_name: string;
  name?: string;
  qty: number;
  product_id?: string | null;
  handle?: string;
  matched_name?: string;
  price?: string;
  image?: string;
  in_stock?: boolean;
  status?: "found" | "not_found";
  designator?: string;
  mpn?: string;
  notes?: string;
}

export interface BomSourceFileMeta {
  file_name: string;
  file_type?: string;
  saved_path?: string;
  uploaded_at?: string;
  row_count?: number;
  detected_columns?: string[];
}

export function useStorefrontBom() {
  const [bomItems, setBomItems] = useState<StorefrontBomItem[]>([]);
  const [bomRawText, setBomRawText] = useState<string>("");
  const [bomSourceFile, setBomSourceFile] = useState<BomSourceFileMeta | null>(null);
  const [bomFilePath, setBomFilePath] = useState<string | null>(() => getProjectFilePath("ucp_bom_manifest"));
  const [isBomLoading, setIsBomLoading] = useState<boolean>(true);
  const [isBomMutating, setIsBomMutating] = useState<boolean>(false);
  const [bomStatusMessage, setBomStatusMessage] = useState<string>("");

  const applyBomPayload = useCallback((res: any) => {
    const out = res?.output || res || {};
    if (Array.isArray(out.items)) {
      setBomItems(out.items);
    }
    if (out.raw_text !== undefined) {
      setBomRawText(String(out.raw_text || ""));
    }
    if (out.source_file !== undefined) {
      setBomSourceFile(out.source_file || null);
    }
    if (out.bom_file_path !== undefined) {
      setBomFilePath(out.bom_file_path || null);
    }
  }, []);

  const refreshBom = useCallback(async () => {
    setIsBomLoading(true);
    try {
      const res = await executeUcpAction("manage_bom", { action: "get" });
      if (res?.status === "success") {
        applyBomPayload(res);
      }
    } catch (err) {
      console.error("[StorefrontBOM] Failed to load BOM:", err);
    } finally {
      setIsBomLoading(false);
    }
  }, [applyBomPayload]);

  useEffect(() => {
    refreshBom();
  }, [refreshBom]);

  useEffect(() => {
    const onUcpUpdate = (e: any) => {
      if (e?.detail?.key === "ucp_bom_manifest") {
        refreshBom();
      }
    };
    window.addEventListener("ucp-state-updated", onUcpUpdate);
    return () => window.removeEventListener("ucp-state-updated", onUcpUpdate);
  }, [refreshBom]);

  const addPartToBom = useCallback(
    async (
      part:
        | NormalizedProduct
        | { name: string; qty?: number; product_id?: string; handle?: string; notes?: string },
      qtyOverride?: number
    ) => {
      setIsBomMutating(true);
      setBomStatusMessage("");
      try {
        const isProduct = "title" in part;
        const itemPayload = isProduct
          ? {
              name: part.title,
              part_name: part.title,
              product_id: part.id,
              handle: part.handle,
              qty: qtyOverride || 1,
            }
          : {
              name: part.name,
              part_name: part.name,
              ...(part.product_id ? { product_id: part.product_id } : {}),
              ...(part.handle ? { handle: part.handle } : {}),
              ...(part.notes ? { notes: part.notes } : {}),
              qty: qtyOverride || part.qty || 1,
            };

        const res = await executeUcpAction("manage_bom", {
          action: "add",
          items: [itemPayload],
        });
        if (res?.status === "success") {
          applyBomPayload(res);
          setBomStatusMessage(`Added ${itemPayload.name} to BOM`);
        }
        return res;
      } finally {
        setIsBomMutating(false);
      }
    },
    [applyBomPayload]
  );

  const importBomFile = useCallback(
    async (file: File) => {
      setIsBomMutating(true);
      setBomStatusMessage("Parsing BOM file...");
      try {
        const parsed = await parseBomFile(file);
        const savedPath = await writeProjectUploadFile(file.name, parsed.rawText);
        const sourceMeta: BomSourceFileMeta = {
          file_name: parsed.fileName,
          file_type: parsed.fileType,
          saved_path: savedPath,
          uploaded_at: new Date().toISOString(),
          row_count: parsed.items.length,
          detected_columns: parsed.detectedColumns,
        };

        const res = await executeUcpAction("manage_bom", {
          action: "replace",
          items: parsed.items,
          raw_text: parsed.rawText,
          source_file: sourceMeta,
        });
        if (res?.status === "success") {
          applyBomPayload(res);
          const found = res.output?.found_count ?? 0;
          setBomStatusMessage(`Imported ${parsed.items.length} parts (${found} catalog matches) from ${file.name}`);
        }
        return { parsed, savedPath, res };
      } catch (err: any) {
        setBomStatusMessage(`Upload error: ${err?.message || "Could not parse BOM file"}`);
        return null;
      } finally {
        setIsBomMutating(false);
      }
    },
    [applyBomPayload]
  );

  const importRawBomText = useCallback(
    async (text: string, mode: "add" | "replace" = "add") => {
      const parsed = parseRawBomText(text, "pasted_bom.txt");
      if (parsed.items.length === 0) {
        setBomStatusMessage("No BOM rows detected in input");
        return null;
      }
      setIsBomMutating(true);
      setBomStatusMessage("Resolving BOM parts...");
      try {
        const savedPath = await writeProjectUploadFile("pasted_bom.txt", parsed.rawText);
        const res = await executeUcpAction("manage_bom", {
          action: mode,
          items: parsed.items,
          raw_text: parsed.rawText,
          ...(mode === "replace"
            ? {
                source_file: {
                  file_name: "pasted_bom.txt",
                  file_type: "text",
                  saved_path: savedPath,
                  uploaded_at: new Date().toISOString(),
                  row_count: parsed.items.length,
                },
              }
            : {}),
        });
        if (res?.status === "success") {
          applyBomPayload(res);
          const found = res.output?.found_count ?? 0;
          setBomStatusMessage(`Added ${parsed.items.length} parts (${found} matched)`);
        }
        return res;
      } finally {
        setIsBomMutating(false);
      }
    },
    [applyBomPayload]
  );

  const updateBomQty = useCallback(
    async (index1Based: number, nextQty: number) => {
      setIsBomMutating(true);
      try {
        const res =
          nextQty <= 0
            ? await executeUcpAction("manage_bom", { action: "remove", index: index1Based })
            : await executeUcpAction("manage_bom", {
                action: "update",
                index: index1Based,
                items: [{ qty: nextQty }],
              });
        if (res?.status === "success") {
          applyBomPayload(res);
        }
      } finally {
        setIsBomMutating(false);
      }
    },
    [applyBomPayload]
  );

  const removeBomItem = useCallback(
    async (index1Based: number) => {
      setIsBomMutating(true);
      try {
        const res = await executeUcpAction("manage_bom", {
          action: "remove",
          index: index1Based,
        });
        if (res?.status === "success") {
          applyBomPayload(res);
        }
      } finally {
        setIsBomMutating(false);
      }
    },
    [applyBomPayload]
  );

  const clearBom = useCallback(async () => {
    setIsBomMutating(true);
    try {
      const res = await executeUcpAction("manage_bom", { action: "clear" });
      if (res?.status === "success") {
        applyBomPayload(res);
        setBomSourceFile(null);
        setBomRawText("");
        setBomStatusMessage("BOM cleared");
      }
    } finally {
      setIsBomMutating(false);
    }
  }, [applyBomPayload]);

  const sendBomToAi = useCallback(
    (onOpenAgent?: () => void, customInstruction?: string) => {
      if (typeof window === "undefined") return;
      onOpenAgent?.();
      window.dispatchEvent(new CustomEvent("arc-open-chat", { detail: { mode: "extensions" } }));

      const label = bomSourceFile?.file_name || "Project BOM";
      const fileRef = bomSourceFile?.saved_path || bomFilePath || "ucp_bom_manifest";
      const previewLines = bomItems
        .slice(0, 20)
        .map((it, idx) => `${idx + 1}. ${it.qty}x ${it.matched_name || it.part_name}${it.notes ? ` (${it.notes})` : ""}`)
        .join("\n");

      window.dispatchEvent(
        new CustomEvent("mention-to-ai", {
          detail: {
            type: "bom-manifest",
            source: "shoppee",
            label,
            path: fileRef,
            content: `BOM File: ${fileRef}\nItems (${bomItems.length}):\n${previewLines || bomRawText.slice(0, 1200)}`,
            color: "#38bdf8",
            icon: "receipt_long",
          },
        })
      );

      const promptText =
        customInstruction ||
        `Inspect my Project BOM from ${fileRef} using manage_bom(action="get"). Restructure and normalize any messy part names, resolve missing or unlinked components against the Arc Electronics catalog, check stock/pricing, and update the BOM cleanly.`;

      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent("chat-prefill-input", {
            detail: { text: promptText, replace: true, autoSend: true },
          })
        );
      }, 250);
    },
    [bomFilePath, bomItems, bomRawText, bomSourceFile]
  );

  const bomTotalQty = useMemo(
    () => bomItems.reduce((sum, it) => sum + (Number(it.qty) || 1), 0),
    [bomItems]
  );

  const bomResolvedCount = useMemo(
    () => bomItems.filter((it) => it.status === "found").length,
    [bomItems]
  );

  const bomEstimatedSubtotal = useMemo(
    () =>
      bomItems.reduce((sum, it) => {
        const n = parseFloat(String(it.price || "0").replace(/[^\d.]/g, ""));
        return sum + (Number.isFinite(n) ? n * (Number(it.qty) || 1) : 0);
      }, 0),
    [bomItems]
  );

  return {
    bomItems,
    bomRawText,
    bomSourceFile,
    bomFilePath,
    isBomLoading,
    isBomMutating,
    bomStatusMessage,
    bomTotalQty,
    bomResolvedCount,
    bomEstimatedSubtotal,
    refreshBom,
    addPartToBom,
    importBomFile,
    importRawBomText,
    updateBomQty,
    removeBomItem,
    clearBom,
    sendBomToAi,
  };
}
