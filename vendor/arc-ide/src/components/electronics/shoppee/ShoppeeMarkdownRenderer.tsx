import React, { useState, useEffect, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { 
  ShoppingCart, 
  Check, 
  Copy, 
  ExternalLink, 
  Lightbulb, 
  Info, 
  AlertTriangle, 
  ShieldAlert, 
  Zap, 
  ChevronDown, 
  ChevronUp, 
  Layers, 
  Package,
  ArrowRight
} from 'lucide-react';
import { 
  NormalizedProduct, 
  fetchProductDetailsByIdOrHandle, 
  searchQuartzCatalog,
  getCachedProductDetails
} from '../../../services/ecommerce';

// ── 1. CUSTOM DIRECTIVES PARSER (PARALLEL TO ARC MOBILE) ──
export interface DirectiveChunk {
  type: 'markdown' | 'shoppee-product' | 'shoppee-basket';
  content: string;
  productData?: {
    id: string;
    title?: string;
    price?: string;
    image?: string;
    vendor?: string;
    link?: string;
  };
  basketData?: {
    name: string;
    idsString?: string;
    items?: string[];
  };
}

export const parseCustomDirectives = (text: string): DirectiveChunk[] => {
  if (!text) return [];

  const chunks: DirectiveChunk[] = [];
  // Matches <suggest>...</suggest>, <basket>...</basket>, [[ITEM: ...]], [[BASKET: ...]]
  const regex = /(?:<(suggest|basket)>([\s\S]*?)<\/\1>|\[\[(ITEM|BASKET):([\s\S]*?)\]\])/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const preceding = text.substring(lastIndex, match.index);
    if (preceding.trim()) {
      chunks.push({ type: 'markdown', content: preceding });
    }

    if (match[1]) {
      const tag = match[1].toLowerCase();
      const innerContent = (match[2] || '').trim();

      if (tag === 'suggest') {
        try {
          const data = JSON.parse(innerContent);
          chunks.push({
            type: 'shoppee-product',
            content: innerContent,
            productData: {
              id: data.id || data.handle || '',
              title: data.title,
              price: data.price,
              image: data.image,
              vendor: data.source || data.vendor || 'Arc Electronics',
              link: data.link,
            },
          });
        } catch {
          chunks.push({ type: 'markdown', content: match[0] });
        }
      } else if (tag === 'basket') {
        try {
          const data = JSON.parse(innerContent);
          chunks.push({
            type: 'shoppee-basket',
            content: innerContent,
            basketData: {
              name: data.name || data.id || 'Hardware Basket',
              items: Array.isArray(data.items) ? data.items : undefined,
              idsString: typeof data.items === 'string' ? data.items : undefined,
            },
          });
        } catch {
          chunks.push({ type: 'markdown', content: match[0] });
        }
      }
    } else if (match[3]) {
      const tag = match[3].toUpperCase();
      const innerContent = (match[4] || '').trim();

      if (tag === 'ITEM') {
        const [id, vendor, title] = innerContent.split('|').map((s) => s.trim());
        chunks.push({
          type: 'shoppee-product',
          content: innerContent,
          productData: {
            id: id || '',
            vendor: vendor || 'Arc Electronics',
            title,
          },
        });
      } else if (tag === 'BASKET') {
        const [name, ids] = innerContent.split('|').map((s) => s.trim());
        chunks.push({
          type: 'shoppee-basket',
          content: innerContent,
          basketData: {
            name: name || 'Hardware Basket',
            idsString: ids,
          },
        });
      }
    }

    lastIndex = regex.lastIndex;
  }

  const remaining = text.substring(lastIndex);
  if (remaining.trim()) {
    chunks.push({ type: 'markdown', content: remaining });
  }

  return chunks.length > 0 ? chunks : [{ type: 'markdown', content: text }];
};

// ── 2. INTERACTIVE PRODUCT CARD COMPONENT ──
export interface ShoppeeProductCardProps {
  dataString: string;
  titleHint?: string;
  priceHint?: string;
  imageHint?: string;
  vendorHint?: string;
  onSelectProduct?: (product: NormalizedProduct) => void;
  onAddToCart?: (product: NormalizedProduct) => void;
}

