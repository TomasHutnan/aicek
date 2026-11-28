export interface Order {
  id: string;
  ready: boolean;
  hold: boolean;
  qty: number;
  status: "READY" | "HELD" | "SHIPPED";
  shippingLabel?: string | null;
}

export interface Job {
  order: Order;
}

export interface Wide {
  a: boolean; b: boolean; c: boolean; d: boolean; e: boolean; f: boolean; g: boolean;
  h: boolean; i: boolean; j: boolean; k: boolean; l: boolean; m: boolean;
}
