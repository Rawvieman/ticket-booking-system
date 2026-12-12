import axios from "axios";
const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const api = axios.create({
  baseURL: API_URL,
});

export type Tier = {
  code: string;
  name: string;
  priceCents: number;
  available: number;
};

export type BookingRequest = {
  userId: string;
  items: { tier: string; quantity: number }[];
  simulatePaymentFailure: boolean;
};

export type Booking = {
  id: string;
  status: string;
  totalCents: number;
  tickets: { id: number; tier: string }[];
};

export const getTiers = async (): Promise<Tier[]> => {
  const res = await api.get<Tier[]>("/api/tickets");
  return res.data;
};

// the idempotency key is supplied by the caller
export const createBooking = async (
  booking: BookingRequest,
  idempotencyKey: string,
): Promise<Booking> => {
  const res = await api.post<Booking>("/api/bookings", booking, {
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return res.data;
};
