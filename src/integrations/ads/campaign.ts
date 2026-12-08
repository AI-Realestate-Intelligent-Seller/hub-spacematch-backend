/** One ad campaign with lifetime numbers (Meta or Google Ads). */
export type Campaign = {
  id: string; name: string; status: string; // running | paused | scheduled | ended
  start?: string; end?: string; reach: number; clicks: number; leads: number; spend: number;
};
