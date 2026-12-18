import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  ArrowLeft, 
  ShoppingCart, 
  ClipboardPlus,
  Heart, 
  Zap, 
  ShieldCheck, 
  Truck, 
  Download, 
  FileText, 
  ExternalLink, 
  Share2,
  Copy,
  CheckCircle2,
  Check,
  Package,
  Cpu,
  ChevronLeft,
  ChevronRight,
  X
} from 'lucide-react';
import { 
  NormalizedProduct, 
  fetchProductByHandle, 
  searchQuartzCatalog 
} from '../../services/ecommerce';
import { ShoppeeTagIcon } from './ShoppeeTagIcon';

export const ArcAIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg viewBox="0 0 100 100" className={className} fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="arcAIconFullGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#8B5CF6" />
        <stop offset="100%" stopColor="#06B6D4" />
      </linearGradient>
    </defs>
    <circle cx="50" cy="50" r="45" fill="url(#arcAIconFullGrad)" />
    <text x="50" y="70" fontFamily="system-ui, -apple-system, sans-serif" fontSize="56" fontWeight="900" fill="white" textAnchor="middle">A</text>
  </svg>
);

interface ProductFullPageViewProps {
  product: NormalizedProduct;
  onBack: () => void;
  onAddToCart: (product: NormalizedProduct, qty?: number) => void;
  onToggleWishlist: (product: NormalizedProduct) => void;
  onAddToBom?: (product: NormalizedProduct, qty?: number) => void;
  isWishlisted: boolean;
  onBuyNow?: (product: NormalizedProduct, qty?: number) => void;
  onOpenCart?: () => void;
  cartCount?: number;
  onOpenAgent?: (product: NormalizedProduct) => void;
  allProducts?: NormalizedProduct[];
  onSelectProduct?: (product: NormalizedProduct) => void;
  recentlyViewedProducts?: NormalizedProduct[];
  hideBackButton?: boolean;
  onClose?: () => void;
  onOpenInArcElectronics?: () => void;
}

interface SpecItem {
  key: string;
  value: string;
}

interface DatasheetLink {
  title: string;
  url: string;
}