export const ShoppeeProductCard: React.FC<ShoppeeProductCardProps> = ({
  dataString,
  titleHint,
  priceHint,
  imageHint,
  vendorHint,
  onSelectProduct,
  onAddToCart,
}) => {
  const cleanId = (dataString || '').trim();

  // Instant 0ms Cache Resolution & Optimistic Fallback
  const initial = useMemo(() => {
    if (!cleanId) return null;
    const cached = getCachedProductDetails(cleanId);
    if (cached) return cached;
    if (titleHint) {
      return {
        id: cleanId,
        variantId: cleanId,
        sku: cleanId,
        title: titleHint,
        handle: cleanId,
        price: priceHint || '₹0',
        numericPrice: parseInt(String(priceHint || '0').replace(/[^\d]/g, '')) || 0,
        basePrice: priceHint || '₹0',
        baseNumericPrice: parseInt(String(priceHint || '0').replace(/[^\d]/g, '')) || 0,
        profitNumeric: 0,
        image: imageHint || 'https://placehold.co/400x400/18181b/52525b?text=Component',
        images: [imageHint || 'https://placehold.co/400x400/18181b/52525b?text=Component'],
        inStock: true,
        vendor: vendorHint || 'Arc Electronics',
        link: `/electronics/p/${cleanId}`,
        description: '',
      } as NormalizedProduct;
    }
    return null;
  }, [cleanId, titleHint, priceHint, imageHint, vendorHint]);

  const [product, setProduct] = useState<NormalizedProduct | null>(initial);
  const [loading, setLoading] = useState(false);
  const [isAdded, setIsAdded] = useState(false);

  useEffect(() => {
    if (initial) {
      setProduct(initial);
    }
  }, [initial]);

  useEffect(() => {
    let isMounted = true;
    const resolve = async () => {
      if (!cleanId) return;

      const cached = getCachedProductDetails(cleanId);
      if (cached && cached.numericPrice > 0 && cached.images && cached.images.length > 0) {
        if (isMounted) setProduct(cached);
        return;
      }

      setLoading(true);
      try {
        const item = await fetchProductDetailsByIdOrHandle(cleanId);
        if (item && isMounted) {
          setProduct(item);
          return;
        }

        const res = await searchQuartzCatalog({ query: cleanId, limit: 1 });
        if (res.products && res.products.length > 0 && isMounted) {
          setProduct(res.products[0]);
        }
      } catch {
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    resolve();
    return () => {
      isMounted = false;
    };
  }, [cleanId]);

  if (loading && !product) {
    return (
      <div className="my-2 p-3 rounded-2xl bg-card animate-pulse flex items-center gap-3">
        <div className="w-12 h-12 rounded-xl bg-bg-hover shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-3 bg-bg-hover rounded w-3/4" />
          <div className="h-3 bg-bg-hover rounded w-1/3" />
        </div>
      </div>
    );
  }

  if (!product) return null;

  const handleAdd = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onAddToCart) {
      onAddToCart(product);
      setIsAdded(true);
      setTimeout(() => setIsAdded(false), 1600);
    }
  };

  const handleCardClick = () => {
    if (onSelectProduct) {
      onSelectProduct(product);
    }
  };

  return (
    <div
      onClick={handleCardClick}
      className="my-2.5 p-3 rounded-2xl bg-card hover:bg-card transition-all cursor-pointer shadow-card flex items-center justify-between gap-3 group border-none select-none"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-12 h-12 rounded-xl bg-panel p-1 shrink-0 flex items-center justify-center overflow-hidden">
          <img
            src={product.image}
            alt={product.title}
            className="w-full h-full object-contain group-hover:scale-105 transition-transform"
            onError={(e) => {
              (e.target as any).src = 'https://placehold.co/400x400/18181b/52525b?text=Component';
            }}
          />
        </div>

        <div className="min-w-0">
          <h4 className="text-xs font-semibold text-text-primary truncate group-hover:text-primary-bright transition-colors">
            {product.title}
          </h4>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-xs font-bold text-primary-bright font-sans">
              {product.price}
            </span>
            {product.baseNumericPrice > product.numericPrice && (
              <span className="text-[10px] text-text-secondary line-through">
                {product.basePrice}
              </span>
            )}
            <span className={`text-[9px] px-1.5 py-0.2 rounded font-bold uppercase ${
              product.inStock ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
            }`}>
              {product.inStock ? 'In Stock' : 'Out of Stock'}
            </span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={handleAdd}
        disabled={!product.inStock}
        className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer border-none shrink-0 ${
          isAdded
            ? 'bg-emerald-500 text-black'
            : product.inStock
            ? 'bg-elevated hover:bg-cyan-500 hover:text-black text-primary-bright'
            : 'bg-bg-hover text-text-secondary cursor-not-allowed'
        }`}
      >
        {isAdded ? (
          <>
            <Check className="w-3.5 h-3.5" />
            <span>Added</span>
          </>
        ) : (
          <>
            <ShoppingCart className="w-3.5 h-3.5" />
            <span>Add</span>
          </>
        )}
      </button>
    </div>
  );
};

// ── 3. INTERACTIVE BASKET / BOM CARD COMPONENT ──
export interface ShoppeeBasketCardProps {
  name: string;
  idsString?: string;
  items?: string[];
  onSelectProduct?: (product: NormalizedProduct) => void;
  onAddToCart?: (product: NormalizedProduct) => void;
}

export const ShoppeeBasketCard: React.FC<ShoppeeBasketCardProps> = ({
  name,
  idsString,
  items,
  onSelectProduct,
  onAddToCart,
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [resolvedProducts, setResolvedProducts] = useState<NormalizedProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [addedAll, setAddedAll] = useState(false);

  const rawIds = useMemo(() => {
    if (items && Array.isArray(items) && items.length > 0) return items;
    if (idsString) return idsString.split(',').map((s) => s.trim()).filter(Boolean);
    return [];
  }, [idsString, items]);

  useEffect(() => {
    let isMounted = true;
    const fetchAll = async () => {
      if (rawIds.length === 0) return;
      setLoading(true);

      const promises = rawIds.map(async (raw) => {
        const cleanId = raw.split('|')[0].trim();
        try {
          const item = await fetchProductDetailsByIdOrHandle(cleanId);
          if (item) return item;
          const res = await searchQuartzCatalog({ query: cleanId, limit: 1 });
          if (res.products && res.products.length > 0) return res.products[0];
        } catch {}
        return null;
      });

      const results = await Promise.all(promises);
      const prods = results.filter((p): p is NormalizedProduct => p !== null);

      if (isMounted) {
        setResolvedProducts(prods);
        setLoading(false);
      }
    };

    fetchAll();
    return () => {
      isMounted = false;
    };
  }, [rawIds]);

  const bundleTotal = useMemo(() => {
    return resolvedProducts.reduce((acc, p) => acc + (p.numericPrice || 0), 0);
  }, [resolvedProducts]);

  const handleAddAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (resolvedProducts.length === 0 || !onAddToCart) return;

    resolvedProducts.forEach((p) => {
      if (p.inStock) {
        onAddToCart(p);
      }
    });

    setAddedAll(true);
    setTimeout(() => setAddedAll(false), 2000);
  };

  return (
    <div className="my-3 p-3.5 rounded-2xl bg-card shadow-card border-none">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/15 flex items-center justify-center text-primary-bright">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-text-primary tracking-wide">{name}</h4>
            <p className="text-[10px] text-text-secondary">
              {resolvedProducts.length} components • ₹{bundleTotal.toLocaleString('en-IN')} total
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleAddAll}
            disabled={resolvedProducts.length === 0}
            className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer border-none ${
              addedAll
                ? 'bg-emerald-500 text-black'
                : 'bg-cyan-500 hover:bg-cyan-400 text-black'
            }`}
          >
            {addedAll ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>All Added</span>
              </>
            ) : (
              <>
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>Add All</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-1.5 text-text-secondary hover:text-text-primary rounded-lg bg-bg-hover border-none cursor-pointer"
            title={isExpanded ? 'Collapse list' : 'Expand list'}
          >
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {isExpanded && (
        <div className="mt-3 pt-3 border-t border-border-dim space-y-1.5">
          {resolvedProducts.map((p) => (
            <div
              key={p.id}
              onClick={() => onSelectProduct && onSelectProduct(p)}
              className="p-2 rounded-xl bg-panel hover:bg-card-hover flex items-center justify-between gap-2 cursor-pointer transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0">
                <img src={p.image} alt={p.title} className="w-7 h-7 object-contain rounded bg-black/40 p-0.5 shrink-0" />
                <span className="text-xs text-text-primary truncate">{p.title}</span>
              </div>
              <span className="text-xs font-sans font-bold text-primary-bright shrink-0">{p.price}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ── 4. CALLOUT ALERTS / GITHUB FLAVORED BLOCKQUOTES ──
const renderCallout = (type: string, content: string) => {
  const configs: Record<string, { icon: any; label: string; color: string }> = {
    TIP: { icon: Lightbulb, label: 'TIP', color: '#10B981' },
    IMPORTANT: { icon: Zap, label: 'IMPORTANT', color: '#8B5CF6' },
    WARNING: { icon: AlertTriangle, label: 'WARNING', color: '#F59E0B' },
    CAUTION: { icon: ShieldAlert, label: 'CAUTION', color: '#EF4444' },
    NOTE: { icon: Info, label: 'NOTE', color: '#06B6D4' },
  };

  const cfg = configs[type.toUpperCase()] || configs.NOTE;
  const Icon = cfg.icon;

  return (
    <div className="my-2.5 p-3 rounded-2xl bg-card border-none shadow-md flex items-start gap-2.5">
      <Icon className="w-4 h-4 shrink-0 mt-0.5" style={{ color: cfg.color }} />
      <div className="flex-1 text-xs text-text-primary leading-relaxed">
        <span className="font-extrabold mr-1.5" style={{ color: cfg.color }}>{cfg.label}:</span>
        {content}
      </div>
    </div>
  );
};

// ── 5. FULL REAL MARKDOWN RENDERER (REACT-MARKDOWN + REMARK-GFM CUSTOM ENGINE) ──

const extractNodeText = (node: any): string => {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (node?.props?.children) return extractNodeText(node.props.children);
  return '';
};

const customMarkdownComponents: Record<string, React.FC<any>> = {
  table({ children }) {
    return (
      <div className="my-2.5 rounded-2xl overflow-x-auto bg-panel border-none shadow-card max-w-full overscroll-x-contain custom-scrollbar pb-1.5">
        <table className="w-max min-w-full text-left border-collapse text-xs font-sans table-auto">
          {children}
        </table>
      </div>
    );
  },
  thead({ children }) {
    return (
      <thead className="bg-card text-text-primary uppercase text-[10px] tracking-wider font-extrabold border-none">
        {children}
      </thead>
    );
  },
  th({ children }) {
    return (
      <th className="px-4 py-2.5 font-bold text-text-primary border-none whitespace-nowrap min-w-[120px] text-left align-middle select-none">
        {children}
      </th>
    );
  },
  tbody({ children }) {
    return <tbody className="border-none">{children}</tbody>;
  },
  tr({ children }) {
    return (
      <tr className="border-b border-border-dim last:border-0 even:bg-bg-hover hover:bg-bg-hover transition-colors">
        {children}
      </tr>
    );
  },
  td({ children }) {
    return (
      <td className="px-4 py-2.5 text-text-secondary border-none leading-relaxed whitespace-normal break-words [overflow-wrap:break-word] min-w-[130px] max-w-[500px] align-top">
        {children}
      </td>
    );
  },
  ul({ children }) {
    return <ul className="list-disc pl-5 my-2 space-y-1 text-text-primary text-xs marker:text-primary-bright">{children}</ul>;
  },
  ol({ children }) {
    return <ol className="list-decimal pl-5 my-2 space-y-1 text-text-primary text-xs marker:text-primary-bright font-medium">{children}</ol>;
  },
  li({ children }) {
    return <li className="leading-relaxed pl-0.5">{children}</li>;
  },
  p({ children }) {
    const text = extractNodeText(children).trim();
    const alertMatch = text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|BOX)\]\s*([\s\S]*)$/i);
    if (alertMatch) {
      const type = alertMatch[1];
      const alertContent = alertMatch[2];
      return <>{renderCallout(type, alertContent)}</>;
    }
    return <p className="mb-2 leading-relaxed last:mb-0 text-text-primary">{children}</p>;
  },
  strong({ children }) {
    return <strong className="font-extrabold text-text-primary">{children}</strong>;
  },
  em({ children }) {
    return <em className="italic text-text-secondary">{children}</em>;
  },
  h1({ children }) {
    return <h1 className="text-sm font-extrabold text-text-primary tracking-tight mt-3 mb-1.5">{children}</h1>;
  },
  h2({ children }) {
    return <h2 className="text-xs font-bold text-text-primary tracking-tight mt-2.5 mb-1">{children}</h2>;
  },
  h3({ children }) {
    return <h3 className="text-xs font-semibold text-text-primary tracking-tight mt-2 mb-1">{children}</h3>;
  },
  code({ inline, className, children }: any) {
    const match = /language-(\w+)/.exec(className || '');
    if (inline || !match) {
      return (
        <code className="bg-panel px-1.5 py-0.5 rounded text-[11px] font-sans text-primary-bright border-none font-semibold">
          {children}
        </code>
      );
    }
    return (
      <div className="my-2 rounded-xl bg-panel p-3 overflow-x-auto shadow-inner border-none">
        <code className="text-[11px] font-sans text-cyan-200 block whitespace-pre">
          {children}
        </code>
      </div>
    );
  },
  blockquote({ children }) {
    const text = extractNodeText(children).trim();
    const alertMatch = text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*([\s\S]*)$/i);

    if (alertMatch) {
      const type = alertMatch[1];
      const alertContent = alertMatch[2];
      return <>{renderCallout(type, alertContent)}</>;
    }

    return (
      <blockquote className="border-l-2 border-cyan-400 bg-panel pl-3 py-1.5 my-2 text-text-secondary text-xs italic rounded-r-lg border-none">
        {children}
      </blockquote>
    );
  },
  hr() {
    return <hr className="my-3 border-t border-border-dim" />;
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary-bright hover:text-primary-bright underline font-semibold transition-colors"
      >
        {children}
      </a>
    );
  }
};

// ── 6. MAIN EXPORT: ShoppeeMarkdownRenderer ──
export interface ShoppeeMarkdownRendererProps {
  content: string;
  onSelectProduct?: (product: NormalizedProduct) => void;
  onAddToCart?: (product: NormalizedProduct) => void;
}

export const ShoppeeMarkdownRenderer: React.FC<ShoppeeMarkdownRendererProps> = ({
  content,
  onSelectProduct,
  onAddToCart,
}) => {
  const chunks = useMemo(() => parseCustomDirectives(content), [content]);

  return (
    <div className="space-y-1.5 text-xs text-text-primary">
      {chunks.map((chunk, idx) => {
        if (chunk.type === 'shoppee-product' && chunk.productData) {
          return (
            <ShoppeeProductCard
              key={`prod-${idx}`}
              dataString={chunk.productData.id}
              titleHint={chunk.productData.title}
              priceHint={chunk.productData.price}
              imageHint={chunk.productData.image}
              vendorHint={chunk.productData.vendor}
              onSelectProduct={onSelectProduct}
              onAddToCart={onAddToCart}
            />
          );
        }

        if (chunk.type === 'shoppee-basket' && chunk.basketData) {
          return (
            <ShoppeeBasketCard
              key={`basket-${idx}`}
              name={chunk.basketData.name}
              idsString={chunk.basketData.idsString}
              items={chunk.basketData.items}
              onSelectProduct={onSelectProduct}
              onAddToCart={onAddToCart}
            />
          );
        }

        return (
          <div key={`md-${idx}`} className="w-full">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={customMarkdownComponents}
            >
              {chunk.content}
            </ReactMarkdown>
          </div>
        );
      })}
    </div>
  );
};
