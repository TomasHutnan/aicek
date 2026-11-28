export interface Order {
  ready: boolean;
  hold: boolean;
}

export interface Job {
  order: Order;
}