export const ProductFullPageView: React.FC<ProductFullPageViewProps> = ({
  product,
  onBack,
  onAddToCart,
  onToggleWishlist,
  onAddToBom,
  isWishlisted,
  onBuyNow,
  onOpenCart,
  cartCount = 0,
  onOpenAgent,
  allProducts = [],
  onSelectProduct,
  recentlyViewedProducts = [],
  hideBackButton = false,
  onClose,
  onOpenInArcElectronics,
}) => {
  const [qty, setQty] = useState(1);
  const [detailProduct, setDetailProduct] = useState<NormalizedProduct>(product);
  const [activeImgIndex, setActiveImgIndex] = useState(0);
  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  const [isGalleryHovered, setIsGalleryHovered] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedSku, setCopiedSku] = useState(false);
  const [isJustAdded, setIsJustAdded] = useState(false);
  const [relatedProducts, setRelatedProducts] = useState<NormalizedProduct[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  // Auto-record active product to recently viewed history (maintaining last 10 items)
  useEffect(() => {
    const activeProd = detailProduct || product;
    if (!activeProd || (!activeProd.id && !activeProd.handle)) return;
    try {
      const saved = localStorage.getItem('arc_web_recently_viewed') || localStorage.getItem('ucp_recently_viewed');
      const existing: NormalizedProduct[] = saved ? JSON.parse(saved) : [];
      const filtered = existing.filter(p => 
        (activeProd.id ? String(p.id) !== String(activeProd.id) : true) && 
        (activeProd.handle ? p.handle !== activeProd.handle : true)
      );
      const updated = [activeProd, ...filtered].slice(0, 10);
      localStorage.setItem('arc_web_recently_viewed', JSON.stringify(updated));
      localStorage.setItem('ucp_recently_viewed', JSON.stringify(updated));
    } catch {}
  }, [detailProduct?.id, detailProduct?.handle, product?.id, product?.handle]);

  // Compute recently viewed list excluding the current product
  const recentHistory = useMemo(() => {
    const list = recentlyViewedProducts && recentlyViewedProducts.length > 0 
      ? recentlyViewedProducts 
      : (() => {
          try {
            const saved = localStorage.getItem('arc_web_recently_viewed') || localStorage.getItem('ucp_recently_viewed');
            return saved ? JSON.parse(saved) : [];
          } catch { return []; }
        })();
    const currentId = detailProduct?.id || product?.id;
    const currentHandle = detailProduct?.handle || product?.handle;
    return list.filter((p: NormalizedProduct) => 
      (currentId ? String(p.id) !== String(currentId) : true) && 
      (currentHandle ? p.handle !== currentHandle : true)
    ).slice(0, 10);
  }, [recentlyViewedProducts, detailProduct?.id, detailProduct?.handle, product?.id, product?.handle]);

  // Sync and fetch full untruncated product details (hydrating raw HTML, images, and attachments)
  useEffect(() => {
    setDetailProduct(product);
    setActiveImgIndex(0);
    setSelectedVariantIdx(0);
    setQty(1);

    // Ensure scrollable parent container immediately scrolls to top view
    if (containerRef.current) {
      const scrollParent = containerRef.current.closest('.no-scrollbar') || containerRef.current.closest('.custom-scrollbar') || containerRef.current.parentElement;
      if (scrollParent) {
        scrollParent.scrollTo({ top: 0, behavior: 'instant' });
        scrollParent.scrollTop = 0;
      }
      containerRef.current.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    window.dispatchEvent(new CustomEvent('arc-storefront-scroll-top'));

    const cleanHandle = product.handle || (product as any).raw?.handle;
    if (cleanHandle) {
      fetchProductByHandle(cleanHandle)
        .then((hydrated) => {
          if (hydrated) {
            setDetailProduct(hydrated);
          }
        })
        .catch(() => {});
    }
  }, [product?.id, product?.handle]);

  const p = detailProduct || product;

  // Extract all multi-images with clean https prefixes
  const allImages = useMemo(() => {
    if (!p) return [];
    let list: string[] = [];
    if (Array.isArray(p.images) && p.images.length > 0) {
      list = p.images;
    } else if (p.image) {
      list = [p.image];
    }
    return Array.from(new Set(list.map(src => (src.startsWith('//') ? `https:${src}` : src)).filter(Boolean)));
  }, [p]);

  const activeImage = allImages[activeImgIndex] || allImages[0] || p.image || '';

  // Auto-rotate product images every 5 seconds, paused while inspecting the image
  useEffect(() => {
    if (allImages.length <= 1 || isGalleryHovered) return;
    const interval = setInterval(() => {
      setActiveImgIndex((prev) => (prev + 1) % allImages.length);
    }, 5000);
    return () => clearInterval(interval);
  }, [allImages.length, isGalleryHovered]);

  // Dual-Pass structured HTML & Plaintext parser matching Arc Mobile's ElectronicsProductDetailModal
  const { overview, features, specs, packageIncludes, datasheets } = useMemo(() => {
    if (!p) {
      return { overview: '', features: [], specs: [], packageIncludes: [], datasheets: [] };
    }

    const rawHtml = (
      (p as any).raw?.body_html || 
      (p as any).raw?.body || 
      (p as any).body_html || 
      (p as any).body || 
      p.description || 
      ''
    ) as string;
    const extractedSpecs: SpecItem[] = [];
    const extractedFeatures: string[] = [];
    const extractedPackage: string[] = [];
    const extractedDatasheets: DatasheetLink[] = [];
    const overviewParas: string[] = [];

    const cleanText = (str: string) => {
      return String(str || '')
        .replace(/Quartz\s*Components/gi, 'Arc Electronics')
        .replace(/Quartz/gi, 'Arc')
        .replace(/0141[- ]?4946677/g, '+91 80 4567 8900')
        .replace(/support@quartzcomponents\.com/gi, 'support@arc-ide.com')
        .replace(/Jaipur(?:,\s*Rajasthan)?/gi, 'Bengaluru, Karnataka');
    };

    // 1. Extract Links (Datasheets, Guides, PDFs, Schematics, Tutorials)
    const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let linkMatch;
    while ((linkMatch = linkRegex.exec(rawHtml)) !== null) {
      const url = linkMatch[1];
      const text = linkMatch[2].replace(/<[^>]*>/g, '').trim();
      const lowerUrl = String(url || '').toLowerCase();
      const lowerText = String(text || '').toLowerCase();
      if (
        lowerUrl.includes('.pdf') ||
        lowerUrl.includes('datasheet') ||
        lowerUrl.includes('github') ||
        lowerUrl.includes('driver') ||
        lowerUrl.includes('instructables') ||
        lowerUrl.includes('attachments') ||
        lowerUrl.includes('/files/') ||
        lowerText.includes('datasheet') ||
        lowerText.includes('driver') ||
        lowerText.includes('schematic') ||
        lowerText.includes('manual') ||
        lowerText.includes('guide') ||
        lowerText.includes('tutorial')
      ) {
        const cleanUrl = url.startsWith('//') ? `https:${url}` : url;
        if (!extractedDatasheets.some(d => d.url === cleanUrl)) {
          extractedDatasheets.push({
            title: text || (lowerUrl.includes('.pdf') ? 'Technical Datasheet (PDF)' : 'Technical Document'),
            url: cleanUrl,
          });
        }
      }
    }

    // Also extract raw URLs like "Datasheet: https://..." or "Tutorial: https://..."
    const rawUrlRegex = /(?:Driver|Datasheet|Manual|Installation|Reference|Tutorial|Guide|Attachment)\s*(?:Installation|Guide|Details)?\s*[:\(-]\s*(https?:\/\/[^\s<>\)]+)/gi;
    let rawUrlMatch;
    while ((rawUrlMatch = rawUrlRegex.exec(rawHtml)) !== null) {
      const u = rawUrlMatch[1].replace(/[.,\)]+$/, '');
      if (!extractedDatasheets.some(d => d.url === u)) {
        extractedDatasheets.push({
          title: 'Technical Datasheet / Reference',
          url: u,
        });
      }
    }

    const isTableHeaderRow = (k: string, v: string) => {
      const lk = String(k || '').trim().toLowerCase();
      const lv = String(v || '').trim().toLowerCase();
      if (!lk || !lv) return true;
      if (
        lk === 'parameter' ||
        lk === 'parameters' ||
        lk === 'attribute' ||
        lk === 'attributes' ||
        lk === 'property' ||
        lk === 'properties' ||
        lk === 'key' ||
        lk === 'item' ||
        lk === 'items' ||
        lk === 's.no' ||
        lk === 'sr.no' ||
        lk === 'sr no' ||
        lk === '#' ||
        lk === 'sl.no' ||
        lk === 'sl no' ||
        lk === 'no' ||
        lk === 'no.' ||
        lk === 'feature' ||
        lk === 'particular' ||
        lk === 'particulars'
      ) {
        return true;
      }
      if (
        (lk.includes('specification') || lk.includes('feature') || lk.includes('parameter')) &&
        (lv.includes('value') || lv.includes('detail') || lv.includes('description'))
      ) {
        return true;
      }
      return false;
    };

    // 2. Extract Table rows (<tr>...</tr>) for Technical Specifications
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(rawHtml)) !== null) {
      const isHeaderRow = rowMatch[1].toLowerCase().includes('<th');
      const cells = rowMatch[1].match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi);
      if (cells && cells.length >= 2) {
        let k = cells[0].replace(/<[^>]*>/g, '').trim();
        let v = cells[1].replace(/<[^>]*>/g, '').trim();
        if (
          !isHeaderRow &&
          k &&
          v &&
          !isTableHeaderRow(k, v) &&
          !String(k).toLowerCase().includes('specification') &&
          !String(k).toLowerCase().includes('type number') &&
          k.length < 60 &&
          v.length < 250
        ) {
          k = cleanText(k);
          v = cleanText(v);
          if (!extractedSpecs.some(s => String(s?.key || '').toLowerCase() === String(k).toLowerCase())) {
            extractedSpecs.push({ key: k, value: v });
          }
        }
      }
    }

    // 3. Block parser: split into blocks (<p>, <h1>..<h6>, <ol>, <ul>, <table>, <div>)
    const isFeatureHeader = (t: string) =>
      /(?:^|\b)(?:features|key features|features and benefits|highlights|applications)(?:\s+of[^\n:]*)?:?/i.test(t) ||
      (/features|applications/i.test(t) && t.trim().endsWith(':') && t.length < 80);

    const isSpecHeader = (t: string) =>
      /(?:^|\b)(?:specifications|technical specs|technical specifications|pin description|dimension details|wiring details)(?:\s+of[^\n:]*)?:?/i.test(t) ||
      (/specification/i.test(t) && t.trim().endsWith(':') && t.length < 80);

    const isPackageHeader = (t: string) =>
      /(?:package includes|package contents|in the box|what's included)/i.test(t) && t.length < 60;

    const isDatasheetHeader = (t: string) =>
      /(?:datasheet|additional resources|downloads|documentation|schematics)/i.test(t) && t.length < 60;

    const isSkipHeader = (t: string) =>
      /(?:also check these products|related products|recommended products|other products)/i.test(t);

    const blockRegex = /<(p|h[1-6]|ul|ol|table|div)[^>]*>([\s\S]*?)<\/\1>/gi;
    let blockMatch;
    let currentHeader = '';

    while ((blockMatch = blockRegex.exec(rawHtml)) !== null) {
      const tag = blockMatch[1].toLowerCase();
      const content = blockMatch[2];
      const textContent = content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

      if (!textContent) continue;

      if (isFeatureHeader(textContent)) {
        currentHeader = 'features';
        continue;
      } else if (isSpecHeader(textContent)) {
        currentHeader = 'specs';
        continue;
      } else if (isPackageHeader(textContent)) {
        currentHeader = 'package';
        continue;
      } else if (isDatasheetHeader(textContent)) {
        currentHeader = 'datasheet';
        continue;
      } else if (isSkipHeader(textContent)) {
        currentHeader = 'skip';
        continue;
      }

      if (currentHeader === 'skip') continue;

      if (tag === 'ol' || tag === 'ul') {
        const liMatches = content.match(/<li[^>]*>([\s\S]*?)<\/li>/gi) || [];
        for (const li of liMatches) {
          const cleanLi = li.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          if (!cleanLi) continue;

          if (currentHeader === 'specs' || (cleanLi.includes(':') && cleanLi.indexOf(':') < 40)) {
            const colonIdx = cleanLi.indexOf(':');
            if (colonIdx > 0 && colonIdx < 40) {
              const k = cleanText(cleanLi.substring(0, colonIdx).trim());
              const v = cleanText(cleanLi.substring(colonIdx + 1).trim());
              if (
                k &&
                v &&
                !isTableHeaderRow(k, v) &&
                k.length < 50 &&
                v.length < 250 &&
                !extractedSpecs.some(s => String(s?.key || '').toLowerCase() === String(k).toLowerCase())
              ) {
                extractedSpecs.push({ key: k, value: v });
                continue;
              }
            }
          }

          if (currentHeader === 'package') {
            extractedPackage.push(cleanText(cleanLi));
          } else if (currentHeader === 'features') {
            extractedFeatures.push(cleanText(cleanLi));
          } else if (currentHeader === 'datasheet') {
            const aMatch = li.match(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
            if (aMatch) {
              const u = aMatch[1].startsWith('//') ? `https:${aMatch[1]}` : aMatch[1];
              const t = aMatch[2].replace(/<[^>]*>/g, '').trim() || cleanLi;
              if (!extractedDatasheets.some(d => d.url === u)) {
                extractedDatasheets.push({ title: t, url: u });
              }
            }
          } else {
            extractedFeatures.push(cleanText(cleanLi));
          }
        }
      } else if (tag === 'p' || tag.startsWith('h')) {
        if (currentHeader === 'package') {
          extractedPackage.push(cleanText(textContent));
        } else if (!currentHeader) {
          const hasDocLink = content.toLowerCase().includes('.pdf') || content.toLowerCase().includes('manual') || content.toLowerCase().includes('datasheet');
          if (!hasDocLink) {
            overviewParas.push(cleanText(textContent));
          }
        }
      }
    }

    // 4. Clean Overview (never allow features/specs headers in overview)
    let finalOverview = overviewParas.join('\n\n').trim();
    if (finalOverview) {
      const cutIdx = finalOverview.search(/(?:Features of|Key Features|Features and benefits|Features:|Specifications of|Technical Specifications|Specifications:|Package Includes|Datasheet:)/i);
      if (cutIdx > 0) {
        finalOverview = finalOverview.substring(0, cutIdx).trim();
      }
    }

    // 5. Plain-Text Fallback: If features or specs are still empty, parse clean text sections
    if ((extractedFeatures.length === 0 || extractedSpecs.length === 0 || !finalOverview) && rawHtml) {
      const cleanPlain = rawHtml
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .trim();

      const featureIdx = cleanPlain.search(/(?:Features of|Key Features|Features and benefits|Features:)/i);
      const specIdx = cleanPlain.search(/(?:Specifications of|Technical Specifications|Specifications:)/i);
      const pkgIdx = cleanPlain.search(/(?:Package Includes|Package Contents|In the box):/i);
      const dsIdx = cleanPlain.search(/(?:Datasheet|Additional Resources):/i);

      if (!finalOverview) {
        const firstSectionIdx = Math.min(...[featureIdx, specIdx, pkgIdx, dsIdx].filter(i => i > 0));
        if (firstSectionIdx > 0 && isFinite(firstSectionIdx)) {
          finalOverview = cleanPlain.substring(0, firstSectionIdx).trim();
        } else if (cleanPlain.length < 400) {
          finalOverview = cleanPlain;
        } else {
          const dot = cleanPlain.indexOf('. ');
          if (dot > 0) {
            const dot2 = cleanPlain.indexOf('. ', dot + 2);
            finalOverview = cleanPlain.substring(0, dot2 > 0 ? dot2 + 1 : dot + 1).trim();
          } else {
            finalOverview = cleanPlain.substring(0, 250).trim();
          }
        }
      }

      if (extractedFeatures.length === 0 && featureIdx >= 0) {
        const nextIdx = Math.min(...[specIdx, pkgIdx, dsIdx].filter(i => i > featureIdx));
        const featureSection = cleanPlain.substring(featureIdx, isFinite(nextIdx) ? nextIdx : undefined);
        const featureContent = featureSection.replace(/^(?:Features[^\n:]*:\s*)/i, '').trim();
        const lines = featureContent.split(/\n+/).map(l => l.replace(/^[•\-\*\d\.\)\s]+/, '').trim()).filter(Boolean);
        if (lines.length > 1) {
          lines.forEach(l => {
            if (l.length > 3 && l.length < 200) extractedFeatures.push(cleanText(l));
          });
        }
      }

      if (extractedSpecs.length === 0 && specIdx >= 0) {
        const nextIdx = Math.min(...[pkgIdx, dsIdx].filter(i => i > specIdx));
        const specSection = cleanPlain.substring(specIdx, isFinite(nextIdx) ? nextIdx : undefined);
        const specContent = specSection.replace(/^(?:Specifications[^\n:]*:\s*)/i, '').trim();
        const pairRegex = /([A-Za-z0-9\s\(\)\/\-\+]+?)\s*:\s*([^:\n]+?)(?=(?:[A-Z][A-Za-z0-9\s\(\)\/\-\+]{1,25}\s*:)|$)/g;
        let pm;
        while ((pm = pairRegex.exec(specContent)) !== null) {
          const k = cleanText(pm[1].trim());
          const v = cleanText(pm[2].trim());
          if (
            k &&
            v &&
            !isTableHeaderRow(k, v) &&
            k.length < 50 &&
            v.length < 250 &&
            !extractedSpecs.some(s => String(s?.key || '').toLowerCase() === String(k).toLowerCase())
          ) {
            extractedSpecs.push({ key: k, value: v });
          }
        }
      }

      if (extractedPackage.length === 0 && pkgIdx >= 0) {
        const nextIdx = dsIdx > pkgIdx ? dsIdx : undefined;
        const pkgSection = cleanPlain.substring(pkgIdx, nextIdx);
        const pkgContent = pkgSection.replace(/^(?:Package Includes[^\n:]*:\s*)/i, '').trim();
        if (pkgContent) {
          extractedPackage.push(cleanText(pkgContent.split(/\n+/)[0].trim()));
        }
      }
    }

    return {
      overview: finalOverview,
      features: extractedFeatures,
      specs: extractedSpecs,
      packageIncludes: extractedPackage,
      datasheets: extractedDatasheets,
    };
  }, [p]);

  // Fetch real-time related / suggested products matching arc-mobile
  useEffect(() => {
    let isMounted = true;
    if (!p) {
      setRelatedProducts([]);
      return;
    }

    const currentId = p.id;
    const currentHandle = p.handle || '';

    const cleanList = (list: NormalizedProduct[]) => {
      const seen = new Set<string>();
      return list.filter((item) => {
        if (!item || item.id === currentId || (currentHandle && item.handle === currentHandle)) return false;
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
    };

    const safeTitle = String(p.title || (p as any).name || '');
    if (!safeTitle) return;

    const words = safeTitle
      .replace(/[\[\](){}|+,-]/g, ' ')
      .replace(/\b\d+(\.\d+)?(v|vcc|g|kg|cm|mm|mhz|ghz|a|ma|rpm|pcs|pin|pins|inch)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter((w) => w.length > 2 && !/^(with|from|original|high|best|quality|pack|piece|pieces|module|board|cable|sensor)$/i.test(w));

    const queryKey = words.slice(0, 2).join(' ') || safeTitle.slice(0, 20).trim();

    searchQuartzCatalog({ query: queryKey, limit: 12, sort: 'relevance' })
      .then((res) => {
        if (!isMounted) return;
        let results = cleanList(res.products || []);
        if (results.length < 4 && allProducts && allProducts.length > 0) {
          const backfills = cleanList(allProducts);
          const combined = [...results];
          for (const bp of backfills) {
            if (!combined.some((c) => c.id === bp.id)) {
              combined.push(bp);
            }
            if (combined.length >= 10) break;
          }
          results = combined;
        }
        setRelatedProducts(results.slice(0, 10));
      })
      .catch(() => {
        if (!isMounted) return;
        if (allProducts && allProducts.length > 0) {
          setRelatedProducts(cleanList(allProducts).slice(0, 8));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [p?.id, p?.handle]);

  // Resolve real Shopify variants if product has multiple options (excluding single "Default Title")
  const variants = useMemo(() => {
    const rawVariants = (p as any)?.raw?.variants;
    if (!Array.isArray(rawVariants) || rawVariants.length <= 1) return [];
    const usable = rawVariants.filter(
      (v: any) => v && v.title && String(v.title).toLowerCase() !== 'default title'
    );
    return usable.length > 1 ? usable : [];
  }, [p]);

  const activeVariant = variants[selectedVariantIdx] || null;

  const activeNumericPrice = useMemo(() => {
    if (activeVariant && activeVariant.price !== undefined) {
      const parsed = parseFloat(String(activeVariant.price));
      if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    }
    return p.numericPrice;
  }, [activeVariant, p.numericPrice]);

  const activePriceFormatted = activeVariant
    ? `₹${Math.round(activeNumericPrice).toLocaleString('en-IN')}`
    : p.price;

  const activeCompareNumeric = useMemo(() => {
    if (activeVariant && activeVariant.compare_at_price) {
      const parsed = parseFloat(String(activeVariant.compare_at_price));
      if (!Number.isNaN(parsed) && parsed > activeNumericPrice) return parsed;
    }
    if (p.compareAtNumericPrice && p.compareAtNumericPrice > activeNumericPrice) {
      return p.compareAtNumericPrice;
    }
    if (p.baseNumericPrice && p.baseNumericPrice > activeNumericPrice) {
      return p.baseNumericPrice;
    }
    return 0;
  }, [activeVariant, activeNumericPrice, p.compareAtNumericPrice, p.baseNumericPrice]);

  const discountPercent =
    activeCompareNumeric > activeNumericPrice
      ? Math.round(((activeCompareNumeric - activeNumericPrice) / activeCompareNumeric) * 100)
      : p.discountPercent || 0;

  const displayBasePrice =
    activeCompareNumeric > activeNumericPrice
      ? `₹${Math.round(activeCompareNumeric).toLocaleString('en-IN')}`
      : p.compareAtPrice || null;

  const activeInStock = activeVariant
    ? (activeVariant.available !== false &&
       !(activeVariant.inventory_management === 'shopify' &&
         activeVariant.inventory_policy !== 'continue' &&
         typeof activeVariant.inventory_quantity === 'number' &&
         activeVariant.inventory_quantity <= 0))
    : p.inStock;

  const activeSku = (activeVariant && activeVariant.sku) || p.sku || p.id;

  const effectiveProductForCart: NormalizedProduct = useMemo(() => {
    if (!activeVariant) return p;
    return {
      ...p,
      variantId: String(activeVariant.id || p.variantId),
      price: activePriceFormatted,
      numericPrice: activeNumericPrice,
      sku: activeSku,
      inStock: activeInStock,
      title: `${p.title} (${activeVariant.title})`,
    };
  }, [p, activeVariant, activePriceFormatted, activeNumericPrice, activeSku, activeInStock]);

  const isArcCustom = Boolean(
    p.id === 'arc-controller-esp32' ||
    p.id === '8535891607786' ||
    (p as any).raw?.isArcCustom ||
    (p?.title && String(p.title).toLowerCase().includes('arc controller'))
  );

  // Clean concise highlights inside the right buy column (uses real parsed Shopify data)
  const quickSpecs = useMemo(() => specs.slice(0, 4), [specs]);
  const quickFeatures = useMemo(() => features.slice(0, 3), [features]);
  const shortOverview = useMemo(() => {
    if (!overview) return '';
    const firstPara = overview.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
    return firstPara.length > 220 ? `${firstPara.slice(0, 217).trim()}...` : firstPara;
  }, [overview]);

  const cleanVendor =
    p.vendor && p.vendor !== 'Default' && p.vendor !== 'Quartz Components'
      ? p.vendor
      : '';

  const handleShare = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleAddToCart = () => {
    onAddToCart(effectiveProductForCart, qty);
    setIsJustAdded(true);
    setTimeout(() => setIsJustAdded(false), 1500);
  };

  const stepImage = (dir: -1 | 1) => {
    if (allImages.length <= 1) return;
    setActiveImgIndex((prev) => (prev + dir + allImages.length) % allImages.length);
  };

  return (
    <div ref={containerRef} className="w-full max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 sm:pt-6 pb-16 space-y-6 select-none">
      {/* ── TOP ACTION BAR: BACK + BREADCRUMB + ACTIONS ── */}
      <div className="flex items-center justify-between gap-3 bg-panel px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-2xl shadow-card border-none">
        <div className="flex items-center gap-3 min-w-0">
          {!hideBackButton ? (
            <button
              type="button"
              onClick={onBack}
              className="p-2 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary transition-all border-none cursor-pointer shadow-sm flex items-center justify-center shrink-0"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : null}

          <nav className="flex items-center gap-1.5 text-xs text-text-secondary min-w-0 truncate">
            <span className="font-semibold text-text-secondary shrink-0">Arc Electronics</span>
            {p.productType && (
              <>
                <ChevronRight className="w-3.5 h-3.5 opacity-50 shrink-0" />
                <span className="truncate max-w-[160px] hidden sm:inline">{p.productType}</span>
              </>
            )}
            <ChevronRight className="w-3.5 h-3.5 opacity-50 shrink-0 hidden md:inline" />
            <span className="text-text-primary font-medium truncate hidden md:inline">
              {p.title}
            </span>
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenInArcElectronics && (
            <button
              type="button"
              onClick={onOpenInArcElectronics}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-all border-none cursor-pointer shadow-md"
              title="Open in Arc Electronics Storefront"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Open in Store</span>
            </button>
          )}

          {onOpenCart && (
            <button
              type="button"
              onClick={onOpenCart}
              className="relative inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold transition-all border-none cursor-pointer shadow-sm"
            >
              <ShoppingCart className="w-4 h-4 text-accent-emerald" />
              <span className="hidden sm:inline">Cart</span>
              {Boolean(cartCount && cartCount > 0) && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-black text-[10px] font-black tabular-nums">
                  {cartCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleShare}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-xs font-medium transition-all border-none cursor-pointer shadow-sm"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-accent-emerald" /> : <Share2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Share'}</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-sm flex items-center justify-center shrink-0"
              title="Close Full Page View"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* ── MAIN PRODUCT HERO: CLEAN STUDIO GALLERY + CONTIGUOUS PURCHASE MODULE ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 bg-panel p-4 sm:p-6 lg:p-8 rounded-3xl shadow-card border-none items-start">
        {/* LEFT COLUMN: SINGLE-FRAME FULL-BLEED WHITE STUDIO GALLERY (5 Cols) */}
        <div className="lg:col-span-5 space-y-3">
          <div
            onMouseEnter={() => setIsGalleryHovered(true)}
            onMouseLeave={() => setIsGalleryHovered(false)}
            className="relative aspect-square w-full rounded-2xl bg-white overflow-hidden flex items-center justify-center p-3 sm:p-5 shadow-sm group"
          >
            <img
              key={activeImage}
              src={activeImage}
              alt={p.title}
              className="w-full h-full object-contain transition-transform duration-300 block select-none"
              onError={(e) => {
                (e.target as HTMLImageElement).src = 'https://placehold.co/600x600/ffffff/64748b?text=Component';
              }}
            />

            {/* Official Arc Custom Controller badge only (cleanly inset inside white frame, never clipped) */}
            {isArcCustom && (
              <div className="absolute top-3 left-3 z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-panel/90 text-text-primary shadow-md">
                <ArcAIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                  Arc Custom Controller
                </span>
              </div>
            )}

            {/* Hover Prev / Next Controls */}
            {allImages.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => stepImage(-1)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-card/75 hover:bg-card text-text-primary flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity border-none cursor-pointer shadow-md z-10"
                  aria-label="Previous image"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => stepImage(1)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-card/75 hover:bg-card text-text-primary flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity border-none cursor-pointer shadow-md z-10"
                  aria-label="Next image"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <span className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-card/75 text-text-primary text-[11px] font-semibold tabular-nums z-10">
                  {activeImgIndex + 1} / {allImages.length}
                </span>
              </>
            )}
          </div>

          {/* Crisp White Thumbnail Strip */}
          {allImages.length > 1 && (
            <div className="flex items-center gap-2.5 overflow-x-auto py-1 px-0.5 no-scrollbar">
              {allImages.map((img, idx) => {
                const isActive = idx === activeImgIndex;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActiveImgIndex(idx)}
                    className={`relative w-16 h-16 sm:w-[70px] sm:h-[70px] rounded-xl bg-white p-1.5 shrink-0 transition-all cursor-pointer border-none overflow-hidden ${
                      isActive
                        ? 'ring-2 ring-primary opacity-100 shadow-md'
                        : 'opacity-65 hover:opacity-100'
                    }`}
                  >
                    <img src={img} alt="" className="w-full h-full object-contain block" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: CONTIGUOUS COMMERCIAL PURCHASE MODULE (7 Cols) */}
        <div className="lg:col-span-7 flex flex-col space-y-5">
          {/* SKU with Copy + Clean Stock Status */}
          <div className="flex items-center justify-between gap-3 text-xs text-text-secondary">
            <div className="inline-flex items-center gap-1.5 min-w-0">
              <span className="font-mono text-[11px] text-text-secondary">SKU {activeSku}</span>
              <button
                type="button"
                onClick={() => {
                  try {
                    navigator.clipboard?.writeText(String(activeSku));
                    setCopiedSku(true);
                    setTimeout(() => setCopiedSku(false), 1600);
                  } catch {}
                }}
                className="w-6 h-6 rounded-md bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center border-0 cursor-pointer transition-colors"
                title="Copy SKU"
              >
                {copiedSku ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
            </div>

            <span
              className={`text-xs font-semibold shrink-0 ${
                activeInStock ? 'text-accent-emerald' : 'text-accent-rose'
              }`}
            >
              {activeInStock ? 'In Stock' : 'Out of Stock'}
            </span>
          </div>

          {/* Product Heading */}
          <h1 className="text-xl sm:text-2xl lg:text-[28px] font-extrabold text-text-primary tracking-tight leading-snug">
            {p.title}
          </h1>

          {/* Tabular Price & Savings Block */}
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-3xl sm:text-[34px] font-extrabold text-primary-bright tracking-tight font-sans tabular-nums leading-none">
              {activePriceFormatted}
            </span>
            {Boolean(displayBasePrice) && (
              <span className="text-base text-text-secondary line-through font-sans tabular-nums">
                {displayBasePrice}
              </span>
            )}
            {discountPercent > 0 && (
              <span className="text-xs font-bold text-accent-emerald tabular-nums">
                Save {discountPercent}%
              </span>
            )}
            <span className="text-[11px] text-text-secondary ml-auto hidden sm:inline">
              Incl. of all taxes
            </span>
          </div>

          {/* Real Shopify Variant Selector (when product has > 1 option) */}
          {variants.length > 1 && (
            <div className="space-y-2 pt-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                Option / Variant
              </div>
              <div className="flex flex-wrap gap-2">
                {variants.map((v: any, idx: number) => {
                  const isSel = idx === selectedVariantIdx;
                  const vAvail = v.available !== false;
                  return (
                    <button
                      key={v.id || idx}
                      type="button"
                      onClick={() => setSelectedVariantIdx(idx)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all border-none cursor-pointer ${
                        isSel
                          ? 'bg-primary text-on-primary shadow-sm'
                          : 'bg-card hover:bg-elevated text-text-primary'
                      } ${!vAvail ? 'opacity-50 line-through' : ''}`}
                    >
                      {v.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Special Showcase for Official Arc Custom Controller */}
          {isArcCustom && (
            <div className="p-4 rounded-2xl bg-card border-none space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-primary-bright" />
                  <span className="text-xs font-bold tracking-wide text-primary-bright uppercase">
                    Sovereign Arc Hardware
                  </span>
                </div>
                <span className="text-[10px] font-bold text-primary-bright">
                  Activation Key Included
                </span>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed">
                Pre-certified ESP32-WROOM dev module for ARC IDE with digital One-Time Activation Key and wireless BLE bridge provisioning.
              </p>
            </div>
          )}

          {/* Contiguous Quantity + Primary CTA Row */}
          <div className="pt-2 space-y-3.5 border-none">
            <div className="flex items-center gap-4">
              <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                Quantity
              </span>
              <div className="inline-flex items-center bg-card rounded-xl p-1 border-none">
                <button
                  type="button"
                  onClick={() => setQty(Math.max(1, qty - 1))}
                  className="w-8 h-8 rounded-lg bg-bg-hover hover:bg-elevated text-text-primary font-bold flex items-center justify-center transition-colors border-none cursor-pointer"
                >
                  -
                </button>
                <span className="w-11 text-center text-sm font-bold text-text-primary tabular-nums">
                  {qty}
                </span>
                <button
                  type="button"
                  onClick={() => setQty(qty + 1)}
                  className="w-8 h-8 rounded-lg bg-bg-hover hover:bg-elevated text-text-primary font-bold flex items-center justify-center transition-colors border-none cursor-pointer"
                >
                  +
                </button>
              </div>
              {qty > 1 && (
                <span className="text-xs text-text-secondary tabular-nums">
                  Subtotal:{' '}
                  <strong className="text-text-primary">
                    ₹{Math.round(activeNumericPrice * qty).toLocaleString('en-IN')}
                  </strong>
                </span>
              )}
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={!activeInStock}
                className="flex-1 min-w-[130px] h-11 px-4 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer border-none shadow-sm disabled:opacity-50 whitespace-nowrap"
              >
                {isJustAdded ? (
                  <>
                    <Check className="w-4 h-4 text-accent-emerald shrink-0" />
                    <span>Added</span>
                  </>
                ) : (
                  <>
                    <ShoppingCart className="w-4 h-4 shrink-0" />
                    <span>Add to Cart</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onBuyNow
                    ? onBuyNow(effectiveProductForCart, qty)
                    : onAddToCart(effectiveProductForCart, qty)
                }
                disabled={!activeInStock}
                className="flex-1 min-w-[120px] h-11 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer border-none shadow-md disabled:opacity-50 whitespace-nowrap"
              >
                <Zap className="w-4 h-4 fill-current shrink-0" />
                <span>Buy Now</span>
              </button>

              <div className="flex items-center gap-2 shrink-0">
                {onOpenAgent && (
                  <button
                    type="button"
                    onClick={() => onOpenAgent(effectiveProductForCart)}
                    className="w-11 h-11 rounded-xl bg-card hover:bg-elevated text-primary-bright transition-colors border-none cursor-pointer shadow-sm flex items-center justify-center shrink-0"
                    title="Ask Shoppee AI"
                  >
                    <ShoppeeTagIcon size={18} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onToggleWishlist(p)}
                  className="w-11 h-11 rounded-xl bg-card hover:bg-elevated text-text-secondary hover:text-pink-400 transition-colors border-none cursor-pointer shadow-sm flex items-center justify-center shrink-0"
                  title={isWishlisted ? 'Remove Favorite' : 'Favorite'}
                >
                  <Heart className={`w-4 h-4 ${isWishlisted ? 'fill-pink-500 text-pink-500' : ''}`} />
                </button>

                {onAddToBom && (
                  <button
                    type="button"
                    onClick={() => onAddToBom(effectiveProductForCart, qty)}
                    className="w-11 h-11 rounded-xl bg-card hover:bg-elevated text-text-secondary hover:text-sky-400 transition-colors border-none cursor-pointer shadow-sm flex items-center justify-center shrink-0"
                    title="Add to BOM"
                  >
                    <ClipboardPlus className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Real Quick Highlights / Technical Snapshot right inside Buy Column */}
          {(quickSpecs.length > 0 || quickFeatures.length > 0 || shortOverview) && (
            <div className="pt-3 space-y-2 border-none">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                {quickSpecs.length > 0 ? 'Quick Specifications' : 'Highlights'}
              </div>

              {quickSpecs.length > 0 ? (
                <div className="bg-card rounded-xl p-3.5 space-y-2">
                  {quickSpecs.map((sp, idx) => (
                    <div
                      key={idx}
                      className="flex items-baseline justify-between gap-4 text-xs py-0.5 border-none"
                    >
                      <span className="text-text-secondary min-w-0">{sp.key}</span>
                      <span className="text-text-primary font-medium text-right shrink-0 max-w-[60%]">
                        {sp.value}
                      </span>
                    </div>
                  ))}
                </div>
              ) : quickFeatures.length > 0 ? (
                <ul className="space-y-1.5 text-xs text-text-secondary leading-relaxed">
                  {quickFeatures.map((feat, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-primary-bright shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-text-secondary leading-relaxed">{shortOverview}</p>
              )}
            </div>
          )}

          {/* Slim Single-Row Fulfillment & Trust Line */}
          <div className="pt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-text-secondary border-none">
            <span className="inline-flex items-center gap-1.5">
              <Truck className="w-3.5 h-3.5 text-primary-bright shrink-0" />
              24h Express Dispatch (India)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-accent-amber shrink-0" />
              0% UPI Direct Settlement
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-accent-emerald shrink-0" />
              100% Genuine Hardware
            </span>
          </div>
        </div>
      </div>

      {/* ── COMPLETE SPECIFICATIONS & DETAILS SECTIONS ── */}
      <div className="space-y-5">
        {/* SECTION 1: PRODUCT OVERVIEW */}
        {overview && (
          <div className="bg-panel p-5 sm:p-7 rounded-3xl shadow-card border-none space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Product Overview
            </h3>
            <div className="space-y-3 text-text-secondary text-sm leading-relaxed max-w-4xl">
              {overview
                .split(/\n\s*\n/)
                .map((para) => para.trim())
                .filter(Boolean)
                .map((para, idx) => (
                  <p key={idx}>{para}</p>
                ))}
            </div>
          </div>
        )}

        {/* SECTION 2: TECHNICAL SPECIFICATIONS */}
        {specs.length > 0 && (
          <div className="bg-panel p-5 sm:p-7 rounded-3xl shadow-card border-none space-y-3.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Technical Specifications ({specs.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {specs.map((sp, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-4 p-3 rounded-xl bg-card border-none text-xs"
                >
                  <span className="text-text-secondary font-medium shrink-0">{sp.key}</span>
                  <span className="text-text-primary font-semibold text-right">{sp.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SECTION 3: KEY FEATURES */}
        {features.length > 0 && (
          <div className="bg-panel p-5 sm:p-7 rounded-3xl shadow-card border-none space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Key Features
            </h3>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-xs sm:text-sm text-text-secondary">
              {features.map((feat, idx) => (
                <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                  <CheckCircle2 className="w-4 h-4 text-primary-bright shrink-0 mt-0.5" />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* SECTION 4: PACKAGE INCLUDES */}
        {packageIncludes.length > 0 && (
          <div className="bg-panel p-5 sm:p-7 rounded-3xl shadow-card border-none space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Package Includes
            </h3>
            <div className="space-y-2">
              {packageIncludes.map((pkg, idx) => (
                <div key={idx} className="flex items-center gap-2.5 text-xs sm:text-sm text-text-secondary">
                  <Package className="w-4 h-4 text-primary-bright shrink-0" />
                  <span>{pkg}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SECTION 5: SCHEMATICS & DATASHEETS */}
        {datasheets.length > 0 && (
          <div className="bg-panel p-5 sm:p-7 rounded-3xl shadow-card border-none space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
              Schematics &amp; Datasheets ({datasheets.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {datasheets.map((ds, idx) => (
                <a
                  key={idx}
                  href={ds.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3.5 rounded-xl bg-card hover:bg-elevated text-text-primary no-underline transition-all border-none shadow-sm group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileText className="w-4 h-4 text-primary-bright shrink-0" />
                    <span className="text-xs font-semibold text-text-primary truncate">
                      {ds.title}
                    </span>
                  </div>
                  <ExternalLink className="w-4 h-4 text-text-secondary group-hover:text-primary-bright shrink-0 ml-2" />
                </a>
              ))}
            </div>
          </div>
        )}

        {/* SECTION 6: SIMILAR & RELATED PRODUCTS */}
        {relatedProducts.length > 0 && (
          <div className="pt-4">
            <h3 className="text-base sm:text-lg font-bold text-text-primary mb-3 px-1">
              Similar &amp; Related Components
            </h3>
            <div
              className="grid gap-3.5"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
            >
              {relatedProducts.map((rel) => (
                <div
                  key={rel.id}
                  onClick={() => {
                    if (onSelectProduct) {
                      onSelectProduct(rel);
                    } else {
                      setDetailProduct(rel);
                    }
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="group flex flex-col justify-between bg-card hover:bg-card-hover rounded-2xl p-2.5 sm:p-3 transition-all duration-200 border-none shadow-card cursor-pointer hover:scale-[1.015]"
                >
                  <div className="relative aspect-square w-full rounded-xl bg-white overflow-hidden flex items-center justify-center p-2 mb-2.5">
                    <img
                      src={rel.image}
                      alt={rel.title}
                      loading="lazy"
                      className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>
                  <div className="px-0.5">
                    <h4 className="text-xs font-semibold text-text-primary group-hover:text-primary-bright transition-colors line-clamp-2 leading-snug">
                      {rel.title}
                    </h4>
                    <span className="text-sm font-extrabold text-text-primary font-sans tabular-nums mt-1.5 block">
                      {rel.price}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SECTION 7: RECENTLY VIEWED PRODUCTS */}
        {recentHistory.length > 0 && (
          <div className="pt-5">
            <div className="mb-3 px-1">
              <h3 className="text-base sm:text-lg font-bold text-text-primary tracking-tight">
                Recently Viewed
              </h3>
            </div>
            <div
              className="grid gap-3.5"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
            >
              {recentHistory.map((rec: NormalizedProduct) => (
                <div
                  key={rec.id || rec.handle}
                  onClick={() => {
                    if (onSelectProduct) {
                      onSelectProduct(rec);
                    } else {
                      setDetailProduct(rec);
                    }
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="group flex flex-col justify-between bg-card hover:bg-card-hover rounded-2xl p-2.5 sm:p-3 transition-all duration-200 border-none shadow-card cursor-pointer hover:scale-[1.015]"
                >
                  <div className="relative aspect-square w-full rounded-xl bg-white overflow-hidden flex items-center justify-center p-2 mb-2.5">
                    <img
                      src={rec.image}
                      alt={rec.title}
                      loading="lazy"
                      className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>
                  <div className="px-0.5">
                    <h4 className="text-xs font-semibold text-text-primary group-hover:text-primary-bright transition-colors line-clamp-2 leading-snug">
                      {rec.title}
                    </h4>
                    <span className="text-sm font-extrabold text-text-primary font-sans tabular-nums mt-1.5 block">
                      {rec.price}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ProductFullPageView;
