import React from 'react';
import { 
  Cpu, 
  Radio, 
  Zap, 
  Cable, 
  Grid, 
  Wrench, 
  Layers, 
  Sparkles, 
  Package 
} from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';

export interface User {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
}

export interface CartItem {
  id: string;
  variantId?: string;
  sku?: string;
  title: string;
  price: string;
  numericPrice: number;
  baseNumericPrice?: number;
  qty: number;
  image: string;
  link?: string;
  inStock: boolean;
}

export const CATEGORY_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  'all': Sparkles,
  'arc-custom': Layers,
  'dev-boards': Cpu,
  'wireless-iot': Radio,
  'power-battery': Zap,
  'cables-connectors': Cable,
  'displays': Grid,
  'tools-prototyping': Wrench,
  'robotics-motors': Package
};
