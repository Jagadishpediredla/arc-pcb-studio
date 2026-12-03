export interface ComponentState {
  name: string;
  iconName?: string;
  pins: string[] | Record<string, string[]>;
  wid?: number;
  hgt?: number;
  col?: string;
  shp?: 'rectangle' | 'chip' | 'module' | string;
}

export interface CircuitState {
  _legend?: string;
  cmps: ComponentState[];
  nets: string[][];
  viewport?: { x: number, y: number, zoom: number };
}
