const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export type Tier = {
  code: string;
  name: string;
  priceCents: number;
  available: number;
};

export const getTiers = async (): Promise<Tier[]> => {
  const res = await fetch(`${API_URL}/api/tickets`);
  if (!res.ok) throw new Error("Could not load tickets");
  return res.json();
};
